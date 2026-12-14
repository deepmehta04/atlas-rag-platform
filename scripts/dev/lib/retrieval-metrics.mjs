/**
 * Pure, dependency-free retrieval evaluation metrics.
 *
 * Kept free of I/O, providers, and database access so it can be unit-tested
 * deterministically and reused by offline comparisons. A "retrieved item" is any
 * object shaped `{ documentId, chunkIndex, similarity }`; a case definition
 * supplies the relevance labels.
 *
 * Relevance model
 * ---------------
 * A case's relevant items are expressed either as graded entries:
 *   relevance: [{ documentId, chunkIndex?, grade }]
 * or, for backward compatibility with the existing staging fixtures:
 *   { expectedDocumentIds: [...], expectedChunkIndices: [...] }
 * In the legacy form every listed document (and, when present, each document x
 * chunk pair) is treated as grade 1. A document-level entry matches any chunk of
 * that document.
 */

export const DEFAULT_K = 5;
export const METRIC_K_VALUES = [5, 10, 20];

export function relevanceKey(documentId, chunkIndex) {
  return chunkIndex === undefined || chunkIndex === null
    ? `${documentId}::*`
    : `${documentId}::${chunkIndex}`;
}

export function toRelevanceMap(caseDef = {}) {
  const map = new Map();

  if (Array.isArray(caseDef.relevance) && caseDef.relevance.length > 0) {
    for (const entry of caseDef.relevance) {
      if (!entry || !entry.documentId) {
        continue;
      }
      const key = relevanceKey(entry.documentId, entry.chunkIndex);
      const grade = entry.grade ?? 1;
      map.set(key, Math.max(map.get(key) ?? 0, grade));
    }
    return map;
  }

  const documents = caseDef.expectedDocumentIds
    ?? (caseDef.expectedDocumentId ? [caseDef.expectedDocumentId] : []);
  const chunks = caseDef.expectedChunkIndices ?? [];

  if (chunks.length > 0 && documents.length > 0) {
    for (const documentId of documents) {
      for (const chunkIndex of chunks) {
        map.set(relevanceKey(documentId, chunkIndex), 1);
      }
    }
    return map;
  }

  for (const documentId of documents) {
    map.set(relevanceKey(documentId), 1);
  }

  return map;
}

export function matchedRelevanceKey(item, relevanceMap) {
  const exact = relevanceKey(item?.documentId, item?.chunkIndex);
  if (relevanceMap.has(exact)) {
    return exact;
  }

  const documentLevel = relevanceKey(item?.documentId);
  if (relevanceMap.has(documentLevel)) {
    return documentLevel;
  }

  return null;
}

export function gradeForItem(item, relevanceMap) {
  const key = matchedRelevanceKey(item, relevanceMap);
  return key === null ? 0 : (relevanceMap.get(key) ?? 0);
}

export function recallAtK(retrieved = [], relevanceMap, k = DEFAULT_K) {
  if (relevanceMap.size === 0) {
    return null;
  }

  const found = new Set();

  for (const item of retrieved.slice(0, k)) {
    const key = matchedRelevanceKey(item, relevanceMap);
    if (key !== null) {
      found.add(key);
    }
  }

  return found.size / relevanceMap.size;
}

export function precisionAtK(retrieved = [], relevanceMap, k = DEFAULT_K) {
  const window = retrieved.slice(0, k);
  const relevant = window.filter((item) => matchedRelevanceKey(item, relevanceMap) !== null).length;

  return relevant / k;
}

export function hitAtK(retrieved = [], relevanceMap, k = DEFAULT_K) {
  return retrieved.slice(0, k).some((item) => matchedRelevanceKey(item, relevanceMap) !== null);
}

export function reciprocalRank(retrieved = [], relevanceMap) {
  for (let index = 0; index < retrieved.length; index += 1) {
    if (matchedRelevanceKey(retrieved[index], relevanceMap) !== null) {
      return 1 / (index + 1);
    }
  }

  return 0;
}

