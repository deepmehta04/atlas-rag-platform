import assert from 'node:assert/strict';
import { test } from 'node:test';

import { evaluateRetrievalCase, summarizeEvaluatedCases } from '../../scripts/dev/lib/retrieval-evaluation.mjs';

test('evaluateRetrievalCase scores graded recall cases', () => {
  const testCase = {
    id: 'c1',
    relevance: [{ documentId: 'd1', chunkIndex: 1, grade: 3 }]
  };
  const results = [
    { documentId: 'd2', chunkIndex: 1, relevanceScore: 0.9 },
    { documentId: 'd1', chunkIndex: 1, relevanceScore: 0.8 }
  ];

  const evaluation = evaluateRetrievalCase(testCase, results, { topK: 5 });

  assert.equal(evaluation.type, 'recall');
  assert.equal(evaluation.recallAtK, 1);
  assert.equal(evaluation.mrr, 0.5);
  assert.equal(evaluation.passed, true);
});

test('evaluateRetrievalCase scores no-answer cases by separability threshold', () => {
  const evaluation = evaluateRetrievalCase(
    { id: 'u1', expectNoAnswer: true },
    [{ relevanceScore: 0.42 }],
    { noAnswerThreshold: 0.5 }
  );

  assert.equal(evaluation.type, 'no-answer');
  assert.equal(evaluation.passed, true);
});

test('summarizeEvaluatedCases counts null metrics in the macro denominator', () => {
  const entries = [1, null, 1].map((value, index) => ({
    id: `c${index + 1}`,
    kind: 'answerable',
    type: 'recall',
    top: [{ relevanceScore: 0.8 }],
    recallAtK: value,
    precisionAtK: value === null ? null : 0.2,
    mrr: value,
    ndcgAtK: value,
    hitAtK: value === 1,
    passed: value === 1,
    latencyMs: 10
  }));

  const summary = summarizeEvaluatedCases(entries, { topK: 5 });

  assert.equal(summary.metrics.recallCases, 3);
  assert.equal(summary.metrics.recallAtK, 0.6667);
  assert.equal(summary.metrics.precisionAtK, 0.1333);
  assert.equal(summary.metrics.hitRateAtK, 0.6667);
});

test('summarizeEvaluatedCases aggregates metrics, latency, and no-answer separation', () => {
  const entries = [
    {
      id: 'c1',
      kind: 'answerable',
      type: 'recall',
      top: [{ relevanceScore: 0.8 }],
      recallAtK: 1,
      precisionAtK: 0.5,
      mrr: 1,
      ndcgAtK: 1,
      hitAtK: true,
      passed: true,
      latencyMs: 10
    },
    {
      id: 'u1',
      kind: 'unanswerable',
      type: 'no-answer',
      top: [{ relevanceScore: 0.2 }],
      topSimilarity: 0.2,
      passed: false,
      latencyMs: 20
    }
  ];

  const summary = summarizeEvaluatedCases(entries, { topK: 5 });

  assert.equal(summary.metrics.recallAtK, 1);
  assert.equal(summary.metrics.noAnswerSeparated, true);
  assert.equal(summary.metrics.latency.p95Ms, 20);
  assert.deepEqual(summary.metrics.failures, []);
  assert.equal(summary.passed, true);
});

test('evaluateRetrievalCase reports metrics at 5, 10, and 20', () => {
  const relevant = [
    { documentId: 'd1', chunkIndex: 0 },
    { documentId: 'd1', chunkIndex: 1 },
    { documentId: 'd1', chunkIndex: 2 }
  ];
  const results = [
    ...relevant.map((entry) => ({ ...entry, relevanceScore: 0.8 })),
    { documentId: 'd2', chunkIndex: 0, relevanceScore: 0.1 }
  ];

  const evaluation = evaluateRetrievalCase(
    { id: 'multi-k', relevance: relevant.map((entry) => ({ ...entry, grade: 2 })) },
    results,
    { topK: 5 }
  );

  assert.deepEqual(Object.keys(evaluation.metricsByK), ['5', '10', '20']);
  assert.equal(evaluation.metricsByK[5].recallAtK, 1);
  assert.equal(evaluation.metricsByK[5].precisionAtK, 0.6);
  assert.equal(evaluation.metricsByK[20].precisionAtK, 0.15);
});

test('summarizeEvaluatedCases applies an explicit abstention threshold', () => {
  const entries = [
    {
      id: 'c1',
      kind: 'answerable',
      type: 'recall',
      top: [{ relevanceScore: 0.4 }],
      recallAtK: 1,
      precisionAtK: 0.5,
      mrr: 1,
      ndcgAtK: 1,
      hitAtK: true,
      passed: true,
      latencyMs: 10
    },
    {
      id: 'u1',
      kind: 'unanswerable',
      type: 'no-answer',
      top: [{ relevanceScore: 0.7 }],
      topSimilarity: 0.7,
      passed: true,
      latencyMs: 20
    }
  ];

  const summary = summarizeEvaluatedCases(entries, { topK: 5, noAnswerThreshold: 0.6 });

  assert.equal(summary.metrics.abstention.falseAcceptanceRate, 1);
  assert.equal(summary.metrics.abstention.falseRejectionRate, 1);
  assert.equal(summary.passed, false);
});
