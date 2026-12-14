import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRetrievalService } from '../../server/retrieval/retrievalService.js';

function createMatch(chunkId, similarity, fileName = 'policy.txt') {
  return {
    chunkId,
    documentId: 'doc-1',
    fileName,
    chunkIndex: 1,
    similarity,
    lexicalScore: similarity / 10,
    chunkText: `${chunkId} policy details`,
    spaceId: 'space-1'
  };
}

function createSearchService({ dense = [], lexical = [] } = {}) {
  const calls = { dense: [], lexical: [] };

  return {
    calls,
    async search(query, options) {
      calls.dense.push({ query, options });
      return { matches: dense.map((match) => ({ ...match })) };
    },
    async searchLexical(query, options) {
      calls.lexical.push({ query, options });
      return { matches: lexical.map((match) => ({ ...match })) };
    }
  };
}

test('dense strategy preserves threshold filtering and adds relevance scores', async () => {
  const searchService = createSearchService({
    dense: [createMatch('a', 0.9), createMatch('b', 0.2)]
  });
  const service = createRetrievalService({ searchService, strategy: 'dense' });
  const result = await service.retrieve('return window', { userId: 'u1' });

  assert.deepEqual(result.retrievedContext.map((match) => match.chunkId), ['a']);
  assert.equal(result.retrievedContext[0].relevanceScore, 0.9);
  assert.equal(result.retrieval.scoreKind, 'cosine');
  assert.equal(searchService.calls.dense[0].options.documentIds.length, 0);
});

test('lexical strategy uses text search and rank-based relevance scores', async () => {
  const searchService = createSearchService({
    lexical: [createMatch('b', 0.1), createMatch('a', 0.2)]
  });
  const service = createRetrievalService({ searchService, strategy: 'lexical' });
  const result = await service.retrieve('return window', { userId: 'u1' });

  assert.deepEqual(result.retrievedContext.map((match) => match.chunkId), ['b', 'a']);
  assert.equal(result.retrievedContext[0].relevanceScore, 1);
  assert.equal(result.retrievedContext[1].relevanceScore, 0.5);
  assert.equal(result.retrieval.scoreKind, 'rank');
  assert.equal(searchService.calls.dense.length, 0);
});

test('hybrid strategy fuses dense and lexical candidates', async () => {
  const searchService = createSearchService({
    dense: [createMatch('a', 0.9), createMatch('b', 0.7)],
    lexical: [createMatch('b', 0.1), createMatch('c', 0.2)]
  });
  const service = createRetrievalService({ searchService, strategy: 'hybrid' });
  const result = await service.retrieve('return window', { userId: 'u1' });

  assert.deepEqual(result.retrievedContext.map((match) => match.chunkId), ['b', 'a', 'c']);
  assert.equal(result.retrieval.scoreKind, 'rrf');
  assert.ok(result.retrievedContext.every((match) => Number.isFinite(match.rrfScore)));
});

test('reranking applies after retrieval and before final truncation', async () => {
  const searchService = createSearchService({
    dense: [createMatch('shipping', 0.9), createMatch('return window refund', 0.7)]
  });
  const service = createRetrievalService({
    searchService,
    strategy: 'dense',
    reranker: 'term-overlap',
    rerankCandidateMultiplier: 2
  });
  const result = await service.retrieve('return window refund', { userId: 'u1', topK: 1 });

  assert.equal(result.retrievedContext[0].chunkId, 'return window refund');
  assert.equal(result.retrieval.scoreKind, 'rerank');
  assert.equal(searchService.calls.dense[0].options.limit, 2);
});

test('onStage reports stage durations without changing results', async () => {
  const searchService = createSearchService({
    dense: [createMatch('a', 0.9)],
    lexical: [createMatch('a', 0.9)]
  });
  const stages = [];
  const service = createRetrievalService({
    searchService,
    strategy: 'hybrid',
    onStage: (stage) => stages.push(stage)
  });

  const result = await service.retrieve('return window', { userId: 'u1' });

  assert.equal(result.retrieval.stages.length, 3);
  assert.deepEqual(stages.map((stage) => stage.name), ['dense', 'lexical', 'fusion']);
  assert.ok(stages.every((stage) => Number.isFinite(stage.durationMs)));
});

test('retrieval rejects unsupported strategies', async () => {
  const service = createRetrievalService({ searchService: createSearchService() });

  await assert.rejects(
    async () => service.retrieve('query', { userId: 'u1', strategy: 'magic' }),
    /Unsupported retrieval strategy/
  );
});
