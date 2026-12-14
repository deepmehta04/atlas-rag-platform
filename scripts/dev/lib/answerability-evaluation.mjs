export const ANSWERABILITY_DECISION_LABELS = Object.freeze([
  'ANSWERABLE',
  'INSUFFICIENT_CONTEXT',
  'CONFLICTING_EVIDENCE',
  'GENERAL_KNOWLEDGE_FALLBACK'
]);

export const EXPECTED_ANSWERABILITY_BY_KIND = Object.freeze({
  answerable: 'ANSWERABLE',
  'exact-identifier': 'ANSWERABLE',
  'cross-chunk': 'ANSWERABLE',
  'cross-document': 'ANSWERABLE',
  ambiguous: 'ANSWERABLE',
  'similar-terminology': 'ANSWERABLE',
  'conflicting-evidence': 'CONFLICTING_EVIDENCE',
  'insufficient-evidence': 'INSUFFICIENT_CONTEXT',
  unanswerable: 'INSUFFICIENT_CONTEXT'
});

export function expectedAnswerabilityDecision(kind) {
  const expected = EXPECTED_ANSWERABILITY_BY_KIND[kind];

  if (!expected) {
    throw new Error(`No expected answerability decision for kind "${kind ?? 'unknown'}".`);
  }

  return expected;
}

function emptyDecisionCounts() {
  return Object.fromEntries(ANSWERABILITY_DECISION_LABELS.map((decision) => [decision, 0]));
}

function safeRatio(numerator, denominator) {
  return denominator > 0 ? Number((numerator / denominator).toFixed(4)) : null;
}

export function summarizeAnswerabilityCases(entries = []) {
  const evaluated = entries.filter((entry) => entry?.answerability?.decision);

  if (evaluated.length === 0) {
    return null;
  }

  const confusion = Object.fromEntries(
    ANSWERABILITY_DECISION_LABELS.map((expected) => [expected, emptyDecisionCounts()])
  );
  const byKind = {};
  const decisions = emptyDecisionCounts();
  let correct = 0;

  for (const entry of evaluated) {
    const expected = expectedAnswerabilityDecision(entry.kind);
    const actual = entry.answerability.decision;

    if (!ANSWERABILITY_DECISION_LABELS.includes(actual)) {
      throw new Error(`Unexpected answerability decision "${actual}" for case "${entry.id ?? 'unknown'}".`);
    }

    confusion[expected][actual] += 1;
    decisions[actual] += 1;

    byKind[entry.kind] ??= {
      count: 0,
      expected,
      correct: 0,
      decisions: emptyDecisionCounts()
    };
    byKind[entry.kind].count += 1;
    byKind[entry.kind].decisions[actual] += 1;

    if (expected === actual) {
      correct += 1;
      byKind[entry.kind].correct += 1;
    }
  }

  const expectedAnswerable = ANSWERABILITY_DECISION_LABELS
    .filter((decision) => decision !== 'ANSWERABLE')
    .reduce((sum, decision) => sum + confusion[decision].ANSWERABLE, 0);
  const trueAnswerable = confusion.ANSWERABLE.ANSWERABLE;
  const falseReject = ANSWERABILITY_DECISION_LABELS
    .filter((decision) => decision !== 'ANSWERABLE')
    .reduce((sum, decision) => sum + confusion.ANSWERABLE[decision], 0);
  const falseAccept = expectedAnswerable;
  const trueAbstain = [...ANSWERABILITY_DECISION_LABELS]
    .filter((decision) => decision !== 'ANSWERABLE')
    .reduce((sum, expected) => sum + confusion[expected][expected], 0);
  const answerableCount = trueAnswerable + falseReject;
  const notAnswerableCount = trueAbstain + falseAccept;
  const truePositiveRate = safeRatio(trueAnswerable, answerableCount);
  const trueNegativeRate = safeRatio(trueAbstain, notAnswerableCount);

  return {
    cases: evaluated.length,
    evaluatorVersions: [...new Set(evaluated.map((entry) => entry.answerability.evaluatorVersion).filter(Boolean))],
    split: [...new Set(evaluated.map((entry) => entry.split).filter(Boolean))],
    correct,
    accuracy: safeRatio(correct, evaluated.length),
    balancedAccuracy: truePositiveRate === null || trueNegativeRate === null
      ? null
      : Number(((truePositiveRate + trueNegativeRate) / 2).toFixed(4)),
    confusion,
    decisions,
    binary: {
      answerableCount,
      notAnswerableCount,
      trueAnswerable,
      falseReject,
      falseAccept,
      trueAbstain,
      falseAcceptanceRate: safeRatio(falseAccept, notAnswerableCount),
      falseRejectionRate: safeRatio(falseReject, answerableCount)
    },
    byKind
  };
}
