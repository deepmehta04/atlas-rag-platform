import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

import { Pool } from 'pg';

import { createEmbeddingProvider } from '../../server/embeddings/createEmbeddingProvider.js';
import { VoyageProvider } from '../../server/embeddings/VoyageProvider.js';
import { assertRuntimeConfigMatchesManifest } from '../../server/embeddings/embeddingManifest.js';
import {
  VOYAGE_MODEL_DEFAULT,
  getEmbeddingSpace,
  resolveEmbeddingSpaceForProvider,
  voyageSpaceId
} from '../../server/embeddings/embeddingSpaces.js';
import { SearchRepository } from '../../server/search/searchRepository.js';
import { createSearchService } from '../../server/search/searchService.js';
import { createRetrievalService } from '../../server/retrieval/retrievalService.js';
import { evaluateRetrievalCase, summarizeEvaluatedCases } from './lib/retrieval-evaluation.mjs';
import { round } from './lib/retrieval-metrics.mjs';
import { resolveSafeEvalTarget, verifySafeEvalTarget } from './lib/safe-target.mjs';
import { estimateEvaluationUsage } from './lib/token-estimate.mjs';

const SUPPORTED_STRATEGIES = new Set(['dense', 'lexical', 'hybrid']);
const SUPPORTED_RERANKERS = new Set(['off', 'term-overlap']);

function parseArgs(argv) {
  const args = {
    databaseUrl: null,
    cases: null,
    strategies: ['dense'],
    topK: 5,
    minRecall: 1,
    noAnswerThreshold: null,
    provider: 'local',
    space: null,
    dimensions: null,
    fusionK: 60,
    rerank: 'off',
    documents: null,
    userId: 'staging-user',
    out: null,
    plan: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => argv[(i += 1)];

    switch (token) {
      case '--database-url': args.databaseUrl = next(); break;
      case '--cases': args.cases = next(); break;
      case '--strategies': args.strategies = String(next()).split(',').map((value) => value.trim().toLowerCase()).filter(Boolean); break;
      case '--top-k': args.topK = next(); break;
      case '--min-recall': args.minRecall = next(); break;
      case '--no-answer-threshold': args.noAnswerThreshold = next(); break;
      case '--provider': args.provider = next(); break;
      case '--space': args.space = next(); break;
      case '--dimensions': args.dimensions = next(); break;
      case '--fusion-k': args.fusionK = next(); break;
      case '--rerank': args.rerank = next(); break;
      case '--documents': args.documents = next(); break;
      case '--user-id': args.userId = next(); break;
      case '--out': args.out = next(); break;
      case '--plan': args.plan = true; break;
      default: throw new Error(`Unknown argument: ${token}`);
    }
  }

  args.topK = Number(args.topK);
  args.minRecall = Number(args.minRecall);
  args.dimensions = args.dimensions === null ? null : Number(args.dimensions);
  args.fusionK = Number(args.fusionK);
  args.noAnswerThreshold = args.noAnswerThreshold === null ? null : Number(args.noAnswerThreshold);

  if (!args.cases) {
    throw new Error('Missing required --cases <path>.');
  }
  if (args.strategies.length === 0 || args.strategies.some((strategy) => !SUPPORTED_STRATEGIES.has(strategy))) {
    throw new Error(`Invalid --strategies. Supported: ${[...SUPPORTED_STRATEGIES].join(', ')}.`);
  }
  if (!Number.isInteger(args.topK) || args.topK <= 0) {
    throw new Error(`Invalid --top-k "${args.topK}".`);
  }
  if (!Number.isFinite(args.minRecall) || args.minRecall < 0 || args.minRecall > 1) {
    throw new Error(`Invalid --min-recall "${args.minRecall}".`);
  }
  if (!SUPPORTED_RERANKERS.has(args.rerank)) {
    throw new Error(`Invalid --rerank "${args.rerank}". Supported: ${[...SUPPORTED_RERANKERS].join(', ')}.`);
  }
  if (!Number.isInteger(args.fusionK) || args.fusionK < 0) {
    throw new Error(`Invalid --fusion-k "${args.fusionK}".`);
  }
  if (args.noAnswerThreshold !== null && !Number.isFinite(args.noAnswerThreshold)) {
    throw new Error(`Invalid --no-answer-threshold "${args.noAnswerThreshold}".`);
  }
  if (args.dimensions !== null && (!Number.isFinite(args.dimensions) || args.dimensions <= 0)) {
    throw new Error(`Invalid --dimensions "${args.dimensions}".`);
  }

  if (args.documents !== null) {
    args.documents = String(args.documents)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);

    if (args.documents.length === 0) {
      throw new Error('--documents requires at least one document id.');
    }
  }

  return args;
}

