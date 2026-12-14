import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ANSWERABILITY_DECISIONS,
  buildAnswerabilityTelemetry,
  evaluateAnswerability,
  evaluateAnswerabilityForMode
} from '../../server/retrieval/answerability.js';
import { isShadowMode, resolveAnswerabilityMode } from '../../server/retrieval/answerabilityConfig.js';

test('answerability decisions are explicit', () => {
  assert.deepEqual(ANSWERABILITY_DECISIONS, [
    'ANSWERABLE',
    'INSUFFICIENT_CONTEXT',
    'CONFLICTING_EVIDENCE',
    'GENERAL_KNOWLEDGE_FALLBACK'
  ]);
});

test('empty retrieval results produce insufficient context', () => {
  const decision = evaluateAnswerability({ query: 'What changed?', sources: [] });

  assert.equal(decision.decision, 'INSUFFICIENT_CONTEXT');
  assert.ok(decision.reasons.includes('NO_RETRIEVED_EVIDENCE'));
  assert.equal(decision.strength, 'none');
  assert.equal(decision.calibratedProbability, null);
  assert.match(decision.calibration.status, /uncalibrated/);
});

test('native retrieval score kinds are preserved and not normalized', () => {
  const dense = evaluateAnswerability({
    query: 'deployment rollback',
    retrieval: { retrieval: { strategy: 'dense', scoreKind: 'cosine' } },
    sources: [{ chunkId: 'd1', documentId: 'doc1', chunkText: 'deployment rollback steps', relevanceScore: 0.91, denseRank: 1 }]
  });
  const lexical = evaluateAnswerability({
    query: 'deployment rollback',
    retrieval: { retrieval: { strategy: 'lexical', scoreKind: 'rank' } },
    sources: [{ chunkId: 'l1', documentId: 'doc1', chunkText: 'deployment rollback steps', relevanceScore: 1, lexicalRank: 1 }]
  });
  const hybrid = evaluateAnswerability({
    query: 'deployment rollback',
    retrieval: { retrieval: { strategy: 'hybrid', scoreKind: 'rrf' } },
    sources: [{ chunkId: 'h1', documentId: 'doc1', chunkText: 'deployment rollback steps', relevanceScore: 0.98, rrfScore: 0.016 }]
  });
  const reranked = evaluateAnswerability({
    query: 'deployment rollback',
    retrieval: { retrieval: { strategy: 'hybrid', scoreKind: 'rerank' } },
    sources: [{ chunkId: 'h1', documentId: 'doc1', chunkText: 'deployment rollback steps', relevanceScore: 0.98, rrfScore: 0.016, rerankScore: 0.8 }]
  });

  assert.equal(dense.features.nativeTopScore, 0.91);
  assert.ok(dense.scoreKinds.includes('cosine'));
  assert.match(dense.calibration.key, /scoreKind:cosine/);

  assert.equal(lexical.features.nativeTopScore, 1);
  assert.ok(lexical.scoreKinds.includes('rank'));
  assert.match(lexical.calibration.key, /scoreKind:rank/);

  assert.equal(hybrid.features.nativeTopScore, 0.98);
  assert.ok(hybrid.scoreKinds.includes('rrf'));
  assert.match(hybrid.calibration.key, /scoreKind:rrf/);

  assert.equal(reranked.features.scoreKind, 'rerank');
  assert.equal(reranked.features.nativeScoreKind, 'rrf');
  assert.ok(reranked.scoreKinds.includes('rerank'));
  assert.ok(reranked.scoreKinds.includes('rrf'));
  assert.equal(reranked.features.rerankScore, 0.8);
});

