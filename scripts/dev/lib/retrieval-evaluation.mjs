import {
  DEFAULT_K,
  METRIC_K_VALUES,
  abstentionSummary,
  mean,
  metricsAtK,
  noAnswerSummary,
  reciprocalRank,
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

function stageLatencySummary(entries) {
  const byStage = new Map();

  for (const entry of entries) {
    for (const timing of entry.stageTimings ?? []) {
      if (!timing?.name || !Number.isFinite(timing.durationMs)) {
        continue;
      }
      if (!byStage.has(timing.name)) {
        byStage.set(timing.name, []);
      }
      byStage.get(timing.name).push({ latencyMs: timing.durationMs });
    }
  }

  return Object.fromEntries([...byStage.entries()].map(([name, values]) => [name, latencySummary(values)]));
}

function metricObjectForK(entry, k) {
  return entry.metricsByK?.[k] ?? {
    recallAtK: entry.recallAtK,
    precisionAtK: entry.precisionAtK,
    hitAtK: entry.hitAtK,
    ndcgAtK: entry.ndcgAtK
  };
}

function metricsByCaseForK(entries, kValues) {
  return Object.fromEntries(kValues.map((k) => [k, entries.map((entry) => metricObjectForK(entry, k))]));
}

function summarizeMetricsAtK(metricObjectsByK, kValues, macro) {
  return Object.fromEntries(kValues.map((k) => {
    const objects = metricObjectsByK[k] ?? [];
    return [k, {
      recallAtK: macro(objects.map((metric) => metric.recallAtK)),
      precisionAtK: macro(objects.map((metric) => metric.precisionAtK)),
      hitRateAtK: macro(objects.map((metric) => (
        typeof metric.hitAtK === 'boolean' ? (metric.hitAtK ? 1 : 0) : metric.hitAtK
      ))),
      ndcgAtK: macro(objects.map((metric) => metric.ndcgAtK))
    }];
  }));
}

export function evaluateRetrievalCase(testCase, results, {
  topK = DEFAULT_K,
  kValues = METRIC_K_VALUES,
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
  const effectiveKs = [...new Set([topK, ...kValues])];
  const metricsByK = metricsAtK(results, relevanceMap, effectiveKs);
  const primary = metricsByK[topK] ?? metricsAtK(results, relevanceMap, [topK])[topK];

  return {
    type: 'recall',
    relevantCount: relevanceMap.size,
    recallAtK: primary.recallAtK,
    precisionAtK: primary.precisionAtK,
    mrr: round(reciprocalRank(results, relevanceMap)),
    ndcgAtK: primary.ndcgAtK,
    hitAtK: primary.hitAtK,
    metricsByK,
    passed: primary.recallAtK !== null && primary.recallAtK >= minRecall
  };
}

export function summarizeEvaluatedCases(entries, {
  topK = DEFAULT_K,
  kValues = METRIC_K_VALUES,
  noAnswerThreshold = null,
  allSingleSpace = true
} = {}) {
  const effectiveKs = [...new Set([topK, ...kValues])].sort((a, b) => a - b);
  const recallCases = entries.filter((entry) => entry.type === 'recall');
  const noAnswerCases = entries.filter((entry) => entry.type === 'no-answer');
  const answerableTop1 = recallCases.map((entry) => topScore(entry.top[0]));
  const noAnswerTop1 = noAnswerCases.map((entry) => Number(entry.topSimilarity ?? 0));
  const noAnswer = noAnswerSummary({ noAnswerTop1, answerableTop1, threshold: noAnswerThreshold });
  const abstention = abstentionSummary({ noAnswerTop1, answerableTop1, threshold: noAnswerThreshold });

  for (const entry of noAnswerCases) {
    entry.separated = noAnswer.separated;
    entry.minAnswerableTop1 = noAnswer.minAnswerable;
    entry.passed = Number.isFinite(noAnswerThreshold)
      ? Number(entry.topSimilarity ?? 0) < noAnswerThreshold
      : noAnswer.separated;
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
    perKind[kind] ??= { count: 0, passed: 0, mrr: [], metricsByK: Object.fromEntries(effectiveKs.map((k) => [k, []])) };
    perKind[kind].count += 1;
    if (entry.passed) {
      perKind[kind].passed += 1;
    }
    if (entry.type === 'recall') {
      perKind[kind].mrr.push(entry.mrr);
      for (const k of effectiveKs) {
        perKind[kind].metricsByK[k].push(metricObjectForK(entry, k));
      }
    }
  }

  const perKindMetrics = {};
  for (const [kind, aggregate] of Object.entries(perKind)) {
    perKindMetrics[kind] = {
      count: aggregate.count,
      passed: aggregate.passed,
      mrr: macro(aggregate.mrr),
      metricsByK: summarizeMetricsAtK(aggregate.metricsByK, effectiveKs, macro)
    };
  }

  const caseMetricsByK = metricsByCaseForK(recallCases, effectiveKs);
  const primaryMetrics = summarizeMetricsAtK(caseMetricsByK, [topK], macro)[topK];
  const metrics = {
    cases: entries.length,
    recallCases: recallCases.length,
    noAnswerCases: noAnswerCases.length,
    topK,
    kValues: effectiveKs,
    metricsByK: summarizeMetricsAtK(caseMetricsByK, effectiveKs, macro),
    recallAtK: primaryMetrics.recallAtK,
    precisionAtK: primaryMetrics.precisionAtK,
    mrr: macro(recallCases.map((entry) => entry.mrr)),
    ndcgAtK: primaryMetrics.ndcgAtK,
    hitRateAtK: primaryMetrics.hitRateAtK,
    answerableTop1Min: noAnswer.minAnswerable,
    answerableTop1Max: answerableTop1.length > 0 ? round(Math.max(...answerableTop1)) : null,
    noAnswerTop1: noAnswerTop1[0] ?? null,
    noAnswerTop1Max: noAnswer.maxNoAnswer,
    noAnswerSeparated: noAnswer.separated,
    noAnswerMargin: noAnswer.margin,
    noAnswerFalsePositiveRate: noAnswer.falsePositiveRate,
    abstention,
    latency: latencySummary(entries),
    stageLatency: stageLatencySummary(entries),
    perKind: perKindMetrics,
    failures: entries.filter((entry) => entry.passed === false).map((entry) => entry.id ?? entry.query)
  };

  return {
    metrics,
    allSingleSpace,
    passed: metrics.failures.length === 0 && allSingleSpace
  };
}
