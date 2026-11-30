import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_FUSION_K, reciprocalRankFusion } from '../../server/retrieval/rankFusion.js';

const match = (id) => ({ chunkId: id, documentId: `doc-${id}`, chunkIndex: 1, chunkText: id });

test('reciprocal rank fusion rewards agreement across lists', () => {
  const fused = reciprocalRankFusion([
    [match('a'), match('b'), match('c')],
    [match('b'), match('a'), match('d')]
  ]);

  assert.equal(DEFAULT_FUSION_K, 60);
  assert.equal(fused[0].chunkId, 'a');
  assert.equal(fused[1].chunkId, 'b');
  assert.ok(fused[0].rrfScore > fused[2].rrfScore);
  assert.deepEqual(fused[0].fusionSourceLists.map((entry) => entry.rank), [1, 2]);
});

test('reciprocal rank fusion supports weights and ignores unidentifiable matches', () => {
  const fused = reciprocalRankFusion(
    [
      [match('a')],
      [match('b')]
    ],
    { weights: [3, 1] }
  );

  assert.equal(fused[0].chunkId, 'a');
  assert.equal(fused[1].chunkId, 'b');
  assert.deepEqual(reciprocalRankFusion([[{ documentId: null }]]), []);
});