test('cross-document evidence can be sufficient', () => {
  const decision = evaluateAnswerability({
    query: 'How do we rotate deployment credentials?',
    retrieval: { retrieval: { strategy: 'hybrid', scoreKind: 'rrf' } },
    sources: [
      { chunkId: 'c1', documentId: 'doc1', chunkText: 'Rotate deployment keys on schedule.' },
      { chunkId: 'c2', documentId: 'doc2', chunkText: 'Credentials rotation requires deployment owners to rotate tokens.' }
    ],
    topK: 6
  });

  assert.equal(decision.decision, 'ANSWERABLE');
  assert.equal(decision.features.crossChunk, true);
  assert.equal(decision.features.crossDocument, true);
  assert.equal(decision.features.distinctDocumentCount, 2);
  assert.ok(decision.features.queryCoverage >= 0.4);
  assert.match(decision.calibration.key, /topK:6/);
});

test('conflicting evidence is surfaced separately from insufficiency', () => {
  const decision = evaluateAnswerability({
    query: 'Should the legacy export be enabled?',
    sources: [
      { chunkId: 'c1', documentId: 'doc1', chunkText: 'The legacy export is enabled for audits.' },
      { chunkId: 'c2', documentId: 'doc2', chunkText: 'The legacy export is disabled for audits.' }
    ]
  });

  assert.equal(decision.decision, 'CONFLICTING_EVIDENCE');
  assert.equal(decision.features.conflictingEvidence, true);
  assert.ok(decision.reasons.some((reason) => reason.startsWith('CONFLICT:')));
});

test('partial evidence is insufficient and irrelevant evidence suggests fallback', () => {
  const insufficient = evaluateAnswerability({
    query: 'What is the release approval date?',
    sources: [{ chunkId: 'c1', documentId: 'doc1', chunkText: 'Release notes describe what the archive contains.' }]
  });
  const fallback = evaluateAnswerability({
    query: 'What is the capital of France?',
    sources: [{ chunkId: 'c1', documentId: 'doc1', chunkText: 'Deployment rollback runbook.' }]
  });

  assert.equal(insufficient.decision, 'INSUFFICIENT_CONTEXT');
  assert.ok(insufficient.reasons.some((reason) => reason.startsWith('QUERY_COVERAGE:')));
  assert.equal(fallback.decision, 'GENERAL_KNOWLEDGE_FALLBACK');
});

test('only shadow mode evaluates and emits telemetry', () => {
  assert.equal(resolveAnswerabilityMode(''), 'shadow');
  assert.equal(resolveAnswerabilityMode('legacy'), 'legacy');
  assert.equal(resolveAnswerabilityMode('shAdOw'), 'shadow');
  assert.equal(resolveAnswerabilityMode('enforce'), 'enforce');
  assert.equal(isShadowMode('shadow'), true);
  assert.throws(() => resolveAnswerabilityMode('unknown'), /Unsupported ANSWERABILITY_MODE/);

  const options = {
    mode: 'shadow',
    query: 'deployment rollback',
    sources: [{ chunkId: 'c1', documentId: 'doc1', chunkText: 'deployment rollback steps' }]
  };
  const decision = evaluateAnswerabilityForMode(options);

  assert.equal(evaluateAnswerabilityForMode({ ...options, mode: 'legacy' }), null);
  assert.equal(evaluateAnswerabilityForMode({ ...options, mode: 'enforce' }), null);
  assert.ok(decision);

  const telemetry = buildAnswerabilityTelemetry(decision, {
    surface: 'generation',
    legacyMode: 'fallback'
  });

  assert.equal(telemetry.type, 'answerability.shadow');
  assert.equal(telemetry.mode, 'shadow');
  assert.equal(telemetry.userFacingMode, 'fallback');
  assert.equal(telemetry.calibratedProbability, null);
  const serializedTelemetry = JSON.stringify(telemetry);
  assert.equal(serializedTelemetry.includes('deployment rollback'), false);
  assert.equal(serializedTelemetry.includes('chunkText'), false);
  assert.equal(serializedTelemetry.includes('doc1'), false);
  assert.equal(buildAnswerabilityTelemetry(null, { surface: 'chat' }), null);
});
