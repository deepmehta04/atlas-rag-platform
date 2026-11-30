import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  assertSeededDocumentMatches,
  seedEvalCorpus,
  seedEvalCorpusInTransaction
} from '../../scripts/dev/seed-eval-corpus.mjs';

const DOCUMENT_ID = '11111111-1111-4111-8111-111111111111';
const SPACE = { id: 'space-1', dimensions: 3 };

const PLAN = {
  chunking: { chunkSize: 5, overlap: 0 },
  documents: [{
    id: DOCUMENT_ID,
    fileName: 'eval.txt',
    text: 'alpha beta'
  }],
  cases: [{
    id: 'case-1',
    query: 'alpha',
    relevance: [{ documentId: DOCUMENT_ID, marker: 'alpha', grade: 1 }]
  }]
};

function createSummary() {
  return { reused: [], inserted: [], skipped: [], resolvedCases: 0 };
}

function createFakeDb() {
  const documents = new Map();
  const chunks = [];
  const queries = [];
  let releases = 0;
  let chunkSequence = 0;

  const client = {
    async query(text, params = []) {
      queries.push({ text, params });

      if (text.trim() === 'BEGIN' || text.trim() === 'COMMIT' || text.trim() === 'ROLLBACK') {
        return { rowCount: 0, rows: [] };
      }

      if (text.includes('SELECT id, user_id, file_name')) {
        const row = documents.get(params[0]);
        return { rows: row ? [row] : [] };
      }

      if (text.includes('INSERT INTO documents')) {
        documents.set(params[0], {
          id: params[0],
          user_id: params[1],
          file_name: params[2],
          file_size_bytes: params[3],
          extracted_text: params[4],
          source_type: 'upload',
          status: 'chunking',
          progress: 0
        });
        return { rowCount: 1, rows: [] };
      }

      if (text.includes('INSERT INTO chunks')) {
        chunkSequence += 1;
        const row = {
          id: `chunk-${chunkSequence}`,
          document_id: params[0],
          chunk_index: params[1],
          content: params[2],
          character_count: params[3],
          embedding: null,
          embedding_space_id: null
        };
        chunks.push(row);
        return { rows: [{ id: row.id, chunk_index: row.chunk_index }] };
      }

      if (text.includes('SET embedding = $2::vector')) {
        const row = chunks.find((chunk) => chunk.id === params[0]);
        if (!row) {
          return { rows: [] };
        }
        row.embedding = params[1];
        row.embedding_space_id = params[2];
        return { rows: [{ ...row }] };
      }

      if (text.includes('UPDATE documents\n      SET status')) {
        const row = documents.get(params[0]);
        if (!row || chunks.some((chunk) => chunk.document_id === params[0] && chunk.embedding_space_id !== params[1])) {
          return { rowCount: 0, rows: [] };
        }
        row.status = 'ready';
        row.progress = 100;
        return { rowCount: 1, rows: [{ id: row.id }] };
      }

      if (text.includes('SELECT chunk_index, content, character_count')) {
        return {
          rows: chunks
            .filter((chunk) => chunk.document_id === params[0])
            .sort((left, right) => left.chunk_index - right.chunk_index)
            .map((chunk) => ({
              chunk_index: chunk.chunk_index,
              content: chunk.content,
              character_count: chunk.character_count,
              embedding_space_id: chunk.embedding_space_id,
              has_embedding: chunk.embedding !== null
            }))
        };
      }

      if (text.includes('SELECT count(*)::int AS n FROM chunks')) {
        return { rows: [{ n: chunks.filter((chunk) => chunk.document_id === params[0]).length }] };
      }

      if (text.includes('position($2 in content)')) {
        return {
          rows: chunks
            .filter((chunk) => chunk.document_id === params[0] && chunk.content.includes(params[1]))
            .map((chunk) => ({ chunk_index: chunk.chunk_index }))
        };
      }

      throw new Error(`Unexpected query: ${text.slice(0, 80)}`);
    },
    release() {
      releases += 1;
    }
  };

  return {
    client,
    chunks,
    documents,
    queries,
    get releases() {
      return releases;
    },
    pool: {
      connect: async () => client
    }
  };
}

function createProvider({ fail = false } = {}) {
  return {
    embedMany: async (texts) => {
      if (fail) {
        throw new Error('embedding provider failed');
      }
      return texts.map(() => Array(SPACE.dimensions).fill(0.1));
    }
  };
}

