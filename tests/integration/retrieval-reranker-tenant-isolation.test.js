import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { Client } from 'pg';
import { toSql } from 'pgvector';

import { LOCAL_BGE_SPACE } from '../../server/embeddings/embeddingSpaces.js';
import { createTermOverlapReranker } from '../../server/retrieval/rerankers.js';
import { createRetrievalService } from '../../server/retrieval/retrievalService.js';
import { createSearchService } from '../../server/search/searchService.js';
import { SearchRepository } from '../../server/search/searchRepository.js';
import {
  INTEGRATION_DB_ENV,
  applySchema,
  createIntegrationPool,
  insertChunk,
  insertDocument,
  resetSchema,
  resolveIntegrationTarget,
  verifyIntegrationTarget
} from './lib/backfill-harness.js';

const USER_ONE = 'reranker-tenant-user-1';
const USER_TWO = 'reranker-tenant-user-2';
const DOC_ONE = 'e1000000-0000-4000-8000-000000000001';
const DOC_TWO = 'e1000000-0000-4000-8000-000000000002';
const DOC_DECOY = 'e2000000-0000-4000-8000-000000000001';
const CONVERSATION_ONE = 'f1000000-0000-4000-8000-000000000001';
const CHUNKS = {
  [DOC_ONE]: 'e3000000-0000-4000-8000-000000000001',
  [DOC_TWO]: 'e3000000-0000-4000-8000-000000000002',
  [DOC_DECOY]: 'e3000000-0000-4000-8000-000000000003'
};

const QUERY_VECTOR = Array.from({ length: 384 }, (_, index) => (index % 3 === 0 ? 0.4 : 0.2));
const DECOY_VECTOR = Array.from({ length: 384 }, (_, index) => (index % 2 === 0 ? -0.3 : 0.1));

let baseTarget = null;
let configError = null;

try {
  baseTarget = resolveIntegrationTarget();
} catch (error) {
  configError = error;
}

let pool = null;
let adminClient = null;
let createdDatabase = null;
let skipReason = null;

function deriveConnectionString(connectionString, database) {
  const url = new URL(connectionString);
  url.pathname = `/${database}`;
  return url.toString();
}

async function seed() {
  for (const [documentId, userId, fileName] of [
    [DOC_ONE, USER_ONE, 'tenant-one-rerank-primary.txt'],
    [DOC_TWO, USER_ONE, 'tenant-one-rerank-secondary.txt'],
    [DOC_DECOY, USER_TWO, 'tenant-two-rerank-decoy.txt']
  ]) {
    await insertDocument(pool, { id: documentId, fileName });
    await pool.query('UPDATE documents SET user_id = $2 WHERE id = $1', [documentId, userId]);
    await insertChunk(pool, {
      id: CHUNKS[documentId],
      documentId,
      chunkIndex: 0,
      content: documentId === DOC_DECOY
        ? 'quarterly revenue forecast approved by finance approved by finance approved by finance'
        : 'quarterly revenue forecast approved by finance'
    });
    await tagEmbedding(CHUNKS[documentId], documentId === DOC_DECOY ? DECOY_VECTOR : QUERY_VECTOR);
  }

  await pool.query(
    'INSERT INTO chat_threads (id, user_id, title) VALUES ($1, $2, $3)',
    [CONVERSATION_ONE, USER_ONE, 'tenant one conversation']
  );
  await pool.query(
    'INSERT INTO conversation_documents (conversation_id, document_id) VALUES ($1, $2)',
    [CONVERSATION_ONE, DOC_ONE]
  );
}

async function tagEmbedding(chunkId, embedding) {
  await pool.query(
    'UPDATE chunks SET embedding = $2::vector, embedding_space_id = $3 WHERE id = $1',
    [chunkId, toSql(embedding), LOCAL_BGE_SPACE.id]
  );
}

