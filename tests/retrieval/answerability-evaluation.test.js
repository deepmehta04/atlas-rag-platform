import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  expectedAnswerabilityDecision,
  summarizeAnswerabilityCases
} from '../../scripts/dev/lib/answerability-evaluation.mjs';

function evaluatedCase(id, kind, decision) {
  return {
    id,
    kind,
    split: 'test',
    answerability: {
      evaluatorVersion: 'answerability-heuristic-v1',
      decision
    }
  };
}

test('expectedAnswerabilityDecision maps v3 kinds to evaluator outcomes', () => {
  assert.equal(expectedAnswerabilityDecision('answerable'), 'ANSWERABLE');
  assert.equal(expectedAnswerabilityDecision('cross-chunk'), 'ANSWERABLE');
  assert.equal(expectedAnswerabilityDecision('conflicting-evidence'), 'CONFLICTING_EVIDENCE');
  assert.equal(expectedAnswerabilityDecision('insufficient-evidence'), 'INSUFFICIENT_CONTEXT');
  assert.equal(expectedAnswerabilityDecision('unanswerable'), 'INSUFFICIENT_CONTEXT');
  assert.throws(() => expectedAnswerabilityDecision('unknown-kind'), /No expected answerability decision/);
});

test('summarizeAnswerabilityCases reports multiclass confusion and binary FAR/FRR', () => {
  const summary = summarizeAnswerabilityCases([
    evaluatedCase('a1', 'answerable', 'ANSWERABLE'),
    evaluatedCase('a2', 'cross-chunk', 'INSUFFICIENT_CONTEXT'),
    evaluatedCase('u1', 'unanswerable', 'ANSWERABLE'),
    evaluatedCase('u2', 'insufficient-evidence', 'INSUFFICIENT_CONTEXT'),
    evaluatedCase('c1', 'conflicting-evidence', 'CONFLICTING_EVIDENCE')
  ]);

  assert.equal(summary.cases, 5);
  assert.equal(summary.correct, 3);
  assert.equal(summary.accuracy, 0.6);
  assert.equal(summary.confusion.ANSWERABLE.ANSWERABLE, 1);
  assert.equal(summary.confusion.ANSWERABLE.INSUFFICIENT_CONTEXT, 1);
  assert.equal(summary.confusion.CONFLICTING_EVIDENCE.CONFLICTING_EVIDENCE, 1);
  assert.equal(summary.confusion.INSUFFICIENT_CONTEXT.ANSWERABLE, 1);
  assert.equal(summary.confusion.INSUFFICIENT_CONTEXT.INSUFFICIENT_CONTEXT, 1);
  assert.equal(summary.binary.answerableCount, 2);
  assert.equal(summary.binary.notAnswerableCount, 3);
  assert.equal(summary.binary.trueAnswerable, 1);
  assert.equal(summary.binary.falseReject, 1);
  assert.equal(summary.binary.falseAccept, 1);
  assert.equal(summary.binary.trueAbstain, 2);
  assert.equal(summary.binary.falseAcceptanceRate, 0.3333);
  assert.equal(summary.binary.falseRejectionRate, 0.5);
  assert.equal(summary.balancedAccuracy, 0.5834);
  assert.equal(summary.byKind['conflicting-evidence'].correct, 1);
  assert.deepEqual(summary.evaluatorVersions, ['answerability-heuristic-v1']);
  assert.deepEqual(summary.split, ['test']);
});

test('summarizeAnswerabilityCases returns null without evaluated cases', () => {
  assert.equal(summarizeAnswerabilityCases([]), null);
  assert.equal(summarizeAnswerabilityCases([{ id: 'x', kind: 'answerable' }]), null);
});

test('summarizeAnswerabilityCases rejects unexpected decisions', () => {
  assert.throws(
    () => summarizeAnswerabilityCases([evaluatedCase('a1', 'answerable', 'BOGUS')]),
    /Unexpected answerability decision/
  );
});