export function dcgAtK(retrieved = [], relevanceMap, k = DEFAULT_K) {
  let dcg = 0;
  const matchedKeys = new Set();
  const window = retrieved.slice(0, k);

  for (let index = 0; index < window.length; index += 1) {
    const key = matchedRelevanceKey(window[index], relevanceMap);
    if (key === null || matchedKeys.has(key)) {
      continue;
    }
    matchedKeys.add(key);
    const grade = relevanceMap.get(key) ?? 0;
    dcg += ((2 ** grade) - 1) / Math.log2(index + 2);
  }

  return dcg;
}

export function ndcgAtK(retrieved = [], relevanceMap, k = DEFAULT_K) {
  const idealGrades = [...relevanceMap.values()].sort((a, b) => b - a).slice(0, k);

  if (idealGrades.length === 0) {
    return null;
  }

  let idcg = 0;
  for (let index = 0; index < idealGrades.length; index += 1) {
    idcg += ((2 ** idealGrades[index]) - 1) / Math.log2(index + 2);
  }

  if (idcg === 0) {
    return null;
  }

  return dcgAtK(retrieved, relevanceMap, k) / idcg;
}

export function metricsAtK(retrieved = [], relevanceMap, kValues = METRIC_K_VALUES) {
  const unique = [...new Set(kValues)]
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b);

  return Object.fromEntries(unique.map((k) => [k, {
    recallAtK: round(recallAtK(retrieved, relevanceMap, k)),
    precisionAtK: round(precisionAtK(retrieved, relevanceMap, k)),
    hitAtK: hitAtK(retrieved, relevanceMap, k),
    ndcgAtK: round(ndcgAtK(retrieved, relevanceMap, k))
  }]));
}

export function topSimilarity(retrieved = []) {
  if (retrieved.length === 0) {
    return 0;
  }

  const score = Number(retrieved[0]?.relevanceScore ?? retrieved[0]?.similarity ?? 0);
  return Number.isFinite(score) ? score : 0;
}

export function mean(values = []) {
  const numeric = values.filter((value) => Number.isFinite(value));
  if (numeric.length === 0) {
    return null;
  }
  return numeric.reduce((sum, value) => sum + value, 0) / numeric.length;
}