test('seedEvalCorpusInTransaction commits a complete seed and resolves cases', async () => {
  const db = createFakeDb();
  const summary = createSummary();

  const resolved = await seedEvalCorpusInTransaction({
    pool: db.pool,
    plan: PLAN,
    userId: 'eval-user',
    provider: createProvider(),
    space: SPACE,
    summary
  });

  assert.deepEqual(resolved, [{
    id: 'case-1',
    kind: null,
    query: 'alpha',
    relevance: [{ documentId: DOCUMENT_ID, chunkIndex: 1, grade: 1 }]
  }]);
  assert.equal(summary.inserted.length, 1);
  assert.equal(summary.resolvedCases, 1);
  assert.equal(db.documents.get(DOCUMENT_ID).status, 'ready');
  assert.ok(db.chunks.every((chunk) => chunk.embedding_space_id === SPACE.id && chunk.embedding !== null));
  assert.ok(db.queries.some((entry) => entry.text.trim() === 'BEGIN'));
  assert.ok(db.queries.some((entry) => entry.text.trim() === 'COMMIT'));
  assert.ok(!db.queries.some((entry) => entry.text.trim() === 'ROLLBACK'));
  assert.equal(db.releases, 1);
});

test('seedEvalCorpusInTransaction skips an exactly matching previous seed', async () => {
  const db = createFakeDb();
  const summary = createSummary();

  await seedEvalCorpusInTransaction({
    pool: db.pool,
    plan: PLAN,
    userId: 'eval-user',
    provider: createProvider(),
    space: SPACE,
    summary
  });

  db.queries.length = 0;
  const secondSummary = createSummary();

  await seedEvalCorpusInTransaction({
    pool: db.pool,
    plan: PLAN,
    userId: 'eval-user',
    provider: createProvider(),
    space: SPACE,
    summary: secondSummary
  });

  assert.equal(secondSummary.inserted.length, 0);
  assert.equal(secondSummary.skipped.length, 1);
  assert.ok(!db.queries.some((entry) => entry.text.includes('INSERT INTO documents')));
  assert.ok(!db.queries.some((entry) => entry.text.includes('INSERT INTO chunks')));
  assert.ok(db.queries.some((entry) => entry.text.trim() === 'COMMIT'));
  assert.ok(!db.queries.some((entry) => entry.text.trim() === 'ROLLBACK'));
});

test('seedEvalCorpusInTransaction refuses to modify a divergent existing document', async () => {
  const db = createFakeDb();
  const summary = createSummary();
  db.documents.set(DOCUMENT_ID, {
    id: DOCUMENT_ID,
    user_id: 'different-user',
    file_name: 'different.txt',
    file_size_bytes: 1,
    extracted_text: 'different',
    source_type: 'upload',
    status: 'ready',
    progress: 100
  });

  await assert.rejects(
    () => seedEvalCorpusInTransaction({
      pool: db.pool,
      plan: PLAN,
      userId: 'eval-user',
      provider: createProvider(),
      space: SPACE,
      summary
    }),
    /does not match the planned seed data/
  );

  assert.ok(db.queries.some((entry) => entry.text.trim() === 'ROLLBACK'));
  assert.ok(!db.queries.some((entry) => entry.text.trim() === 'COMMIT'));
  assert.equal(db.releases, 1);
});

test('seedEvalCorpusInTransaction rolls back when embedding fails', async () => {
  const db = createFakeDb();
  const summary = createSummary();

  await assert.rejects(
    () => seedEvalCorpusInTransaction({
      pool: db.pool,
      plan: PLAN,
      userId: 'eval-user',
      provider: createProvider({ fail: true }),
      space: SPACE,
      summary
    }),
    /embedding provider failed/
  );

  assert.ok(db.queries.some((entry) => entry.text.includes('INSERT INTO documents')));
  assert.ok(db.queries.some((entry) => entry.text.includes('INSERT INTO chunks')));
  assert.ok(db.queries.some((entry) => entry.text.trim() === 'ROLLBACK'));
  assert.ok(!db.queries.some((entry) => entry.text.trim() === 'COMMIT'));
  assert.equal(db.releases, 1);
});

test('assertSeededDocumentMatches accepts a complete matching document', async () => {
  const db = createFakeDb();
  const summary = createSummary();

  await seedEvalCorpus({
    queryable: db.client,
    plan: PLAN,
    userId: 'eval-user',
    provider: createProvider(),
    space: SPACE,
    summary
  });

  await assertSeededDocumentMatches(db.client, db.documents.get(DOCUMENT_ID), {
    document: PLAN.documents[0],
    userId: 'eval-user',
    chunks: [{ chunkIndex: 1, content: 'alpha', characterCount: 5 }, { chunkIndex: 2, content: ' beta', characterCount: 5 }],
    spaceId: SPACE.id
  });
});
