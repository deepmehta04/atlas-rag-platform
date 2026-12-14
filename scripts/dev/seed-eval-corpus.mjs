import { readFile, writeFile } from 'node:fs/promises';
import { URL, pathToFileURL } from 'node:url';

import { Pool } from 'pg';

import { chunkText } from '../../server/ingestion/chunkText.js';
import { EmbeddingRepository } from '../../server/embeddings/embeddingRepository.js';
import { createEmbeddingProvider } from '../../server/embeddings/createEmbeddingProvider.js';
import { assertRuntimeConfigMatchesManifest } from '../../server/embeddings/embeddingManifest.js';
import { resolveEmbeddingSpaceForProvider } from '../../server/embeddings/embeddingSpaces.js';
import { resolveSafeEvalTarget, verifySafeEvalTarget } from './lib/safe-target.mjs';
import { validateEvalPlan } from './lib/resolve-cases.mjs';

/**
 * Seeds ONLY the new ("action": "seed") documents of the retrieval-evaluation
 * plan into a disposable staging database, leaving every pre-existing document
 * and chunk untouched. It never issues a DELETE. Cases are resolved to concrete
 * chunk indices by querying the database, so labels always point at real chunks.
 *
 * The default target is never inferred from DATABASE_URL.
 */

const DEFAULT_PLAN = new URL('./fixtures/retrieval-eval-plan.json', import.meta.url);
const DEFAULT_OUT = new URL('./fixtures/retrieval-eval-cases.resolved.json', import.meta.url);

function parseArgs(argv) {
  const args = {
    databaseUrl: null,
    plan: DEFAULT_PLAN,
    out: DEFAULT_OUT,
    userId: 'staging-user',
    dryRun: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => argv[(i += 1)];
    switch (token) {
      case '--database-url': args.databaseUrl = next(); break;
      case '--plan': args.plan = next(); break;
      case '--out': args.out = next(); break;
      case '--user-id': args.userId = next(); break;
      case '--dry-run': args.dryRun = true; break;
      default: throw new Error(`Unknown argument: ${token}`);
    }
  }

  return args;
}

async function documentExists(queryable, id) {
  const { rows } = await queryable.query(
    `
      SELECT id, user_id, file_name, file_size_bytes, extracted_text, source_type, status, progress
      FROM documents WHERE id = $1;
    `,
    [id]
  );

  return rows[0] ?? null;
}

export async function assertSeededDocumentMatches(queryable, existing, { document, userId, chunks, spaceId }) {
  const expectedBytes = Buffer.byteLength(document.text, 'utf8');

  if (
    existing.file_name !== document.fileName ||
    existing.user_id !== userId ||
    existing.extracted_text !== document.text ||
    Number(existing.file_size_bytes) !== expectedBytes ||
    existing.source_type !== 'upload' ||
    existing.status !== 'ready' ||
    Number(existing.progress) !== 100
  ) {
    throw new Error(`Document ${document.id} already exists but does not match the planned seed data; refusing to modify it.`);
  }

  const { rows } = await queryable.query(
    `
      SELECT chunk_index, content, character_count, embedding_space_id, embedding IS NOT NULL AS has_embedding
      FROM chunks
      WHERE document_id = $1
      ORDER BY chunk_index ASC;
    `,
    [document.id]
  );

  if (rows.length !== chunks.length) {
    throw new Error(`Document ${document.id} already exists with ${rows.length} chunks but the plan expects ${chunks.length}; refusing to modify it.`);
  }

  for (let index = 0; index < chunks.length; index += 1) {
    const expected = chunks[index];
    const row = rows[index];

    if (
      Number(row.chunk_index) !== expected.chunkIndex ||
      row.content !== expected.content ||
      Number(row.character_count) !== expected.characterCount ||
      row.has_embedding !== true ||
      row.embedding_space_id !== spaceId
    ) {
      throw new Error(`Document ${document.id} chunk ${expected.chunkIndex} does not match the planned seed data; refusing to modify it.`);
    }
  }
}

async function insertDocument(queryable, { document, userId }) {
  await queryable.query(
    `
      INSERT INTO documents (id, user_id, file_name, file_type, file_size_bytes, storage_path, extracted_text, source_type, status, progress, ready_at, updated_at)
      VALUES ($1, $2, $3, 'text/plain', $4, NULL, $5, 'upload', 'chunking', 0, NULL, now());
    `,
    [document.id, userId, document.fileName, Buffer.byteLength(document.text, 'utf8'), document.text]
  );
}

async function insertChunks(queryable, { documentId, chunks }) {
  const stored = [];

  for (const chunk of chunks) {
    const { rows } = await queryable.query(
      `
        INSERT INTO chunks (document_id, chunk_index, content, character_count)
        VALUES ($1, $2, $3, $4)
        RETURNING id, chunk_index;
      `,
      [documentId, chunk.chunkIndex, chunk.content, chunk.characterCount]
    );
    stored.push(rows[0]);
  }

  return stored;
}

