import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';

import { Client } from 'pg';
import { toSql } from 'pgvector';

import { LOCAL_BGE_SPACE } from '../../server/embeddings/embeddingSpaces.js';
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

const USER_ONE = 'tenant-user-1';
const USER_TWO = 'tenant-user-2';
const DOC_ONE = 'c1000000-0000-4000-8000-000000000001';
const DOC_TWO = 'c1000000-0000-4000-8000-000000000002';
const DOC_DECOY = 'c2000000-0000-4000-8000-000000000001';
const CONVERSATION_ONE = 'd1000000-0000-4000-8000-000000000001';
const CHUNKS = {
  [DOC_ONE]: 'c3000000-0000-4000-8000-000000000001',
  [DOC_TWO]: 'c3000000-0000-4000-8000-000000000002',
  [DOC_DECOY]: 'c3000000-0000-4000-8000-000000000003'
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

function createService() {
  const searchRepository = new SearchRepository(pool);
  const searchService = createSearchService({
    embeddingProvider: { embed: async () => QUERY_VECTOR },
    searchRepository,
    dimensions: 384,
    space: LOCAL_BGE_SPACE
  });

  return createRetrievalService({
    searchService,
    strategy: 'dense',
    maxTopK: 25
  });
}

async function tagEmbedding(chunkId, embedding) {
  await pool.query(
    'UPDATE chunks SET embedding = $2::vector, embedding_space_id = $3 WHERE id = $1',
    [chunkId, toSql(embedding), LOCAL_BGE_SPACE.id]
  );
}

async function seed() {
  for (const [documentId, userId, fileName] of [
    [DOC_ONE, USER_ONE, 'tenant-one-primary.txt'],
    [DOC_TWO, USER_ONE, 'tenant-one-secondary.txt'],
    [DOC_DECOY, USER_TWO, 'tenant-two-decoy.txt']
  ]) {
    await insertDocument(pool, { id: documentId, fileName });
    await pool.query('UPDATE documents SET user_id = $2 WHERE id = $1', [documentId, userId]);
    await insertChunk(pool, {
      id: CHUNKS[documentId],
      documentId,
      chunkIndex: 0,
      content: 'quarterly revenue forecast approved by finance'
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

async function retrieve(service, query, options = {}) {
  const result = await service.retrieve(query, {
    userId: USER_ONE,
    topK: 10,
    ...options
  });
  return result.retrievedContext.map((match) => match.documentId);
}

before(async () => {
  if (configError) {
    throw configError;
  }

  if (!baseTarget) {
    skipReason = `Set ${INTEGRATION_DB_ENV} to a disposable local database to run these tests.`;
    return;
  }

  createdDatabase = `atlas_tenant_test_${process.pid}_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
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
  if (skipReason) {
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

test('identical queries across tenants never return the other tenant document', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createService();
  for (const strategy of ['dense', 'lexical', 'hybrid']) {
    const documentIds = await retrieve(service, 'quarterly revenue forecast', { strategy });
    assert.ok(documentIds.includes(DOC_ONE), `${strategy} should retrieve the tenant's own document`);
    assert.ok(!documentIds.includes(DOC_DECOY), `${strategy} leaked the other tenant document`);
  }
});

test('conversation and document filters never widen tenant visibility', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createService();

  for (const strategy of ['dense', 'lexical', 'hybrid']) {
    const conversationResults = await retrieve(service, 'quarterly revenue forecast', {
      strategy,
      conversationId: CONVERSATION_ONE
    });
    assert.deepEqual(new Set(conversationResults), new Set([DOC_ONE]));

    const documentResults = await retrieve(service, 'quarterly revenue forecast', {
      strategy,
      documentIds: [DOC_TWO]
    });
    assert.deepEqual(new Set(documentResults), new Set([DOC_TWO]));
  }
});

test('unanswerable queries return only tenant-scoped neighbours', async (t) => {
  if (skipReason) {
    return t.skip(skipReason);
  }

  const service = createService();
  for (const strategy of ['dense', 'lexical', 'hybrid']) {
    const documentIds = await retrieve(service, 'company mascot favourite colour', { strategy });
    assert.ok(!documentIds.includes(DOC_DECOY), `${strategy} leaked the other tenant document`);
    assert.ok(documentIds.every((id) => [DOC_ONE, DOC_TWO].includes(id)));
  }
});