export function round(value, digits = 4) {
  if (!Number.isFinite(value)) {
    return null;
  }
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * No-answer behavior is measured by separability from answerable queries rather
 * than an absolute cosine threshold, because cosine scales are not comparable
 * across embedding spaces.
 *
 * @param {{
 *   noAnswerTop1?: number[],
 *   answerableTop1?: number[],
 *   threshold?: number|null
 * }} input
 */
export function noAnswerSummary({ noAnswerTop1 = [], answerableTop1 = [], threshold = null } = {}) {
  const maxNoAnswer = noAnswerTop1.length > 0 ? Math.max(...noAnswerTop1) : null;
  const minAnswerable = answerableTop1.length > 0 ? Math.min(...answerableTop1) : null;
  const margin = maxNoAnswer !== null && minAnswerable !== null ? minAnswerable - maxNoAnswer : null;
  const separated = margin !== null ? margin > 0 : null;

  const falsePositiveRate = threshold !== null && noAnswerTop1.length > 0
    ? noAnswerTop1.filter((value) => value >= threshold).length / noAnswerTop1.length
    : null;

  const falseNegativeRate = threshold !== null && answerableTop1.length > 0
    ? answerableTop1.filter((value) => value < threshold).length / answerableTop1.length
    : null;

  return {
    count: noAnswerTop1.length,
    maxNoAnswer: round(maxNoAnswer),
    meanNoAnswer: round(mean(noAnswerTop1)),
    minAnswerable: round(minAnswerable),
    margin: round(margin),
    separated,
    threshold,
    falsePositiveRate: round(falsePositiveRate),
    falseNegativeRate: round(falseNegativeRate)
  };
}

export function abstentionSummary({ noAnswerTop1 = [], answerableTop1 = [], threshold = null } = {}) {
  if (!Number.isFinite(threshold)) {
    return {
      threshold: null,
      noAnswerCount: 0,
      answerableCount: 0,
      trueAbstain: 0,
      falseAccept: 0,
      trueAccept: 0,
      falseAbstain: 0,
      falseAcceptanceRate: null,
      falseRejectionRate: null,
      accuracy: null,
      balancedAccuracy: null
    };
  }

  const negatives = noAnswerTop1.filter(Number.isFinite);
  const positives = answerableTop1.filter(Number.isFinite);
  const trueAbstain = negatives.filter((value) => value < threshold).length;
  const falseAccept = negatives.length - trueAbstain;
  const trueAccept = positives.filter((value) => value >= threshold).length;
  const falseAbstain = positives.length - trueAccept;
  const total = negatives.length + positives.length;
  const trueAbstainRate = negatives.length > 0 ? trueAbstain / negatives.length : null;
  const trueAcceptRate = positives.length > 0 ? trueAccept / positives.length : null;
  const falseAcceptanceRate = negatives.length > 0 ? falseAccept / negatives.length : null;
  const falseRejectionRate = positives.length > 0 ? falseAbstain / positives.length : null;
  const balancedParts = [trueAbstainRate, trueAcceptRate].filter((value) => value !== null);

  return {
    threshold: round(threshold),
    noAnswerCount: negatives.length,
    answerableCount: positives.length,
    trueAbstain,
    falseAccept,
    trueAccept,
    falseAbstain,
    falseAcceptanceRate: round(falseAcceptanceRate),
    falseRejectionRate: round(falseRejectionRate),
    accuracy: total > 0 ? round((trueAbstain + trueAccept) / total) : null,
    balancedAccuracy: balancedParts.length > 0 ? round(mean(balancedParts)) : null
  };
}

export function calibrateNoAnswerThreshold({ noAnswerTop1 = [], answerableTop1 = [] } = {}) {
  const negatives = noAnswerTop1.filter(Number.isFinite);
  const positives = answerableTop1.filter(Number.isFinite);

  if (negatives.length === 0 || positives.length === 0) {
    return null;
  }

  const values = [...negatives, ...positives].sort((a, b) => a - b);
  const candidates = [values[0] - Number.EPSILON, values[values.length - 1] + Number.EPSILON];

  for (let index = 0; index < values.length - 1; index += 1) {
    if (values[index] !== values[index + 1]) {
      candidates.push((values[index] + values[index + 1]) / 2);
    }
  }

  let best = null;
  for (const threshold of candidates) {
    const summary = abstentionSummary({ noAnswerTop1: negatives, answerableTop1: positives, threshold });
    const candidate = {
      threshold,
      balancedAccuracy: summary.balancedAccuracy ?? -1,
      accuracy: summary.accuracy ?? -1,
      falseAcceptanceRate: summary.falseAcceptanceRate ?? 1,
      falseRejectionRate: summary.falseRejectionRate ?? 1
    };

    if (best === null || compareThresholds(candidate, best) > 0) {
      best = candidate;
    }
  }

  return round(best.threshold);
}

function compareThresholds(left, right) {
  const keys = ['balancedAccuracy', 'accuracy'];
  for (const key of keys) {
    if (left[key] !== right[key]) {
      return left[key] - right[key];
    }
  }

  const leftErrors = (left.falseAcceptanceRate ?? 1) + (left.falseRejectionRate ?? 1);
  const rightErrors = (right.falseAcceptanceRate ?? 1) + (right.falseRejectionRate ?? 1);
  if (leftErrors !== rightErrors) {
    return rightErrors - leftErrors;
  }

  return right.threshold - left.threshold;
}