async function markDocumentReady(queryable, documentId, spaceId) {
  const result = await queryable.query(
    `
      UPDATE documents
      SET status = 'ready',
          progress = 100,
          failure_reason = NULL,
          ready_at = now(),
          updated_at = now()
      WHERE id = $1
        AND NOT EXISTS (
          SELECT 1
          FROM chunks
          WHERE document_id = $1
            AND (embedding IS NULL OR embedding_space_id IS DISTINCT FROM $2)
        )
      RETURNING id
    `,
    [documentId, spaceId]
  );

  if (result.rowCount !== 1) {
    throw new Error(`Refusing to mark ${documentId} ready: it still has chunks without embeddings for space ${spaceId}.`);
  }
}

async function resolveMarkersFromDb(queryable, { documentId, marker }) {
  const { rows } = await queryable.query(
    'SELECT chunk_index FROM chunks WHERE document_id = $1 AND position($2 in content) > 0 ORDER BY chunk_index;',
    [documentId, marker]
  );
  return rows.map((row) => Number(row.chunk_index));
}

async function resolveCases(queryable, cases) {
  const resolved = [];

  for (const testCase of cases) {
    if (testCase.expectNoAnswer) {
      resolved.push({
        id: testCase.id,
        kind: testCase.kind ?? null,
        query: testCase.query,
        ...(testCase.split ? { split: testCase.split } : {}),
        ...(testCase.datasetVersion ? { datasetVersion: testCase.datasetVersion } : {}),
        expectNoAnswer: true,
        maxSimilarity: testCase.maxSimilarity ?? null
      });
      continue;
    }

    const byChunk = new Map();

    for (const rel of testCase.relevance ?? []) {
      const indices = await resolveMarkersFromDb(queryable, { documentId: rel.documentId, marker: rel.marker });

      if (indices.length === 0) {
        throw new Error(`Case "${testCase.id}": marker not found in DB for ${rel.documentId}: "${rel.marker}"`);
      }

      const grade = rel.grade ?? 1;
      for (const chunkIndex of indices) {
        const key = `${rel.documentId}::${chunkIndex}`;
        if (!byChunk.has(key) || grade > byChunk.get(key).grade) {
          byChunk.set(key, { documentId: rel.documentId, chunkIndex, grade });
        }
      }
    }

    resolved.push({
      id: testCase.id,
      kind: testCase.kind ?? null,
      query: testCase.query,
      ...(testCase.split ? { split: testCase.split } : {}),
      ...(testCase.datasetVersion ? { datasetVersion: testCase.datasetVersion } : {}),
      relevance: [...byChunk.values()]
    });
  }

  return resolved;
}

function planSeeding(plan) {
  const seed = plan.documents.filter((doc) => (doc.action ?? 'seed') === 'seed');
  const reuse = plan.documents.filter((doc) => doc.action === 'reuse');
  return { seed, reuse };
}

export async function seedEvalCorpus({ queryable, plan, userId, provider, space, summary }) {
  if (!Array.isArray(plan.documents) || !Array.isArray(plan.cases)) {
    throw new Error('Plan must contain "documents" and "cases" arrays.');
  }

  validateEvalPlan(plan);
  const { seed, reuse } = planSeeding(plan);
  const embeddingRepository = new EmbeddingRepository(queryable);

  for (const doc of reuse) {
    const existing = await documentExists(queryable, doc.id);
    if (!existing) {
      throw new Error(`Reused document ${doc.id} is not present in the target database.`);
    }
  }

  for (const doc of seed) {
    const existing = await documentExists(queryable, doc.id);
    const chunks = chunkText(doc.text, plan.chunking);

    if (existing) {
      await assertSeededDocumentMatches(queryable, existing, {
        document: doc,
        userId,
        chunks,
        spaceId: space.id
      });
      summary.skipped.push({ id: doc.id, fileName: doc.fileName, reason: 'already present (not modified)' });
      console.log(`  skipped ${doc.fileName} (already present, untouched)`);
      continue;
    }

    await insertDocument(queryable, { document: doc, userId });
    const stored = await insertChunks(queryable, { documentId: doc.id, chunks });
    const vectors = await provider.embedMany(chunks.map((chunk) => chunk.content));

    if (vectors.length !== stored.length) {
      throw new Error(`Embedding count mismatch for ${doc.fileName}.`);
    }

    for (let index = 0; index < stored.length; index += 1) {
      if (vectors[index].length !== space.dimensions) {
        throw new Error(`Unexpected BGE embedding dimension ${vectors[index].length}; expected ${space.dimensions}.`);
      }

      const updated = await embeddingRepository.updateChunkEmbedding(stored[index].id, vectors[index], {
        spaceId: space.id,
        client: queryable
      });

      if (!updated) {
        throw new Error(`Chunk ${stored[index].id} disappeared before its ${space.id} embedding was persisted.`);
      }
    }

    await markDocumentReady(queryable, doc.id, space.id);
    summary.inserted.push({ id: doc.id, fileName: doc.fileName, chunks: stored.length });
    console.log(`  seeded ${doc.fileName} (${stored.length} chunks, ${space.dimensions}-d)`);
  }

  for (const doc of reuse) {
    const existing = await documentExists(queryable, doc.id);
    if (!existing) {
      throw new Error(`Reused document ${doc.id} disappeared before resolution.`);
    }
    const expected = chunkText(doc.text, plan.chunking).length;
    const { rows } = await queryable.query('SELECT count(*)::int AS n FROM chunks WHERE document_id = $1;', [doc.id]);
    if (rows[0].n !== expected) {
      throw new Error(`Reused document ${doc.id} has ${rows[0].n} chunks in DB but the plan expects ${expected}. Aborting to avoid mismatched labels.`);
    }
    summary.reused.push({ id: doc.id, fileName: existing.file_name, chunks: rows[0].n });
  }

  const resolved = await resolveCases(queryable, plan.cases);
  summary.resolvedCases = resolved.length;
  return resolved;
}

