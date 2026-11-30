import {
  DEFAULT_K,
  hitAtK,
  mean,
  ndcgAtK,
  noAnswerSummary,
  precisionAtK,
  reciprocalRank,
  recallAtK,
  round,
  toRelevanceMap,
  topSimilarity
} from './retrieval-metrics.mjs';

function topScore(result) {
  const score = Number(result?.relevanceScore ?? result?.similarity ?? 0);
  return Number.isFinite(score) ? score : 0;
}

function percentile(values, fraction) {
  if (values.length === 0) {
    return null;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index];
}

function latencySummary(entries) {
  const values = entries
    .map((entry) => Number(entry.latencyMs))
    .filter((value) => Number.isFinite(value));

  if (values.length === 0) {
    return null;
  }

  return {
    count: values.length,
    meanMs: round(mean(values), 2),
    p50Ms: round(percentile(values, 0.5), 2),
    p95Ms: round(percentile(values, 0.95), 2),
    maxMs: round(Math.max(...values), 2)
  };
}

export function evaluateRetrievalCase(testCase, results, {
  topK = DEFAULT_K,
  noAnswerThreshold = null,
  minRecall = 1
} = {}) {
  if (testCase.expectNoAnswer) {
    const similarity = topSimilarity(results);
    const threshold = Number.isFinite(noAnswerThreshold)
      ? noAnswerThreshold
      : (Number.isFinite(testCase.maxSimilarity) ? testCase.maxSimilarity : null);

    return {
      type: 'no-answer',
      topSimilarity: round(similarity),
      threshold,
      passed: threshold === null ? null : similarity < threshold
    };
  }

  const relevanceMap = toRelevanceMap(testCase);
  const recall = recallAtK(results, relevanceMap, topK);

  return {
    type: 'recall',
    relevantCount: relevanceMap.size,
    recallAtK: round(recall),
    precisionAtK: round(precisionAtK(results, relevanceMap, topK)),
    mrr: round(reciprocalRank(results, relevanceMap)),
    ndcgAtK: round(ndcgAtK(results, relevanceMap, topK)),
    hitAtK: hitAtK(results, relevanceMap, topK),
    passed: recall !== null && recall >= minRecall
  };
}

export function summarizeEvaluatedCases(entries, {
  topK = DEFAULT_K,
  noAnswerThreshold = null,
  allSingleSpace = true
} = {}) {
  const recallCases = entries.filter((entry) => entry.type === 'recall');
  const noAnswerCases = entries.filter((entry) => entry.type === 'no-answer');
  const answerableTop1 = recallCases.map((entry) => topScore(entry.top[0]));
  const noAnswerTop1 = noAnswerCases.map((entry) => Number(entry.topSimilarity ?? 0));
  const noAnswer = noAnswerSummary({ noAnswerTop1, answerableTop1, threshold: noAnswerThreshold });

  for (const entry of noAnswerCases) {
    entry.separated = noAnswer.separated;
    entry.minAnswerableTop1 = noAnswer.minAnswerable;
    entry.passed = noAnswer.separated;
  }

  const macro = (values) => {
    if (values.length === 0) {
      return null;
    }
    const numeric = values.map((value) => (Number.isFinite(value) ? value : 0));
    return Number((numeric.reduce((sum, value) => sum + value, 0) / numeric.length).toFixed(4));
  };

  const perKind = {};
  for (const entry of entries) {
    const kind = entry.kind ?? 'unlabelled';
    perKind[kind] ??= { count: 0, passed: 0, recallAtK: [], ndcgAtK: [], mrr: [] };
    perKind[kind].count += 1;
    if (entry.passed) {
      perKind[kind].passed += 1;
    }
    if (entry.type === 'recall') {
      perKind[kind].recallAtK.push(entry.recallAtK);
      perKind[kind].ndcgAtK.push(entry.ndcgAtK);
      perKind[kind].mrr.push(entry.mrr);
    }
  }

  const perKindMetrics = {};
  for (const [kind, aggregate] of Object.entries(perKind)) {
    perKindMetrics[kind] = {
      count: aggregate.count,
      passed: aggregate.passed,
      recallAtK: macro(aggregate.recallAtK),
      ndcgAtK: macro(aggregate.ndcgAtK),
      mrr: macro(aggregate.mrr)
    };
  }

  const metrics = {
    cases: entries.length,
    recallCases: recallCases.length,
    noAnswerCases: noAnswerCases.length,
    topK,
    recallAtK: macro(recallCases.map((entry) => entry.recallAtK)),
    precisionAtK: macro(recallCases.map((entry) => entry.precisionAtK)),
    mrr: macro(recallCases.map((entry) => entry.mrr)),
    ndcgAtK: macro(recallCases.map((entry) => entry.ndcgAtK)),
    hitRateAtK: recallCases.length > 0 ? macro(recallCases.map((entry) => (entry.hitAtK ? 1 : 0))) : null,
    answerableTop1Min: noAnswer.minAnswerable,
    answerableTop1Max: answerableTop1.length > 0 ? round(Math.max(...answerableTop1)) : null,
    noAnswerTop1: noAnswerTop1[0] ?? null,
    noAnswerTop1Max: noAnswer.maxNoAnswer,
    noAnswerSeparated: noAnswer.separated,
    noAnswerMargin: noAnswer.margin,
    noAnswerFalsePositiveRate: noAnswer.falsePositiveRate,
    latency: latencySummary(entries),
    perKind: perKindMetrics,
    failures: entries.filter((entry) => entry.passed === false).map((entry) => entry.id ?? entry.query)
  };

  return {
    metrics,
    allSingleSpace,
    passed: metrics.failures.length === 0 && allSingleSpace
  };
}