function createRerankedService(strategy) {
  const searchRepository = new SearchRepository(pool);
  const searchService = createSearchService({
    embeddingProvider: { embed: async () => QUERY_VECTOR },
    searchRepository,
    dimensions: 384,
    space: LOCAL_BGE_SPACE
  });

  return createRetrievalService({
    searchService,
    strategy,
    maxTopK: 25,
    reranker: createTermOverlapReranker(),
    rerankCandidateMultiplier: 3
  });
}

before(async () => {
  if (configError) {
    throw configError;
  }

  if (!baseTarget) {
    skipReason = `Set ${INTEGRATION_DB_ENV} to a disposable local database to run these tests.`;
    return;
  }

  createdDatabase = `atlas_reranker_tenant_test_${process.pid}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  if (!/^[a-z0-9_]+$/i.test(createdDatabase)) {
    throw new Error('Unsafe generated database identifier.');
  }

  adminClient = new Client({
    connectionString: deriveConnectionString(baseTarget.connectionString, 'postgres')
  });
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE "${createdDatabase}"`);

  pool = createIntegrationPool({
    connectionString: deriveConnectionString(baseTarget.connectionString, createdDatabase),
    database: createdDatabase,
    host: baseTarget.host,
    port: baseTarget.port
  });
  await verifyIntegrationTarget(pool, { database: createdDatabase });
  await applySchema(pool);
});

beforeEach(async () => {
  if (skipReason || !pool) {
    return;
  }

  await resetSchema(pool);
  await applySchema(pool);
  await seed();
});

after(async () => {
  if (pool) {
    await pool.end();
    pool = null;
  }

  if (adminClient && createdDatabase) {
    try {
      await adminClient.query(`DROP DATABASE IF EXISTS "${createdDatabase}" WITH (FORCE)`);
    } finally {
      await adminClient.end();
    }
  } else if (adminClient) {
    await adminClient.end();
  }
});

test('dense reranking never returns another tenant and reranker cannot promote adversarial decoy', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createRerankedService('dense');
  const result = await service.retrieve('quarterly revenue forecast approved by finance', {
    userId: USER_ONE,
    topK: 5
  });

  const documentIds = result.retrievedContext.map((match) => match.documentId);
  assert.deepEqual(documentIds, [DOC_ONE, DOC_TWO]);
  assert.equal(result.retrieval.scoreKind, 'rerank');
  assert.ok(result.retrieval.stages.some((stage) => stage.name === 'rerank'));
});

test('hybrid reranking never returns another tenant across dense and lexical fusion', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createRerankedService('hybrid');
  const result = await service.retrieve('quarterly revenue forecast approved by finance', {
    userId: USER_ONE,
    topK: 5
  });

  const documentIds = result.retrievedContext.map((match) => match.documentId);
  assert.deepEqual(documentIds, [DOC_ONE, DOC_TWO]);
  assert.equal(result.retrieval.scoreKind, 'rerank');
  assert.ok(result.retrieval.stages.some((stage) => stage.name === 'fusion'));
  assert.ok(result.retrieval.stages.some((stage) => stage.name === 'rerank'));
});

test('conversation-scoped dense reranking does not widen to sibling or other-tenant documents', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createRerankedService('dense');
  const result = await service.retrieve('quarterly revenue forecast approved by finance', {
    userId: USER_ONE,
    topK: 5,
    conversationId: CONVERSATION_ONE
  });

  const documentIds = result.retrievedContext.map((match) => match.documentId);
  assert.deepEqual(documentIds, [DOC_ONE]);
});

test('document-scoped hybrid reranking does not widen to other users or documents', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createRerankedService('hybrid');
  const result = await service.retrieve('quarterly revenue forecast approved by finance', {
    userId: USER_ONE,
    topK: 5,
    documentIds: [DOC_TWO]
  });

  const documentIds = result.retrievedContext.map((match) => match.documentId);
  assert.deepEqual(documentIds, [DOC_TWO]);
  assert.ok(!documentIds.includes(DOC_DECOY));
});
