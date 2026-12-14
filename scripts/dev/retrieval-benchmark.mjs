import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

import { parseArgs, runRetrievalEvaluation, selectCases } from './retrieval-eval.mjs';
import { summarizeAnswerabilityCases } from './lib/answerability-evaluation.mjs';
import { abstentionSummary, calibrateNoAnswerThreshold } from './lib/retrieval-metrics.mjs';
import { renderRetrievalBenchmarkMarkdown } from './lib/retrieval-report.mjs';

const DEFAULT_PLAN = 'scripts/dev/fixtures/retrieval-eval-plan.v2.json';
const DEFAULT_CASES = 'scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json';
const DEFAULT_OUT_JSON = 'reports/retrieval-eval/quality-validation-v2.json';
const DEFAULT_OUT_MD = 'reports/retrieval-eval/quality-validation-v2.md';

const CONFIGURATIONS = [
  { name: 'dense', label: 'A: dense', strategy: 'dense', rerank: 'off' },
  { name: 'lexical', label: 'B: lexical', strategy: 'lexical', rerank: 'off' },
  { name: 'hybrid', label: 'C: hybrid RRF', strategy: 'hybrid', rerank: 'off' },
  { name: 'hybrid-reranked', label: 'D: hybrid + rerank', strategy: 'hybrid', rerank: 'term-overlap' }
];

function parseBenchmarkArgs(argv) {
  const passthrough = [];
  let planFile = DEFAULT_PLAN;
  let outJson = DEFAULT_OUT_JSON;
  let outMd = DEFAULT_OUT_MD;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => argv[(i += 1)];

    if (token === '--plan-file') {
      planFile = next();
    } else if (token === '--out-json') {
      outJson = next();
    } else if (token === '--out-md') {
      outMd = next();
    } else {
      passthrough.push(token);
    }
  }

  if (!passthrough.includes('--cases')) {
    passthrough.push('--cases', DEFAULT_CASES);
  }

  const args = parseArgs(passthrough);
  return { args, planFile, outJson, outMd };
}

function gitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function topScore(entry) {
  return Number(entry?.top?.[0]?.relevanceScore ?? entry?.top?.[0]?.similarity ?? 0);
}

function scoresFromReport(report) {
  const entries = report.strategies[0]?.cases ?? [];
  return {
    noAnswerTop1: entries
      .filter((entry) => entry.type === 'no-answer')
      .map((entry) => Number(entry.topSimilarity ?? 0))
      .filter(Number.isFinite),
    answerableTop1: entries
      .filter((entry) => entry.type === 'recall')
      .map(topScore)
      .filter(Number.isFinite)
  };
}

async function main() {
  const { args, planFile, outJson, outMd } = parseBenchmarkArgs(process.argv.slice(2));
  const env = process.env;
  const [planText, casesText] = await Promise.all([
    readFile(planFile, 'utf8'),
    readFile(args.cases, 'utf8')
  ]);
  const plan = JSON.parse(planText);
  const cases = JSON.parse(casesText);
  const devCases = selectCases(cases, 'dev');
  const testCases = selectCases(cases, 'test');
  const calibrationArgs = {
    ...args,
    cases: args.cases,
    split: 'dev',
    strategies: ['dense'],
    noAnswerThreshold: null
  };
  const calibrationReport = await runRetrievalEvaluation({ args: calibrationArgs, env, cases: devCases });
  const calibrationScores = scoresFromReport(calibrationReport);
  const threshold = calibrateNoAnswerThreshold(calibrationScores);
  const calibration = {
    split: 'dev',
    strategy: 'dense',
    threshold,
    ...abstentionSummary({ ...calibrationScores, threshold })
  };

  const configurations = [];
  for (const configuration of CONFIGURATIONS) {
    const report = await runRetrievalEvaluation({
      args: {
        ...args,
        split: 'test',
        strategies: [configuration.strategy],
        rerank: configuration.rerank,
        noAnswerThreshold: threshold
      },
      env,
      cases: testCases
    });

    configurations.push({
      ...configuration,
      report,
      answerability: summarizeAnswerabilityCases(report.strategies[0]?.cases ?? [])
    });
  }

  const benchmark = {
    generatedAt: new Date().toISOString(),
    commit: gitCommit(),
    target: configurations[0]?.report.target ?? null,
    provider: configurations[0]?.report.provider ?? null,
    space: configurations[0]?.report.space ?? null,
    spaceConfig: configurations[0]?.report.spaceConfig ?? null,
    settings: configurations[0]?.report.settings ?? null,
    dataset: {
      id: plan.dataset?.id ?? null,
      version: plan.dataset?.version ?? null,
      plan: planFile,
      cases: args.cases,
      planSha256: sha256(planText),
      casesSha256: sha256(casesText),
      totalCases: cases.length,
      devCases: devCases.length,
      testCases: testCases.length
    },
    calibration,
    configurations,
    passed: configurations.every((configuration) => configuration.report.passed),
    notes: [
      'Dense and hybrid retrieval used the existing 0.50 production threshold; lexical retrieval used rank scores.',
      'The legacy retrieval abstention threshold was calibrated on the dev split and applied only to held-out test analysis.',
      'Answerability is a separate held-out heuristic evaluation; it has no calibrated probability and does not affect production behavior.',
      'No v3 quality result is an acceptance decision merely because the benchmark executed successfully.',
      'No production retrieval threshold, embedding model, embedding-space provenance, or tenant filter was changed.',
      'Dense and hybrid scores are comparable within the reported embedding space only.',
      'Resource deltas are Node process-level measurements and are not OS-level peak RSS.'
    ]
  };

  await writeFile(outJson, `${JSON.stringify(benchmark, null, 2)}\n`, 'utf8');
  await writeFile(outMd, renderRetrievalBenchmarkMarkdown(benchmark), 'utf8');

  console.log(JSON.stringify({
    target: benchmark.target,
    dataset: benchmark.dataset,
    calibration,
    configurations: configurations.map((configuration) => ({
      name: configuration.name,
      passed: configuration.report.passed,
      metrics: configuration.report.strategies[0]?.metrics ?? null,
      answerability: configuration.answerability
    })),
    passed: benchmark.passed,
    outJson,
    outMd
  }, null, 2));
  console.log(benchmark.passed ? 'RETRIEVAL QUALITY BENCHMARK: PASS' : 'RETRIEVAL QUALITY BENCHMARK: FAIL');

  if (!benchmark.passed) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(`retrieval-benchmark: ${error.message}`);
  process.exitCode = 1;
});
