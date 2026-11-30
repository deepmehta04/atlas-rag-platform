import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SearchRepository } from '../../server/search/searchRepository.js';

function createRecorder(rows = []) {
  const calls = [];
  return {
    calls,
    async query(text, params) {
      calls.push({ text, params });
      return { rows };
    }
  };
}

test('space-aware search excludes legacy unknown vectors by default', async () => {
  const pool = createRecorder();
  const repository = new SearchRepository(pool);

  await repository.searchChunksByEmbeddingForUser({
    userId: 'user-1',
    embedding: [0.1, 0.2],
    spaceId: 'active-space'
  });

  assert.equal(pool.calls[0].params[5], false);
});

test('compatibility checks exclude legacy unknown vectors by default', async () => {
  const pool = createRecorder();
  const repository = new SearchRepository(pool);
  let summary;

  try {
    summary = await repository.summarizeIncompatibleEmbeddingsForUser({ userId: 'user-1', spaceId: 'active-space' });
  } catch {
    // parses the recorded query below even when the recorder returns no COUNT row
  }

  assert.deepEqual(pool.calls[0].params, ['user-1', 'active-space', false, null]);
  assert.ok(summary);
});

test('legacy inclusion remains available as an explicit compatibility choice', async () => {
  const pool = createRecorder();
  const repository = new SearchRepository(pool);

  await repository.searchChunksByEmbeddingForUser({
    userId: 'user-1',
    embedding: [0.1, 0.2],
    spaceId: 'hosted-space',
    includeLegacyUnknown: true
  });

  assert.equal(pool.calls[0].params[5], true);
});

test('vector search applies an optional document id filter', async () => {
  const pool = createRecorder();
  const repository = new SearchRepository(pool);

  await repository.searchChunksByEmbeddingForUser({
    userId: 'user-1',
    embedding: [0.1, 0.2],
    spaceId: 'active-space',
    documentIds: ['doc-1', 'doc-2']
  });

  assert.deepEqual(pool.calls[0].params[6], ['doc-1', 'doc-2']);
});

test('lexical search applies ownership, space, and document filters', async () => {
  const pool = createRecorder([{
    id: 'chunk-1',
    document_id: 'doc-1',
    file_name: 'policy.txt',
    chunk_index: 1,
    content: 'return window',
    lexical_score: 0.0312
  }]);
  const repository = new SearchRepository(pool);

  const rows = await repository.searchChunksByTextForUser({
    userId: 'user-1',
    query: 'return window',
    limit: 5,
    conversationId: 'conv-1',
    spaceId: 'active-space',
    includeLegacyUnknown: true,
    documentIds: ['doc-1']
  });

  assert.deepEqual(pool.calls[0].params, [
    'user-1',
    'return | window',
    5,
    'conv-1',
    'active-space',
    true,
    ['doc-1']
  ]);
  assert.equal(rows[0].lexicalScore, 0.0312);
  assert.equal(rows[0].similarity, undefined);
});

test('lexical search sanitises punctuation before building the tsquery', async () => {
  const pool = createRecorder([]);
  const repository = new SearchRepository(pool);

  await repository.searchChunksByTextForUser({ userId: 'user-1', query: 'return & window!' });

  assert.equal(pool.calls[0].params[1], 'return | window');
});

test('lexical search caps each sanitized term at 64 characters', async () => {
  const pool = createRecorder([]);
  const repository = new SearchRepository(pool);

  await repository.searchChunksByTextForUser({ userId: 'user-1', query: 'a'.repeat(100) });

  assert.equal(pool.calls[0].params[1], 'a'.repeat(64));
});

test('lexical search rejects oversized queries before querying the database', async () => {
  const pool = createRecorder([]);
  const repository = new SearchRepository(pool);

  await assert.rejects(
    async () => repository.searchChunksByTextForUser({ userId: 'user-1', query: 'word '.repeat(101) }),
    /character limit/
  );
  await assert.rejects(
    async () => repository.searchChunksByTextForUser({
      userId: 'user-1',
      query: Array.from({ length: 33 }, (_, index) => `term${index}`).join(' ')
    }),
    /term limit/
  );

  assert.equal(pool.calls.length, 0);
});

test('lexical search rejects an empty query without querying the database', async () => {
  const pool = createRecorder();
  const repository = new SearchRepository(pool);

  await assert.rejects(
    async () => repository.searchChunksByTextForUser({ userId: 'user-1', query: '   ' }),
    /non-empty text query/
  );
  assert.equal(pool.calls.length, 0);
});

test('lexical search keeps Unicode terms and strips SQL syntax from tsquery text', async () => {
  const pool = createRecorder([]);
  const repository = new SearchRepository(pool);

  await repository.searchChunksByTextForUser({
    userId: 'user-1',
    query: "Café 東京 123 '); DROP TABLE chunks; --"
  });

  assert.equal(pool.calls[0].params[1], 'Café | 東京 | 123 | DROP | TABLE | chunks');
});

test('lexical search counts repeated tokens toward the term limit', async () => {
  const pool = createRecorder([]);
  const repository = new SearchRepository(pool);

  await repository.searchChunksByTextForUser({
    userId: 'user-1',
    query: Array.from({ length: 32 }, () => 'repeat').join(' ')
  });

  assert.equal(pool.calls[0].params[1], Array.from({ length: 32 }, () => 'repeat').join(' | '));

  await assert.rejects(
    async () => repository.searchChunksByTextForUser({
      userId: 'user-1',
      query: Array.from({ length: 33 }, () => 'repeat').join(' ')
    }),
    /term limit/
  );
  assert.equal(pool.calls.length, 1);
});
