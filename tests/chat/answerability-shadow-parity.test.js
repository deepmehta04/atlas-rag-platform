import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createChatService } from '../../server/chat/chatService.js';

function createChatServiceWithTelemetry(telemetry, { docCount = 1 } = {}) {
  const conversation = { id: 'c1', title: 'Existing thread' };
  const sources = [
    { chunkId: 'c1', documentId: 'd1', chunkText: 'q term here', relevanceScore: 0.8, rrfScore: 0.02 }
  ];

  return createChatService({
    conversationRepository: {
      getConversationByIdForUser: async () => conversation,
      createConversation: async () => conversation,
      listRecentMessagesForUser: async () => [],
      appendConversationTurnForUser: async () => ({}),
      updateConversationTitleForUser: async () => conversation,
      listConversationsForUser: async () => [],
      getMessagesByConversationId: async () => []
    },
    conversationDocumentRepository: {
      countByConversation: async () => docCount,
      listByConversation: async () => []
    },
    retrievalService: {
      async retrieve(query) {
        return {
          query,
          retrievedContext: sources,
          retrieval: { strategy: 'hybrid', scoreKind: 'rrf' }
        };
      }
    },
    generationService: {
      async generateFromPrompt({ sources: activeSources }) {
        return { answer: 'A', sources: activeSources };
      },
      generateStreamFromPrompt() {
        return (async function* stream() {
          yield 'A';
        })();
      }
    },
    documentsRepository: {},
    storageProvider: {},
    chunkService: {},
    historyLimit: 6,
    retrievalTopK: 6,
    similarityThreshold: 0.5,
    answerabilityMode: 'shadow',
    onAnswerabilityTelemetry: (event) => telemetry.push(event)
  });
}

test('chat and streaming parity preserve user-facing behavior in shadow mode', async () => {
  const telemetry = [];
  const service = createChatServiceWithTelemetry(telemetry);
  const query = 'q term here';

  const chatResult = await service.chat({ conversationId: 'c1', message: query, userId: 'u1' });
  const streamResult = await service.chatStream({ conversationId: 'c1', message: query, userId: 'u1' });
  let streamed = '';
  for await (const chunk of streamResult.stream) {
    streamed += chunk;
  }

  assert.equal(chatResult.answer, 'A');
  assert.equal(chatResult.sources.length, 1);
  assert.equal(streamed, 'A');
  assert.equal(streamResult.sources.length, 1);
  assert.equal(telemetry.length, 2);
  assert.ok(telemetry.every((event) => event.type === 'answerability.shadow'));
  assert.deepEqual(telemetry.map((event) => event.surface), ['chat', 'chatStream']);
  assert.equal(telemetry[0].decision, telemetry[1].decision);
  assert.equal(telemetry[0].userFacingMode, telemetry[1].userFacingMode);
  assert.equal(telemetry[0].userFacingMode, 'rag');
  assert.equal(telemetry[0].calibratedProbability, null);
});

test('summary chat and streaming handle zero conversation documents in shadow mode', async () => {
  const telemetry = [];
  const service = createChatServiceWithTelemetry(telemetry, { docCount: 0 });

  const chatResult = await service.chat({ conversationId: 'c1', message: 'summarize this', userId: 'u1' });
  const streamResult = await service.chatStream({ conversationId: 'c1', message: 'summarize this', userId: 'u1' });
  let streamed = '';
  for await (const chunk of streamResult.stream) {
    streamed += chunk;
  }

  assert.equal(chatResult.answer, 'A');
  assert.equal(chatResult.sources.length, 0);
  assert.equal(streamed, 'A');
  assert.equal(streamResult.sources.length, 0);
  assert.deepEqual(telemetry.map((event) => event.surface), ['chat', 'chatStream']);
  assert.ok(telemetry.every((event) => event.userFacingMode === 'fallback'));
});