function resolveSpaceSelection({ args, env }) {
  const providerName = String(args.provider).trim().toLowerCase();

  if (!['local', 'voyage'].includes(providerName)) {
    throw new Error(`Unsupported --provider "${providerName}". Supported: local, voyage.`);
  }

  const baseSpace = resolveEmbeddingSpaceForProvider(providerName, env);
  const dimensions = Number.isFinite(args.dimensions) && args.dimensions > 0 ? args.dimensions : baseSpace.dimensions;
  const space = args.space ?? (baseSpace.kind === 'voyage' ? voyageSpaceId(dimensions) : baseSpace.id);

  return {
    providerName,
    space,
    dimensions,
    spaceConfig: getEmbeddingSpace(space) ?? { ...baseSpace, id: space, dimensions, derived: true }
  };
}

function buildProvider({ selection, env }) {
  if (selection.providerName === 'voyage') {
    if (!env.VOYAGE_API_KEY) {
      throw new Error('--provider voyage requires VOYAGE_API_KEY to be set.');
    }

    return new VoyageProvider({
      apiKey: env.VOYAGE_API_KEY,
      model: env.VOYAGE_MODEL || VOYAGE_MODEL_DEFAULT,
      baseUrl: env.VOYAGE_BASE_URL || 'https://api.voyageai.com/v1',
      dimensions: selection.dimensions,
      normalize: true
    });
  }

  assertRuntimeConfigMatchesManifest(env);
  return createEmbeddingProvider({ providerName: 'local', env });
}

function readCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error('--cases file must contain a non-empty JSON array.');
  }

  for (const testCase of cases) {
    if (!testCase || typeof testCase.query !== 'string' || testCase.query.trim().length === 0) {
      throw new Error(`Invalid case "${testCase?.id ?? 'unknown'}": query is required.`);
    }
    if (!testCase.expectNoAnswer && !Array.isArray(testCase.relevance) && !Array.isArray(testCase.expectedDocumentIds)) {
      throw new Error(`Invalid case "${testCase.id}": relevance labels are required.`);
    }
  }

  return cases;
}

function formatTop(matches) {
  return matches.map((match) => ({
    chunkId: match.chunkId ?? null,
    documentId: match.documentId ?? null,
    chunkIndex: match.chunkIndex ?? null,
    similarity: round(match.similarity),
    relevanceScore: round(match.relevanceScore),
    lexicalScore: round(match.lexicalScore),
    rrfScore: round(match.rrfScore),
    rerankScore: round(match.rerankScore),
    head: String(match.chunkText ?? '').slice(0, 60).replace(/\s+/g, ' '),
    spaceId: match.spaceId ?? null
  }));
}

async function evaluateStrategy({
  strategy,
  cases,
  retrievalService,
  args,
  selection
}) {
  const entries = [];

  for (const testCase of cases) {
    const startedAt = performance.now();
    const retrieval = await retrievalService.retrieve(testCase.query, {
      topK: args.topK,
      userId: args.userId,
      documentIds: args.documents,
      strategy
    });
    const latencyMs = performance.now() - startedAt;
    const top = formatTop(retrieval.retrievedContext);
    const evaluation = evaluateRetrievalCase(testCase, top, {
      topK: args.topK,
      noAnswerThreshold: args.noAnswerThreshold,
      minRecall: args.minRecall
    });

    entries.push({
      id: testCase.id ?? null,
      kind: testCase.kind ?? null,
      query: testCase.query,
      expected: testCase.expectNoAnswer
        ? { noAnswer: true, threshold: evaluation.threshold }
        : {
          relevance: testCase.relevance ?? null,
          documentIds: testCase.expectedDocumentIds ?? (testCase.expectedDocumentId ? [testCase.expectedDocumentId] : []),
          chunkIndices: testCase.expectedChunkIndices ?? []
        },
      top,
      returnedSpaces: [...new Set(top.map((entry) => entry.spaceId).filter(Boolean))],
      latencyMs: round(latencyMs, 2),
      retrieval: retrieval.retrieval,
      ...evaluation
    });
  }

  const allSingleSpace = entries.every((entry) => entry.returnedSpaces.every((spaceId) => spaceId === selection.space));
  const evaluationSummary = summarizeEvaluatedCases(entries, {
    topK: args.topK,
    noAnswerThreshold: args.noAnswerThreshold,
    allSingleSpace
  });

  return {
    strategy,
    cases: entries,
    metrics: evaluationSummary.metrics,
    allSingleSpace: evaluationSummary.allSingleSpace,
    passed: evaluationSummary.passed
  };
}

