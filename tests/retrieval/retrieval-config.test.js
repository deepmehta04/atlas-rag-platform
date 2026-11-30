import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createRetrievalConfig } from '../../server/retrieval/config.js';

test('retrieval config defaults to dense with reranking off', () => {
  assert.deepEqual(createRetrievalConfig({}), {
    strategy: 'dense',
    fusionK: 60,
    reranker: 'off',
    rerankCandidateMultiplier: 3
  });
});

test('retrieval config accepts hybrid with term overlap reranking', () => {
  const config = createRetrievalConfig({
    RETRIEVAL_STRATEGY: 'hybrid',
    RETRIEVAL_FUSION_K: '30',
    RETRIEVAL_RERANKER: 'term-overlap',
    RETRIEVAL_RERANK_CANDIDATE_MULTIPLIER: '4'
  });

  assert.equal(config.strategy, 'hybrid');
  assert.equal(config.fusionK, 30);
  assert.equal(config.reranker, 'term-overlap');
  assert.equal(config.rerankCandidateMultiplier, 4);
});

test('retrieval config rejects unsupported strategies and rerankers', () => {
  assert.throws(() => createRetrievalConfig({ RETRIEVAL_STRATEGY: 'magic' }), /RETRIEVAL_STRATEGY/);
  assert.throws(() => createRetrievalConfig({ RETRIEVAL_RERANKER: 'magic' }), /RETRIEVAL_RERANKER/);
});
