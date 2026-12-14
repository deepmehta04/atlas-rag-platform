import { resolveAnswerabilityMode } from './answerabilityConfig.js';
import { termOverlapScore } from './rerankers.js';
import { topRetrievalScore } from './retrievalScore.js';

export const ANSWERABILITY_DECISIONS = Object.freeze([
  'ANSWERABLE',
  'INSUFFICIENT_CONTEXT',
  'CONFLICTING_EVIDENCE',
  'GENERAL_KNOWLEDGE_FALLBACK'
]);

const EVIDENCE_THRESHOLD = 0.3;
const COVERAGE_THRESHOLD = 0.4;
const EVALUATOR_VERSION = 'answerability-heuristic-v1';

const STOP_WORDS = new Set([
  'about', 'after', 'again', 'against', 'are', 'been', 'between', 'being', 'could',
  'does', 'from', 'have', 'into', 'should', 'that', 'the', 'their', 'them', 'then',
  'there', 'these', 'this', 'those', 'through', 'under', 'was', 'were', 'what',
  'when', 'where', 'which', 'while', 'with', 'would', 'your'
]);

const CONFLICT_PAIRS = Object.freeze([
  ['allowed', 'denied'],
  ['approved', 'rejected'],
  ['available', 'unavailable'],
  ['compatible', 'incompatible'],
  ['deprecated', 'supported'],
  ['disabled', 'enabled'],
  ['inactive', 'active']
]);

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(' ')
    .filter((term) => term.length >= 3 && !STOP_WORDS.has(term));
}

function inferScoreKind(source, explicitScoreKind, { ignoreRerank = false } = {}) {
  if (explicitScoreKind) {
    return explicitScoreKind;
  }

  if (!ignoreRerank && source?.rerankScore !== undefined) {
    return 'rerank';
  }

  if (source?.rrfScore !== undefined) {
    return 'rrf';
  }

  if (source?.lexicalRank !== undefined) {
    return 'rank';
  }

  if (source?.denseRank !== undefined || source?.similarity !== undefined) {
    return 'cosine';
  }

  return 'unknown';
}

function inferStrategy(explicitStrategy, sources) {
  if (explicitStrategy) {
    return explicitStrategy;
  }

  const first = sources[0] ?? {};

  if (first.rerankScore !== undefined) {
    return 'hybrid-reranked';
  }

  if (first.rrfScore !== undefined) {
    return 'hybrid';
  }

  if (first.lexicalRank !== undefined) {
    return 'lexical';
  }

  if (first.denseRank !== undefined || first.similarity !== undefined) {
    return 'dense';
  }

  return 'unknown';
}

function buildCalibrationKey({ strategy, scoreKind, reranker, spaceId, fusionK, topK }) {
  return [
    EVALUATOR_VERSION,
    `strategy:${strategy ?? 'unknown'}`,
    `scoreKind:${scoreKind ?? 'unknown'}`,
    `reranker:${reranker ?? 'off'}`,
    `space:${spaceId ?? 'unknown'}`,
    `fusionK:${fusionK ?? 'na'}`,
    `topK:${topK ?? 'na'}`
  ].join('|');
}

function strengthFromFeatures({ topEvidenceStrength, evidenceChunkCount, distinctDocumentCount, queryCoverage, top1Top2Gap, hasConflict }) {
  if (hasConflict || evidenceChunkCount === 0) {
    return 'none';
  }

  const value = topEvidenceStrength * 0.35
    + Math.min(evidenceChunkCount / 3, 1) * 0.25
    + (distinctDocumentCount > 1 ? 0.15 : 0)
    + queryCoverage * 0.15
    + Math.min(top1Top2Gap / 0.3, 1) * 0.1;

  if (value >= 0.7) {
    return 'high';
  }

  if (value >= 0.45) {
    return 'medium';
  }

  return 'low';
}