function compareStrategies(strategySummaries) {
  const metricNames = ['recallAtK', 'precisionAtK', 'mrr', 'ndcgAtK', 'hitRateAtK'];
  const baseline = strategySummaries.find((entry) => entry.strategy === 'dense');

  return strategySummaries.map((entry) => ({
    strategy: entry.strategy,
    passed: entry.passed,
    metrics: Object.fromEntries(metricNames.map((name) => [name, entry.metrics[name]])),
    deltaVsDense: baseline
      ? Object.fromEntries(metricNames.map((name) => [
        name,
        Number.isFinite(entry.metrics[name]) && Number.isFinite(baseline.metrics[name])
          ? round(entry.metrics[name] - baseline.metrics[name])
          : null
      ]))
      : null
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const cases = readCases(JSON.parse(await readFile(args.cases, 'utf8')));

  if (args.plan) {
    console.log(JSON.stringify({
      mode: 'plan',
      cases: cases.length,
      strategies: args.strategies,
      topK: args.topK,
      rerank: args.rerank,
      estimatedUsage: estimateEvaluationUsage({ cases, includeCorpusReEmbed: false }),
      note: 'Plan mode: no database or network access performed.'
    }, null, 2));
    console.log('STRATEGY RETRIEVAL EVAL PLAN: OK');
    return;
  }

  const target = resolveSafeEvalTarget({ databaseUrl: args.databaseUrl, env });
  const selection = resolveSpaceSelection({ args, env });
  const needsVectorSearch = args.strategies.some((strategy) => strategy === 'dense' || strategy === 'hybrid');
  const provider = needsVectorSearch
    ? buildProvider({ selection, env })
    : { embed: async () => { throw new Error('Vector provider unavailable for lexical-only evaluation.'); } };
  const pool = new Pool({ connectionString: target.connectionString, ssl: false });

  const report = {
    target: target.safeLabel,
    casesFile: args.cases,
    userId: args.userId,
    provider: selection.providerName,
    space: selection.space,
    spaceConfig: {
      id: selection.spaceConfig.id,
      kind: selection.spaceConfig.kind,
      model: selection.spaceConfig.model,
      dimensions: selection.spaceConfig.dimensions,
      normalization: selection.spaceConfig.normalization
    },
    settings: {
      topK: args.topK,
      minRecall: args.minRecall,
      noAnswerThreshold: args.noAnswerThreshold,
      fusionK: args.fusionK,
      rerank: args.rerank,
      documentFilter: args.documents
    },
    strategies: []
  };

  try {
    await verifySafeEvalTarget(pool, target);

    const searchRepository = new SearchRepository(pool);
    const searchService = createSearchService({
      embeddingProvider: provider,
      searchRepository,
      dimensions: selection.dimensions,
      space: selection.spaceConfig
    });
    const retrievalService = createRetrievalService({
      searchService,
      strategy: 'dense',
      fusionK: args.fusionK,
      reranker: args.rerank,
      maxTopK: 25
    });

    for (const strategy of args.strategies) {
      report.strategies.push(await evaluateStrategy({ strategy, cases, retrievalService, args, selection }));
    }

    report.comparison = compareStrategies(report.strategies);
    report.providerUsage = typeof provider.getUsageSnapshot === 'function' ? provider.getUsageSnapshot() : null;
    report.passed = report.strategies.every((entry) => entry.passed);
  } finally {
    await pool.end();
  }

  if (args.out) {
    await writeFile(args.out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  }

  console.log(JSON.stringify(report, null, 2));
  console.log(report.passed ? 'STRATEGY RETRIEVAL EVAL: PASS' : 'STRATEGY RETRIEVAL EVAL: FAIL');

  if (!report.passed) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`retrieval-eval: ${error.message}`);
  process.exitCode = 1;
});
