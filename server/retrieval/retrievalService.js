import { ValidationError } from '../errors.js';
import { reciprocalRankFusion } from './rankFusion.js';
import { createTermOverlapReranker } from './rerankers.js';

const STRATEGIES = new Set(['dense', 'lexical', 'hybrid']);

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function parseSimilarityThreshold(value, fallback) {
  const parsed = Number.parseFloat(value);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return parsed;
}

function resolveReranker(reranker) {
  if (!reranker || reranker === 'off') {
    return null;
  }

  if (reranker === 'term-overlap') {
    return createTermOverlapReranker();
  }

  if (typeof reranker?.rerank === 'function') {
    return reranker;
  }

  throw new ValidationError('Unsupported reranker configuration.');
}

function normalizeDocumentIds(documentIds) {
  if (documentIds === undefined || documentIds === null) {
    return [];
  }

  if (!Array.isArray(documentIds)) {
    throw new ValidationError('documentIds must be an array.');
  }

  return documentIds.filter((id) => typeof id === 'string' && id.length > 0);
}

function toScoredMatches(matches, source, scoreName) {
  return matches.map((match, index) => {
    const rawScore = Number(scoreName === 'similarity' ? match.similarity : match.lexicalScore);

    return {
      ...match,
      retrievalSource: source,
      [source === 'dense' ? 'denseRank' : 'lexicalRank']: index + 1,
      relevanceScore: Number.isFinite(rawScore) && scoreName === 'similarity'
        ? rawScore
        : 1 / (1 + index)
    };
  });
}

function recordStage(stages, onStage, stage, startedAt) {
  const record = {
    ...stage,
    durationMs: Number((performance.now() - startedAt).toFixed(2))
  };
  stages.push(record);

  if (typeof onStage === 'function') {
    onStage(record);
  }
}

export function createRetrievalService({
  searchService,
  strategy: defaultStrategy = 'dense',
  defaultTopK = 10,
  maxTopK = 25,
  defaultSimilarityThreshold = 0.5,
  fusionK = 60,
  reranker: configuredReranker = null,
  rerankCandidateMultiplier = 3,
  onStage: defaultOnStage = null
} = {}) {
  if (!STRATEGIES.has(defaultStrategy)) {
    throw new ValidationError(`Unsupported retrieval strategy "${defaultStrategy}".`);
  }

  const reranker = resolveReranker(configuredReranker);

  return {
    async retrieve(query, {
      topK,
      similarityThreshold,
      userId,
      conversationId,
      documentIds,
      strategy,
      onStage = defaultOnStage
    } = {}) {
      const normalizedQuery = typeof query === 'string' ? query.trim() : '';

      if (!normalizedQuery) {
        throw new ValidationError('query is required.');
      }

      const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';

      if (!normalizedUserId) {
        throw new ValidationError('userId is required.');
      }

      const requestedTopK = parsePositiveInteger(topK, defaultTopK);
      const effectiveTopK = Math.min(requestedTopK, maxTopK);
      const effectiveThreshold = parseSimilarityThreshold(similarityThreshold, defaultSimilarityThreshold);
      const normalizedDocumentIds = normalizeDocumentIds(documentIds);
      const effectiveStrategy = strategy === undefined || strategy === null || strategy === ''
        ? defaultStrategy
        : String(strategy).trim().toLowerCase();

      if (!STRATEGIES.has(effectiveStrategy)) {
        throw new ValidationError(`Unsupported retrieval strategy "${effectiveStrategy}".`);
      }

      const candidateK = reranker
        ? Math.min(maxTopK, Math.max(effectiveTopK, effectiveTopK * parsePositiveInteger(rerankCandidateMultiplier, 3)))
        : effectiveTopK;
      const searchOptions = {
        limit: candidateK,
        userId: normalizedUserId,
        conversationId,
        documentIds: normalizedDocumentIds
      };
      const stages = [];
      let scoreKind;
      let candidates;

      if (effectiveStrategy === 'lexical') {
        const stageStartedAt = performance.now();
        const { matches } = await searchService.searchLexical(normalizedQuery, searchOptions);
        candidates = toScoredMatches(matches, 'lexical', 'lexicalScore');
        scoreKind = 'rank';
        recordStage(stages, onStage, {
          name: 'lexical',
          candidateCount: matches.length,
          keptCount: candidates.length
        }, stageStartedAt);
      } else {
        const stageStartedAt = performance.now();
        const { matches } = await searchService.search(normalizedQuery, searchOptions);
        const denseMatches = toScoredMatches(matches, 'dense', 'similarity')
          .filter((match) => match.relevanceScore >= effectiveThreshold);
        scoreKind = 'cosine';
        recordStage(stages, onStage, {
          name: 'dense',
          candidateCount: matches.length,
          keptCount: denseMatches.length
        }, stageStartedAt);

        if (effectiveStrategy === 'hybrid') {
          const lexicalStartedAt = performance.now();
          const lexicalResult = await searchService.searchLexical(normalizedQuery, searchOptions);
          const lexicalMatches = toScoredMatches(lexicalResult.matches, 'lexical', 'lexicalScore');
          recordStage(stages, onStage, {
            name: 'lexical',
            candidateCount: lexicalResult.matches.length,
            keptCount: lexicalMatches.length
          }, lexicalStartedAt);

          const fusionStartedAt = performance.now();
          const fused = reciprocalRankFusion([denseMatches, lexicalMatches], { k: fusionK });
          const maxFusionScore = 2 / (fusionK + 1);
          candidates = fused.map((match) => ({
            ...match,
            relevanceScore: maxFusionScore > 0 ? Math.min(1, match.rrfScore / maxFusionScore) : 0
          }));
          scoreKind = 'rrf';
          recordStage(stages, onStage, {
            name: 'fusion',
            method: 'reciprocal-rank',
            k: fusionK,
            candidateCount: candidates.length
          }, fusionStartedAt);
        } else {
          candidates = denseMatches;
        }
      }

      if (reranker) {
        const stageStartedAt = performance.now();
        candidates = reranker.rerank(normalizedQuery, candidates);
        scoreKind = 'rerank';
        recordStage(stages, onStage, {
          name: 'rerank',
          method: reranker.name ?? 'custom',
          candidateCount: candidates.length
        }, stageStartedAt);
      }

      const retrievedContext = candidates.slice(0, effectiveTopK);

      return {
        query: normalizedQuery,
        retrievedContext,
        retrieval: {
          strategy: effectiveStrategy,
          scoreKind,
          thresholdApplied: effectiveStrategy === 'dense' || effectiveStrategy === 'hybrid'
            ? effectiveThreshold
            : null,
          stages
        }
      };
    }
  };
}
