import { toSql } from 'pgvector';

import { DatabaseError, ValidationError } from '../errors.js';

const MAX_LEXICAL_QUERY_LENGTH = 500;
const MAX_LEXICAL_TERMS = 32;
const MAX_LEXICAL_TERM_LENGTH = 64;

function toLexicalTsQuery(query) {
  const normalizedQuery = String(query).trim();

  if (normalizedQuery.length > MAX_LEXICAL_QUERY_LENGTH) {
    throw new ValidationError(`Lexical query exceeds the ${MAX_LEXICAL_QUERY_LENGTH} character limit.`);
  }

  const terms = normalizedQuery
    .match(/[\p{L}\p{N}]+/gu)
    ?.map((term) => term.slice(0, MAX_LEXICAL_TERM_LENGTH))
    .filter(Boolean) ?? [];

  if (terms.length > MAX_LEXICAL_TERMS) {
    throw new ValidationError(`Lexical query exceeds the ${MAX_LEXICAL_TERMS} term limit.`);
  }

  return terms.join(' | ');
}

export class SearchRepository {
  constructor(pool) {
    this.pool = pool;
  }

  async searchChunksByEmbedding(embedding, limit = 10, { spaceId = null, includeLegacyUnknown = false } = {}) {
    if (this.pool === null) {
      throw new DatabaseError('DATABASE_URL is not configured.');
    }

    const result = await this.pool.query(
      `
        SELECT
          chunks.id,
          chunks.document_id,
          documents.file_name,
          chunks.chunk_index,
          chunks.content,
          1 - (chunks.embedding <=> $1::vector) AS similarity
        FROM chunks
        INNER JOIN documents
          ON documents.id = chunks.document_id
        WHERE chunks.embedding IS NOT NULL
          AND (
            $3::text IS NULL
            OR chunks.embedding_space_id = $3
            OR ($4::boolean AND chunks.embedding_space_id IS NULL)
          )
        ORDER BY chunks.embedding <=> $1::vector ASC, chunks.created_at ASC
        LIMIT $2
      `,
      [toSql(embedding), limit, spaceId, includeLegacyUnknown]
    );

    return result.rows.map((row) => ({
      chunkId: row.id,
      documentId: row.document_id,
      fileName: row.file_name,
      chunkIndex: Number(row.chunk_index),
      similarity: Number(row.similarity),
      chunkText: row.content
    }));
  }

  async searchChunksByEmbeddingForUser({
    userId,
    embedding,
    limit = 10,
    conversationId,
    spaceId = null,
    includeLegacyUnknown = false,
    documentIds = []
  }) {
    if (this.pool === null) {
      throw new DatabaseError('DATABASE_URL is not configured.');
    }

    const documentIdFilter = Array.isArray(documentIds) && documentIds.length > 0 ? documentIds : null;

    const result = await this.pool.query(
      `
        SELECT
        chunks.id,
        chunks.document_id,
        documents.file_name,
        chunks.chunk_index,
        chunks.content,
        1 - (chunks.embedding <=> $2::vector) AS similarity
        FROM chunks
        INNER JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.embedding IS NOT NULL
          AND documents.user_id = $1
          AND ($4::uuid IS NULL OR chunks.document_id IN (
            SELECT document_id FROM conversation_documents
            WHERE conversation_id = $4::uuid
          ))
          AND (
            $5::text IS NULL
            OR chunks.embedding_space_id = $5
            OR ($6::boolean AND chunks.embedding_space_id IS NULL)
          )
          AND ($7::uuid[] IS NULL OR chunks.document_id = ANY($7::uuid[]))
        ORDER BY chunks.embedding <=> $2::vector ASC, chunks.created_at ASC
        LIMIT $3
      `,
      [userId, toSql(embedding), limit, conversationId ?? null, spaceId, includeLegacyUnknown, documentIdFilter]
    );

    return result.rows.map((row) => ({
      chunkId: row.id,
      documentId: row.document_id,
      fileName: row.file_name,
      chunkIndex: Number(row.chunk_index),
      similarity: Number(row.similarity),
      chunkText: row.content
    }));
  }

