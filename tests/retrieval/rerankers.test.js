import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createTermOverlapReranker, termOverlapScore } from '../../server/retrieval/rerankers.js';

const match = (chunkText, relevanceScore = 0.1) => ({
  chunkId: chunkText,
  documentId: 'doc-1',
  chunkIndex: 1,
  chunkText,
  fileName: 'policy.txt',
  relevanceScore
});

test('term overlap reranker promotes chunks sharing query terms', () => {
  const reranker = createTermOverlapReranker();
  const ranked = reranker.rerank('return window refund timing', [
    match('shipping packages arrive quickly', 0.9),
    match('return window is thirty days and refunds follow', 0.2)
  ]);

  assert.equal(reranker.name, 'term-overlap-v1');
  assert.equal(ranked[0].chunkId, 'return window is thirty days and refunds follow');
  assert.ok(ranked[0].rerankScore > ranked[1].rerankScore);
});

test('term overlap score is bounded and phrase-aware', () => {
  const exact = termOverlapScore('return window', match('the return window is clear'));
  const partial = termOverlapScore('return window', match('return policy details'));

  assert.ok(exact > partial);
  assert.ok(exact <= 1);
  assert.equal(termOverlapScore('', match('anything')), 0);
});
