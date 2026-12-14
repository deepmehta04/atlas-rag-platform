import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderRetrievalBenchmarkMarkdown } from '../../scripts/dev/lib/retrieval-report.mjs';

const REPORT = {
  generatedAt: '2026-12-01T00:00:00.000Z',
  commit: 'abc123',
  target: 'localhost:5432/atlas_retrieval_eval_disposable',
  provider: 'local',
  space: 'local-space',
  dataset: {
    id: 'atlas-retrieval-quality-v2',
    version: '2.0.0',
    planSha256: 'plan-hash',
    casesSha256: 'cases-hash',
    totalCases: 65,
    devCases: 37,
    testCases: 28
  },
  calibration: {
    threshold: 0.5,
    balancedAccuracy: 0.75,
    falseAcceptanceRate: 0.1,
    falseRejectionRate: 0.2
  },
  configurations: [{
    name: 'dense',
    label: 'A: dense',
    strategy: 'dense',
    rerank: 'off',
    answerability: {
      cases: 24,
      accuracy: 0.75,
      balancedAccuracy: 0.7,
      decisions: {
        ANSWERABLE: 15,
        INSUFFICIENT_CONTEXT: 8,
        CONFLICTING_EVIDENCE: 1,
        GENERAL_KNOWLEDGE_FALLBACK: 0
      },
      binary: {
        answerableCount: 18,
        trueAnswerable: 15,
        falseAccept: 2,
        falseReject: 3,
        trueAbstain: 4,
        falseAcceptanceRate: 0.3333,
        falseRejectionRate: 0.1667
      }
    },
    report: {
      passed: true,
      resource: { heapUsedDeltaBytes: 1, rssDeltaBytes: 2, cpuUserMicroseconds: 3, cpuSystemMicroseconds: 4 },
      strategies: [{
        metrics: {
          metricsByK: {
            5: { recallAtK: 0.8, ndcgAtK: 0.7 },
            10: { recallAtK: 0.9, ndcgAtK: 0.8 },
            20: { recallAtK: 1, ndcgAtK: 0.85 }
          },
          mrr: 0.75,
          abstention: { falseAcceptanceRate: 0.1, falseRejectionRate: 0.2 },
          latency: { p50Ms: 20, p95Ms: 42 },
          stageLatency: { dense: { meanMs: 8, p95Ms: 12, maxMs: 20 } },
          perKind: {
            answerable: {
              count: 20,
              passed: 18,
              mrr: 0.8,
              metricsByK: { 10: { recallAtK: 0.9, ndcgAtK: 0.8 } }
            }
          }
        }
      }]
    }
  }],
  notes: ['No production threshold changed.']
};

test('retrieval benchmark markdown includes provenance, metrics, and safety notes', () => {
  const markdown = renderRetrievalBenchmarkMarkdown(REPORT);

  assert.match(markdown, /# Retrieval quality benchmark/);
  assert.match(markdown, /Commit: abc123/);
  assert.match(markdown, /Plan SHA-256: plan-hash/);
  assert.match(markdown, /Recall@20/);
  assert.match(markdown, /p50 latency \(ms\)/);
  assert.match(markdown, /\| A: dense \| dense \| off \| 0\.8000 \| 0\.9000 \| 1\.0000 \|/);
  assert.match(markdown, /## Answerability \(new heuristic evaluator\)/);
  assert.match(markdown, /\| A: dense \| 24 \| 18 \| 15 \| 2 \| 3 \| 4 \| 33\.3% \| 16\.7% \| 75\.0% \| 70\.0% \|/);
  assert.match(markdown, /\| A: dense \| ANSWERABLE \| 15 \|/);
  assert.match(markdown, /\| answerable \| 20 \| 18 \|/);
  assert.match(markdown, /No production threshold changed\./);
});
