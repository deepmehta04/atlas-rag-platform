import { EmbeddingSpaceError, ProviderError, ValidationError } from '../errors.js';
import { resolveDimensionsForService } from '../embeddings/embeddingSpaces.js';

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function describeIncompatibleSpaces(spaces) {
  return spaces
    .map((entry) => `${entry.spaceId} (${entry.chunkCount})`)
    .join(', ');
}

function normalizeRequest(query, { limit, userId, conversationId, documentIds } = {}, defaultTopK, maxTopK) {
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';

  if (!normalizedQuery) {
    throw new ValidationError('query is required.');
  }

  const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';

  if (!normalizedUserId) {
    throw new ValidationError('userId is required.');
  }

  const requestedLimit = parsePositiveInteger(limit, defaultTopK);

  return {
    normalizedQuery,
    normalizedUserId,
    topK: Math.min(requestedLimit, maxTopK),
    conversationId,
    documentIds
  };
}

function normalizeDocumentIds(documentIds) {
  return Array.isArray(documentIds)
    ? documentIds.filter((id) => typeof id === 'string' && id.length > 0)
    : [];
}

export function createSearchService({
  embeddingProvider,
  searchRepository,
  defaultTopK = 10,
  maxTopK = 25,
  dimensions,
  space = null
} = {}) {
  const embeddingDimensions = resolveDimensionsForService({ dimensions, provider: embeddingProvider, space });
  const includeLegacyUnknown = space?.legacyUnknownPolicy === 'include';

  if (space && typeof searchRepository?.summarizeIncompatibleEmbeddingsForUser !== 'function') {
    throw new ValidationError(
      `Search for embedding space "${space.id}" requires user-scoped compatibility checks before retrieval.`
    );
  }

  async function assertSearchCompatibility({ userId, conversationId }) {
    if (!space) {
      return;
    }

    const incompatible = await searchRepository.summarizeIncompatibleEmbeddingsForUser({
      userId,
      spaceId: space.id,
      includeLegacyUnknown,
      conversationId: conversationId ?? null
    });

    if (incompatible.total === 0) {
      return;
    }

    let compatibleCount = 0;

    if (typeof searchRepository.countCompatibleEmbeddingsForUser === 'function') {
      compatibleCount = await searchRepository.countCompatibleEmbeddingsForUser({
        userId,
        spaceId: space.id,
        includeLegacyUnknown,
        conversationId
      });
    }

    if (compatibleCount === 0) {
      throw new EmbeddingSpaceError(
        `Search is blocked: ${incompatible.total} stored embedding(s) for this `
          + `${conversationId ? 'conversation' : 'account'} do not belong to the active `
          + `space "${space.id}" (${describeIncompatibleSpaces(incompatible.spaces)}). `
          + 'Re-embed those documents or switch back to their embedding space before searching.',
        {
          spaceId: space.id,
          incompatibleSpaces: incompatible.spaces
        }
      );
    }
  }

  function withSpace(matches) {
    return space ? matches.map((match) => ({ ...match, spaceId: space.id })) : matches;
  }

  return {
    async assertCompatibility({ userId, conversationId } = {}) {
      const normalizedUserId = typeof userId === 'string' ? userId.trim() : '';

      if (!normalizedUserId) {
        throw new ValidationError('userId is required.');
      }

      await assertSearchCompatibility({ userId: normalizedUserId, conversationId });
    },

    async search(query, { limit, userId, conversationId, documentIds } = {}) {
      const request = normalizeRequest(query, { limit, userId, conversationId, documentIds }, defaultTopK, maxTopK);

      await assertSearchCompatibility({ userId: request.normalizedUserId, conversationId: request.conversationId });

      const queryEmbedding = await embeddingProvider.embed(request.normalizedQuery);

      if (!Array.isArray(queryEmbedding) || queryEmbedding.length === 0) {
        throw new ProviderError('Embedding provider returned an empty query embedding.', {
          provider: 'Embedding provider',
          statusCode: 502
        });
      }
      if (!queryEmbedding.every((item) => Number.isFinite(item))) {
        throw new ProviderError('Embedding provider returned invalid query embedding values.', {
          provider: 'Embedding provider',
          statusCode: 502
        });
      }
      if (queryEmbedding.length !== embeddingDimensions) {
        throw new ProviderError('Embedding provider returned query embedding with unexpected dimensions.', {
          provider: 'Embedding provider',
          statusCode: 502
        });
      }

      const matches = await searchRepository.searchChunksByEmbeddingForUser({
        userId: request.normalizedUserId,
        embedding: queryEmbedding,
        limit: request.topK,
        conversationId: request.conversationId,
        spaceId: space?.id ?? null,
        includeLegacyUnknown,
        documentIds: normalizeDocumentIds(request.documentIds)
      });

      return { matches: withSpace(matches) };
    },

    async searchLexical(query, { limit, userId, conversationId, documentIds } = {}) {
      if (typeof searchRepository.searchChunksByTextForUser !== 'function') {
        throw new ValidationError('Lexical retrieval requires a text-capable search repository.');
      }

      const request = normalizeRequest(query, { limit, userId, conversationId, documentIds }, defaultTopK, maxTopK);

      await assertSearchCompatibility({ userId: request.normalizedUserId, conversationId: request.conversationId });

      const matches = await searchRepository.searchChunksByTextForUser({
        userId: request.normalizedUserId,
        query: request.normalizedQuery,
        limit: request.topK,
        conversationId: request.conversationId,
        spaceId: space?.id ?? null,
        includeLegacyUnknown,
        documentIds: normalizeDocumentIds(request.documentIds)
      });

      return { matches: withSpace(matches) };
    }
  };
}
