import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createGenerationService } from '../../server/generation/generationService.js';

function createRetrievalServiceMock(retrievedContext, retrieval) {
  return {
    async retrieve(query) {
      return { query, retrievedContext, retrieval };
    }
  };
}

function createService({ retrievedContext, retrieval, telemetry = [] }) {
  return createGenerationService({
    retrievalService: createRetrievalServiceMock(retrievedContext, retrieval),
    generationProvider: {
      async generate() {
        return { answerText: 'ok' };
      }
    },
    buildPrompt: () => ({ messages: [{ role: 'user', content: 'p' }] }),
    defaultSimilarityThreshold: 0.5,
    defaultTopK: 6,
    maxTopK: 12,
    answerabilityMode: 'shadow',
    onAnswerabilityTelemetry: (event) => telemetry.push(event)
  });
}

test('dense retrieval score semantics preserve the 0.50 boundary', async () => {
  const below = createService({ retrievedContext: [{ relevanceScore: 0.499, chunkText: 'q term' }], retrieval: { strategy: 'dense', scoreKind: 'cosine' } });
  const atBoundary = createService({ retrievedContext: [{ relevanceScore: 0.5, chunkText: 'q term here' }], retrieval: { strategy: 'dense', scoreKind: 'cosine' } });

  assert.deepEqual((await below.generate('q', { userId: 'u1' })).sources, []);
  assert.equal((await atBoundary.generate('q term here', { userId: 'u1' })).sources.length, 1);
});

test('lexical rank-derived and hybrid RRF scores are not reinterpreted by the production gate', async () => {
  const lexical = createService({
    retrievedContext: [{ relevanceScore: 1, lexicalRank: 1, chunkText: 'irrelevant' }],
    retrieval: { strategy: 'lexical', scoreKind: 'rank' }
  });
  const hybrid = createService({
    retrievedContext: [{ relevanceScore: 0.9, rrfScore: 0.02, chunkText: 'irrelevant' }],
    retrieval: { strategy: 'hybrid', scoreKind: 'rrf' }
  });

  assert.deepEqual((await lexical.generate('q', { userId: 'u1' })).sources, []);
  assert.deepEqual((await hybrid.generate('q', { userId: 'u1' })).sources, []);
});

test('reranker ordering does not replace native score semantics', async () => {
  const service = createService({
    retrievedContext: [
      { relevanceScore: 0.6, rerankScore: 0.9, rrfScore: 0.01, chunkText: 'no overlap' },
      { relevanceScore: 0.8, rerankScore: 0.1, rrfScore: 0.02, chunkText: 'more overlap here terms' }
    ],
    retrieval: { strategy: 'hybrid', scoreKind: 'rerank' }
  });

  assert.deepEqual((await service.generate('q', { userId: 'u1' })).sources, []);
});

test('shadow mode emits structured telemetry for empty, insufficient, conflicting, and cross-chunk evidence without changing output', async () => {
  const cases = [
    {
      name: 'empty',
      query: 'q',
      sources: [],
      retrieval: { strategy: 'dense', scoreKind: 'cosine' },
      expected: 'INSUFFICIENT_CONTEXT'
    },
    {
      name: 'insufficient',
      query: 'What is the release approval date?',
      sources: [{ chunkId: 'c1', documentId: 'd1', chunkText: 'Release notes describe what the archive contains.', relevanceScore: 0.8 }],
      retrieval: { strategy: 'dense', scoreKind: 'cosine' },
      expected: 'INSUFFICIENT_CONTEXT'
    },
    {
      name: 'conflicting',
      query: 'Should the legacy export be enabled?',
      sources: [
        { chunkId: 'c1', documentId: 'd1', chunkText: 'The legacy export is enabled for audits.', relevanceScore: 0.8 },
        { chunkId: 'c2', documentId: 'd2', chunkText: 'The legacy export is disabled for audits.', relevanceScore: 0.7 }
      ],
      retrieval: { strategy: 'hybrid', scoreKind: 'rrf' },
      expected: 'CONFLICTING_EVIDENCE'
    },
    {
      name: 'cross-chunk',
      query: 'How do we rotate deployment credentials?',
      sources: [
        { chunkId: 'c1', documentId: 'd1', chunkText: 'Rotate deployment keys on schedule.', relevanceScore: 0.8 },
        { chunkId: 'c2', documentId: 'd1', chunkText: 'Credentials rotation requires deployment owners to rotate tokens.', relevanceScore: 0.7 }
      ],
      retrieval: { strategy: 'hybrid', scoreKind: 'rrf' },
      expected: 'ANSWERABLE'
    }
  ];

  for (const testCase of cases) {
    const telemetry = [];
    const service = createService({ retrievedContext: testCase.sources, retrieval: testCase.retrieval, telemetry });
    const answer = await service.generate(testCase.query, { userId: 'u1' });

    assert.equal(telemetry.length, 1, `${testCase.name} emitted telemetry`);
    assert.equal(telemetry[0].type, 'answerability.shadow');
    assert.equal(telemetry[0].mode, 'shadow');
    assert.equal(telemetry[0].decision, testCase.expected, `${testCase.name} decision`);
    assert.equal(telemetry[0].calibratedProbability, null);
    assert.equal(answer.answer, 'ok');
  }
});