export function evaluateAnswerability({
  query,
  sources = [],
  retrieval = {},
  topK,
  evidenceThreshold = EVIDENCE_THRESHOLD,
  coverageThreshold = COVERAGE_THRESHOLD
} = {}) {
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  const candidates = Array.isArray(sources) ? sources.filter(Boolean) : [];
  const retrievalMetadata = retrieval?.retrieval ?? retrieval ?? {};
  const strategy = inferStrategy(retrievalMetadata.strategy, candidates);
  const scoreKind = inferScoreKind(candidates[0], retrievalMetadata.scoreKind);
  const queryTerms = tokenize(normalizedQuery);
  const scored = candidates
    .map((source, index) => ({
      source,
      rank: index + 1,
      evidenceScore: Number(termOverlapScore(normalizedQuery, source).toFixed(4))
    }))
    .sort((a, b) => b.evidenceScore - a.evidenceScore || a.rank - b.rank);
  const relevant = scored.filter((entry) => entry.evidenceScore >= evidenceThreshold);
  const chunkIds = new Set(relevant.map(({ source }) => source.chunkId ?? `${source.documentId ?? 'unknown'}:${source.chunkIndex ?? 'unknown'}`));
  const documentIds = new Set(relevant.map(({ source }) => source.documentId ?? 'unknown'));
  const relevantText = relevant
    .map(({ source }) => normalizeText([source.fileName, source.chunkText].filter(Boolean).join(' ')))
    .join(' ');
  const relevantTokens = new Set(relevantText.split(' ').filter(Boolean));
  const coveredTerms = queryTerms.filter((term) => relevantTokens.has(term));
  const queryCoverage = queryTerms.length > 0 ? Number((coveredTerms.length / queryTerms.length).toFixed(4)) : 0;
  const topEvidenceStrength = scored[0]?.evidenceScore ?? 0;
  const top1Top2Gap = Number(((scored[0]?.evidenceScore ?? 0) - (scored[1]?.evidenceScore ?? 0)).toFixed(4));
  const conflicts = CONFLICT_PAIRS
    .filter(([left, right]) => relevantTokens.has(left) && relevantTokens.has(right))
    .map(([left, right]) => `${left}:${right}`);
  const hasConflict = conflicts.length > 0;
  const hasRelevantEvidence = relevant.length > 0
    && queryCoverage >= coverageThreshold
    && topEvidenceStrength >= evidenceThreshold;

  let decision;
  let signals;

  if (candidates.length === 0) {
    decision = 'INSUFFICIENT_CONTEXT';
    signals = ['NO_RETRIEVED_EVIDENCE'];
  } else if (hasConflict) {
    decision = 'CONFLICTING_EVIDENCE';
    signals = ['CONFLICTING_TERMS', ...conflicts.map((conflict) => `CONFLICT:${conflict}`)];
  } else if (hasRelevantEvidence) {
    decision = 'ANSWERABLE';
    signals = ['SUFFICIENT_EVIDENCE'];
  } else if (relevant.length === 0) {
    decision = 'GENERAL_KNOWLEDGE_FALLBACK';
    signals = ['NO_RELEVANT_EVIDENCE'];
  } else {
    decision = 'INSUFFICIENT_CONTEXT';
    signals = ['WEAK_EVIDENCE', `QUERY_COVERAGE:${queryCoverage}`];
  }

  const features = {
    strategy,
    scoreKind,
    nativeTopScore: Number(topRetrievalScore(candidates).toFixed(4)),
    nativeScoreKind: inferScoreKind(candidates[0], undefined, { ignoreRerank: true }),
    rerankScore: candidates[0]?.rerankScore ?? null,
    candidateCount: candidates.length,
    evidenceChunkCount: chunkIds.size,
    independentlyRelevantChunkCount: chunkIds.size,
    distinctDocumentCount: documentIds.size,
    topEvidenceStrength,
    top1Top2Gap,
    queryCoverage,
    coveredTermCount: coveredTerms.length,
    queryTermCount: queryTerms.length,
    crossChunk: chunkIds.size > 1,
    crossDocument: documentIds.size > 1,
    conflictingEvidence: hasConflict
  };
  const strength = strengthFromFeatures({ ...features, hasConflict });
  const calibration = buildCalibrationKey({
    strategy,
    scoreKind,
    reranker: retrievalMetadata.reranker ?? retrievalMetadata.rerank,
    spaceId: retrievalMetadata.spaceId ?? retrievalMetadata.space,
    fusionK: retrievalMetadata.fusionK,
    topK
  });

  return {
    evaluatorVersion: EVALUATOR_VERSION,
    decision,
    reasons: [decision, ...signals],
    strength,
    calibratedProbability: null,
    scoreKinds: [...new Set([
      inferScoreKind(candidates[0], undefined, { ignoreRerank: true }),
      ...candidates.map((source, index) => inferScoreKind(source, index === 0 ? scoreKind : undefined))
    ])],
    features,
    calibration: {
      key: calibration,
      status: 'uncalibrated-shadow',
      source: null,
      note: 'Calibrate on v3 dev split before enforce mode.'
    }
  };
}

export function evaluateAnswerabilityForMode({ mode, ...options }) {
  const resolvedMode = resolveAnswerabilityMode(mode);

  if (resolvedMode !== 'shadow') {
    return null;
  }

  return evaluateAnswerability(options);
}

export function buildAnswerabilityTelemetry(decision, { surface, legacyMode }) {
  if (!decision) {
    return null;
  }

  return {
    type: 'answerability.shadow',
    surface,
    mode: 'shadow',
    userFacingMode: legacyMode,
    decision: decision.decision,
    reasons: decision.reasons,
    strength: decision.strength,
    calibratedProbability: decision.calibratedProbability,
    scoreKinds: decision.scoreKinds,
    features: decision.features,
    calibration: decision.calibration
  };
}