export async function seedEvalCorpusInTransaction({ pool, plan, userId, provider, space, summary }) {
  const client = await pool.connect();
  let transactionOpen = true;

  try {
    await client.query('BEGIN');
    const resolved = await seedEvalCorpus({ queryable: client, plan, userId, provider, space, summary });
    await client.query('COMMIT');
    transactionOpen = false;
    return resolved;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch {
        transactionOpen = false;
      }
    }
    throw error;
  } finally {
    client.release();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const env = process.env;
  const target = resolveSafeEvalTarget({ databaseUrl: args.databaseUrl, env });
  const plan = JSON.parse(await readFile(args.plan, 'utf8'));

  if (!Array.isArray(plan.documents) || !Array.isArray(plan.cases)) {
    throw new Error('Plan must contain "documents" and "cases" arrays.');
  }

  const { seed } = planSeeding(plan);
  const summary = {
    target: target.safeLabel,
    dryRun: args.dryRun,
    userId: args.userId,
    toSeed: seed.map((doc) => ({ id: doc.id, fileName: doc.fileName, chunks: chunkText(doc.text, plan.chunking).length })),
    reused: [],
    inserted: [],
    skipped: [],
    resolvedCases: 0,
    out: String(args.out)
  };

  if (args.dryRun) {
    const pool = new Pool({ connectionString: target.connectionString, ssl: false });
    try {
      await verifySafeEvalTarget(pool, target);

      for (const doc of plan.documents.filter((entry) => entry.action === 'reuse')) {
        const existing = await documentExists(pool, doc.id);
        if (!existing) {
          throw new Error(`Reused document ${doc.id} is not present in ${target.safeLabel}.`);
        }
        const { rows } = await pool.query('SELECT count(*)::int AS n FROM chunks WHERE document_id = $1;', [doc.id]);
        summary.reused.push({ id: doc.id, fileName: existing.file_name, chunks: rows[0].n });
      }
      for (const doc of seed) {
        const existing = await documentExists(pool, doc.id);
        summary.skipped.push({ id: doc.id, exists: Boolean(existing) });
      }
      summary.previewCases = previewCases(plan);
      summary.resolvedCases = summary.previewCases.length;
    } finally {
      await pool.end();
    }

    console.log(JSON.stringify(summary, null, 2));
    console.log('SEED EVAL CORPUS DRY-RUN: OK (no writes performed)');
    return;
  }

  assertRuntimeConfigMatchesManifest(env);
  const provider = createEmbeddingProvider({ providerName: 'local' });
  const space = resolveEmbeddingSpaceForProvider('local', env);
  const pool = new Pool({ connectionString: target.connectionString, ssl: false });

  try {
    await verifySafeEvalTarget(pool, target);
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector;');

    const resolved = await seedEvalCorpusInTransaction({
      pool,
      plan,
      userId: args.userId,
      provider,
      space,
      summary
    });

    await writeFile(args.out, `${JSON.stringify(resolved, null, 2)}\n`, 'utf8');

    console.log(JSON.stringify(summary, null, 2));
    console.log('SEED EVAL CORPUS: OK');
  } finally {
    await pool.end();
  }
}

function previewCases(plan) {
  return plan.cases.map((testCase) => {
    if (testCase.expectNoAnswer) {
      return { id: testCase.id, kind: testCase.kind ?? null, query: testCase.query, expectNoAnswer: true };
    }
    return {
      id: testCase.id,
      kind: testCase.kind ?? null,
      query: testCase.query,
      markers: (testCase.relevance ?? []).length
    };
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(`seed-eval-corpus: ${error.message}`);
    process.exitCode = 1;
  });
}