  async searchChunksByTextForUser({
    userId,
    query,
    limit = 10,
    conversationId,
    spaceId = null,
    includeLegacyUnknown = false,
    documentIds = []
  }) {
    if (this.pool === null) {
      throw new DatabaseError('DATABASE_URL is not configured.');
    }

    if (typeof query !== 'string' || query.trim().length === 0) {
      throw new DatabaseError('A non-empty text query is required for lexical search.');
    }

    const documentIdFilter = Array.isArray(documentIds) && documentIds.length > 0 ? documentIds : null;

    const result = await this.pool.query(
      `
        WITH search_query AS (
          SELECT to_tsquery('english', $2) AS q
        )
        SELECT
          chunks.id,
          chunks.document_id,
          documents.file_name,
          chunks.chunk_index,
          chunks.content,
          ts_rank_cd(to_tsvector('english', chunks.content), search_query.q, 32) AS lexical_score
        FROM chunks
        INNER JOIN documents ON documents.id = chunks.document_id
        CROSS JOIN search_query
        WHERE chunks.embedding IS NOT NULL
          AND documents.user_id = $1
          AND search_query.q IS NOT NULL
          AND search_query.q <> ''::tsquery
          AND ($4::uuid IS NULL OR chunks.document_id IN (
            SELECT document_id FROM conversation_documents
            WHERE conversation_id = $4::uuid
          ))
          AND (
            $5::text IS NULL
            OR chunks.embedding_space_id = $5
            OR ($6::boolean AND chunks.embedding_space_id IS NULL)
          )
          AND ($7::uuid[] IS NULL OR chunks.document_id = ANY($7::uuid[]))
        ORDER BY lexical_score DESC, chunks.created_at ASC
        LIMIT $3
      `,
      [userId, toLexicalTsQuery(query), limit, conversationId ?? null, spaceId, includeLegacyUnknown, documentIdFilter]
    );

    return result.rows.map((row) => ({
      chunkId: row.id,
      documentId: row.document_id,
      fileName: row.file_name,
      chunkIndex: Number(row.chunk_index),
      lexicalScore: Number(row.lexical_score),
      chunkText: row.content
    }));
  }

  async summarizeIncompatibleEmbeddingsForUser({
    userId,
    spaceId,
    includeLegacyUnknown = false,
    conversationId = null
  } = {}) {
    if (this.pool === null) {
      throw new DatabaseError('DATABASE_URL is not configured.');
    }

    if (typeof userId !== 'string' || userId.length === 0) {
      throw new DatabaseError('A user id is required to check retrieval compatibility.');
    }

    if (typeof spaceId !== 'string' || spaceId.length === 0) {
      throw new DatabaseError('An embedding space id is required to check retrieval compatibility.');
    }

    const result = await this.pool.query(
      `
        SELECT
          COALESCE(chunks.embedding_space_id, 'legacy-unknown') AS embedding_space,
          COUNT(*)::int AS chunk_count
        FROM chunks
        INNER JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.embedding IS NOT NULL
          AND documents.user_id = $1
          AND ($4::uuid IS NULL OR chunks.document_id IN (
            SELECT document_id FROM conversation_documents
            WHERE conversation_id = $4::uuid
          ))
          AND chunks.embedding_space_id IS DISTINCT FROM $2::text
          AND ($3::boolean = false OR chunks.embedding_space_id IS NOT NULL)
        GROUP BY 1
        ORDER BY 1
      `,
      [userId, spaceId, includeLegacyUnknown, conversationId ?? null]
    );

    const spaces = result.rows.map((row) => ({
      spaceId: row.embedding_space,
      chunkCount: Number(row.chunk_count)
    }));

    return {
      total: spaces.reduce((sum, entry) => sum + entry.chunkCount, 0),
      spaces
    };
  }

  async countCompatibleEmbeddingsForUser({
    userId,
    spaceId = null,
    includeLegacyUnknown = false,
    conversationId = null
  } = {}) {
    if (this.pool === null) {
      throw new DatabaseError('DATABASE_URL is not configured.');
    }

    if (typeof userId !== 'string' || userId.length === 0) {
      throw new DatabaseError('A user id is required to count compatible embeddings.');
    }

    if (typeof spaceId !== 'string' || spaceId.length === 0) {
      throw new DatabaseError('An embedding space id is required to count compatible embeddings.');
    }

    const result = await this.pool.query(
      `
        SELECT COUNT(*)::int AS compatible_count
        FROM chunks
        INNER JOIN documents ON documents.id = chunks.document_id
        WHERE chunks.embedding IS NOT NULL
          AND documents.user_id = $1
          AND ($4::uuid IS NULL OR chunks.document_id IN (
            SELECT document_id FROM conversation_documents
            WHERE conversation_id = $4::uuid
          ))
          AND (
            chunks.embedding_space_id = $2
            OR ($3::boolean AND chunks.embedding_space_id IS NULL)
          )
      `,
      [userId, spaceId, includeLegacyUnknown, conversationId ?? null]
    );

    return Number(result.rows[0]?.compatible_count ?? 0);
  }
}
