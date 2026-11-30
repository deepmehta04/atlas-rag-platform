const RETRIEVAL_STRATEGIES = new Set(['dense', 'lexical', 'hybrid']);
const RERANKERS = new Set(['off', 'term-overlap']);

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function createRetrievalConfig(env = process.env) {
  const strategy = String(env.RETRIEVAL_STRATEGY ?? 'dense').trim().toLowerCase();
  const reranker = String(env.RETRIEVAL_RERANKER ?? 'off').trim().toLowerCase();

  if (!RETRIEVAL_STRATEGIES.has(strategy)) {
    throw new Error(`RETRIEVAL_STRATEGY must be one of: ${[...RETRIEVAL_STRATEGIES].join(', ')}.`);
  }

  if (!RERANKERS.has(reranker)) {
    throw new Error(`RETRIEVAL_RERANKER must be one of: ${[...RERANKERS].join(', ')}.`);
  }

  return {
    strategy,
    fusionK: parsePositiveInteger(env.RETRIEVAL_FUSION_K, 60),
    reranker,
    rerankCandidateMultiplier: parsePositiveInteger(env.RETRIEVAL_RERANK_CANDIDATE_MULTIPLIER, 3)
  };
}
