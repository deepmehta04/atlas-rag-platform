import { chunkText } from '../../../server/ingestion/chunkText.js';

/**
 * Offline, deterministic resolver that turns marker-labelled evaluation cases
 * into concrete (documentId, chunkIndex, grade) relevance pairs. Mirrors the
 * marker-resolution the seeder performs, but without touching a database, so the
 * proposed dataset can be validated and budgeted before anything is seeded.
 */

export function buildChunkIndex(documents = [], chunking = {}) {
  const index = new Map();

  for (const document of documents) {
    const chunks = chunkText(document.text, chunking).map((chunk) => ({
      chunkIndex: chunk.chunkIndex,
      content: chunk.content
    }));
    index.set(document.id, chunks);
  }

  return index;
}

function legacyEntries(testCase) {
  const documents = testCase.expectedDocumentIds
    ?? (testCase.expectedDocumentId ? [testCase.expectedDocumentId] : []);
  const chunks = testCase.expectedChunkIndices ?? [];
  const entries = [];

  if (chunks.length > 0) {
    for (const documentId of documents) {
      for (const chunkIndex of chunks) {
        entries.push({ documentId, chunkIndex, grade: 1 });
      }
    }
    return entries;
  }

  for (const documentId of documents) {
    entries.push({ documentId, grade: 1 });
  }

  return entries;
}

export function resolveCase(testCase, chunkIndex) {
  if (testCase.expectNoAnswer) {
    return {
      id: testCase.id ?? null,
      kind: testCase.kind ?? null,
      query: testCase.query,
      split: testCase.split ?? null,
      datasetVersion: testCase.datasetVersion ?? null,
      expectNoAnswer: true,
      maxSimilarity: testCase.maxSimilarity ?? null
    };
  }

  const source = Array.isArray(testCase.relevance) && testCase.relevance.length > 0
    ? testCase.relevance
    : legacyEntries(testCase);

  const resolved = [];

  for (const entry of source) {
    if (entry.chunkIndex !== undefined && entry.chunkIndex !== null) {
      resolved.push({ documentId: entry.documentId, chunkIndex: entry.chunkIndex, grade: entry.grade ?? 1 });
      continue;
    }

    const documentIds = entry.documentId ? [entry.documentId] : [...chunkIndex.keys()];

    for (const documentId of documentIds) {
      const chunks = chunkIndex.get(documentId) ?? [];

      if (entry.marker) {
        const matches = chunks.filter((chunk) => chunk.content.includes(entry.marker));

        if (matches.length === 0) {
          throw new Error(`Case "${testCase.id}": marker not found in ${documentId}: "${entry.marker}"`);
        }

        for (const match of matches) {
          resolved.push({ documentId, chunkIndex: match.chunkIndex, grade: entry.grade ?? 1 });
        }
      } else {
        resolved.push({ documentId, chunkIndex: null, grade: entry.grade ?? 1 });
      }
    }
  }

  const byKey = new Map();

  for (const entry of resolved) {
    const key = `${entry.documentId}::${entry.chunkIndex ?? '*'}`;
    const existing = byKey.get(key);
    if (!existing || entry.grade > existing.grade) {
      byKey.set(key, entry);
    }
  }

  return {
    id: testCase.id ?? null,
    kind: testCase.kind ?? null,
    query: testCase.query,
    split: testCase.split ?? null,
    datasetVersion: testCase.datasetVersion ?? null,
    relevance: [...byKey.values()]
  };
}

export function validateEvalPlan(plan, { requireSplits = false } = {}) {
  const documents = Array.isArray(plan?.documents) ? plan.documents : [];
  const cases = Array.isArray(plan?.cases) ? plan.cases : [];
  const errors = [];
  const documentIds = new Set();
  const caseIds = new Set();
  const queries = new Set();
  const splits = { dev: 0, test: 0 };

  if (documents.length === 0) {
    errors.push('plan must contain at least one document');
  }
  if (cases.length === 0) {
    errors.push('plan must contain at least one case');
  }

  for (const document of documents) {
    if (!document?.id || documentIds.has(document.id)) {
      errors.push(`duplicate or missing document id: ${document?.id ?? 'unknown'}`);
    }
    documentIds.add(document.id);
    if (typeof document?.text !== 'string' || document.text.trim().length === 0) {
      errors.push(`document ${document?.id ?? 'unknown'} has no text`);
    }
    if (typeof document?.fileName !== 'string' || document.fileName.trim().length === 0) {
      errors.push(`document ${document?.id ?? 'unknown'} has no fileName`);
    }
  }

  for (const testCase of cases) {
    if (!testCase?.id || caseIds.has(testCase.id)) {
      errors.push(`duplicate or missing case id: ${testCase?.id ?? 'unknown'}`);
    }
    caseIds.add(testCase.id);

    const normalizedQuery = typeof testCase?.query === 'string' ? testCase.query.trim().toLowerCase() : '';
    if (normalizedQuery.length === 0) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has no query`);
    } else if (queries.has(normalizedQuery)) {
      errors.push(`case ${testCase?.id ?? 'unknown'} duplicates a query`);
    } else {
      queries.add(normalizedQuery);
    }

    if (requireSplits && !['dev', 'test'].includes(testCase?.split)) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has invalid split "${testCase?.split ?? ''}"`);
    }
    if (testCase?.split === 'dev' || testCase?.split === 'test') {
      splits[testCase.split] += 1;
    }
    if (requireSplits && splits.dev === 0 && splits.test === 0) {
      errors.push('plan must include dev and test splits');
    }

    if (testCase?.expectNoAnswer) {
      continue;
    }

    const relevance = Array.isArray(testCase?.relevance) ? testCase.relevance : [];
    const legacyDocuments = Array.isArray(testCase?.expectedDocumentIds) ? testCase.expectedDocumentIds : [];
    if (relevance.length === 0 && legacyDocuments.length === 0) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has no relevance labels`);
    }

    for (const entry of relevance) {
      if (!documentIds.has(entry?.documentId)) {
        errors.push(`case ${testCase?.id ?? 'unknown'} references unknown document ${entry?.documentId ?? 'unknown'}`);
      }
      if (entry?.grade !== undefined && (!Number.isInteger(entry.grade) || entry.grade < 1 || entry.grade > 3)) {
        errors.push(`case ${testCase?.id ?? 'unknown'} has invalid grade ${entry.grade}`);
      }
      if (entry?.marker && entry?.chunkIndex === undefined) {
        const document = documents.find((item) => item.id === entry.documentId);
        if (document && !document.text.includes(entry.marker)) {
          errors.push(`case ${testCase?.id ?? 'unknown'} marker not found in document ${entry.documentId}`);
        }
      }
    }
  }

  if (requireSplits && (splits.dev === 0 || splits.test === 0)) {
    errors.push('plan must include both dev and test cases');
  }

  if (errors.length > 0) {
    throw new Error(`Invalid evaluation plan:\n- ${errors.join('\n- ')}`);
  }

  return {
    documents: documents.length,
    cases: cases.length,
    splits,
    answerable: cases.filter((testCase) => !testCase.expectNoAnswer).length,
    unanswerable: cases.filter((testCase) => testCase.expectNoAnswer).length
  };
}

export function resolveCases({ documents = [], cases = [], chunking = {} } = {}) {
  const chunkIndex = buildChunkIndex(documents, chunking);
  return cases.map((testCase) => resolveCase(testCase, chunkIndex));
}

export const V3_DATASET_ID = 'atlas-retrieval-quality-v3';
export const V3_DATASET_VERSION = '3.0.0';
export const V3_SCHEMA_VERSION = '3.0';

const V3_KINDS = new Set([
  'answerable',
  'exact-identifier',
  'cross-chunk',
  'cross-document',
  'ambiguous',
  'similar-terminology',
  'conflicting-evidence',
  'insufficient-evidence',
  'unanswerable'
]);

function countBy(items, selector) {
  const counts = {};
  for (const item of items) {
    const key = selector(item);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function intersection(left, right) {
  return [...left].filter((value) => right.has(value));
}

export function validateV3Disjointness(plan) {
  const topics = Array.isArray(plan?.topics) ? plan.topics : [];
  const documents = Array.isArray(plan?.documents) ? plan.documents : [];
  const cases = Array.isArray(plan?.cases) ? plan.cases : [];
  const errors = [];
  const topicById = new Map();
  const documentById = new Map();
  const splitTopics = { dev: new Set(), test: new Set() };
  const splitSources = { dev: new Set(), test: new Set() };
  const splitDocuments = { dev: new Set(), test: new Set() };

  for (const topic of topics) {
    if (!topic?.id || topicById.has(topic.id)) {
      errors.push(`duplicate or missing v3 topic id: ${topic?.id ?? 'unknown'}`);
      continue;
    }
    if (!['dev', 'test'].includes(topic.split)) {
      errors.push(`topic ${topic.id} has invalid split "${topic.split ?? ''}"`);
      continue;
    }
    if (typeof topic.sourceId !== 'string' || topic.sourceId.trim().length === 0) {
      errors.push(`topic ${topic.id} has no sourceId`);
    }

    topicById.set(topic.id, topic);
    splitTopics[topic.split].add(topic.id);
    if (topic.sourceId) {
      splitSources[topic.split].add(topic.sourceId);
    }
  }

  for (const document of documents) {
    if (!document?.id || documentById.has(document.id)) {
      errors.push(`duplicate or missing v3 document id: ${document?.id ?? 'unknown'}`);
      continue;
    }
    if (!['dev', 'test'].includes(document.split)) {
      errors.push(`document ${document.id} has invalid split "${document.split ?? ''}"`);
      continue;
    }
    if (typeof document.sourceId !== 'string' || document.sourceId.trim().length === 0) {
      errors.push(`document ${document.id} has no sourceId`);
    }

    const topic = topicById.get(document.topicId);
    if (!topic) {
      errors.push(`document ${document.id} references unknown topic ${document.topicId ?? 'unknown'}`);
    } else {
      if (topic.split !== document.split) {
        errors.push(`document ${document.id} split does not match topic ${topic.id}`);
      }
      if (document.sourceId !== topic.sourceId) {
        errors.push(`document ${document.id} source does not match topic ${topic.id}`);
      }
    }

    documentById.set(document.id, document);
    splitDocuments[document.split].add(document.id);
  }

  for (const topic of topics) {
    for (const documentId of topic.documentIds ?? []) {
      const document = documentById.get(documentId);
      if (!document) {
        errors.push(`topic ${topic.id} references unknown document ${documentId}`);
        continue;
      }
      if (document.topicId !== topic.id) {
        errors.push(`topic ${topic.id} lists document ${documentId} that belongs to ${document.topicId}`);
      }
      if (document.split !== topic.split) {
        errors.push(`topic ${topic.id} lists document ${documentId} from a different split`);
      }
    }
  }

  for (const [leftSplit, rightSplit] of [['dev', 'test'], ['test', 'dev']]) {
    for (const [label, sets] of [
      ['topic', { left: splitTopics[leftSplit], right: splitTopics[rightSplit] }],
      ['source', { left: splitSources[leftSplit], right: splitSources[rightSplit] }],
      ['document', { left: splitDocuments[leftSplit], right: splitDocuments[rightSplit] }]
    ]) {
      const shared = intersection(sets.left, sets.right);
      if (shared.length > 0) {
        errors.push(`${label} leakage between ${leftSplit} and ${rightSplit}: ${shared.join(', ')}`);
      }
    }
  }

  for (const testCase of cases) {
    if (!['dev', 'test'].includes(testCase?.split)) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has invalid split "${testCase?.split ?? ''}"`);
      continue;
    }

    const topic = topicById.get(testCase.topicId);
    if (!topic) {
      errors.push(`case ${testCase.id} references unknown topic ${testCase.topicId ?? 'unknown'}`);
    } else if (topic.split !== testCase.split) {
      errors.push(`case ${testCase.id} split does not match topic ${topic.id}`);
    }

    for (const entry of testCase.relevance ?? []) {
      const document = documentById.get(entry.documentId);
      if (!document) {
        continue;
      }
      if (document.split !== testCase.split) {
        errors.push(`case ${testCase.id} references ${document.id} from a different split`);
      }
      if (document.topicId !== testCase.topicId) {
        errors.push(`case ${testCase.id} references ${document.id} from a different topic`);
      }
      if (topic && document.sourceId !== topic.sourceId) {
        errors.push(`case ${testCase.id} references ${document.id} from a different source`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Invalid v3 evaluation plan disjointness:\n- ${errors.join('\n- ')}`);
  }

  return {
    topics: topics.length,
    documents: documents.length,
    cases: cases.length,
    splitAssignments: {
      dev: {
        topics: [...splitTopics.dev].sort(),
        sources: [...splitSources.dev].sort(),
        documents: [...splitDocuments.dev].sort()
      },
      test: {
        topics: [...splitTopics.test].sort(),
        sources: [...splitSources.test].sort(),
        documents: [...splitDocuments.test].sort()
      }
    }
  };
}

export function validateEvalPlanV3(plan, { requireSplits = true } = {}) {
  const base = validateEvalPlan(plan, { requireSplits });
  const dataset = plan?.dataset ?? {};
  const documents = Array.isArray(plan?.documents) ? plan.documents : [];
  const cases = Array.isArray(plan?.cases) ? plan.cases : [];
  const errors = [];

  if (dataset.id !== V3_DATASET_ID) {
    errors.push(`dataset id must be ${V3_DATASET_ID}`);
  }
  if (dataset.version !== V3_DATASET_VERSION) {
    errors.push(`dataset version must be ${V3_DATASET_VERSION}`);
  }
  if (plan?.schemaVersion !== V3_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${V3_SCHEMA_VERSION}`);
  }
  if (plan?.calibration?.split !== 'dev') {
    errors.push('calibration split must be dev');
  }
  if (plan?.calibration?.testCasesUsed !== false) {
    errors.push('calibration must not use test cases');
  }
  if (Array.isArray(plan?.calibration?.allowedSplits) && plan.calibration.allowedSplits.some((split) => split !== 'dev')) {
    errors.push('calibration allowedSplits may contain only dev');
  }

  const documentsBySplit = countBy(documents, (document) => document.split);
  const casesBySplit = countBy(cases, (testCase) => testCase.split);

  if (documents.length < 24 || documents.length > 32) {
    errors.push(`v3 plan must contain 24-32 documents, found ${documents.length}`);
  }
  if (cases.length < 140 || cases.length > 180) {
    errors.push(`v3 plan must contain 140-180 cases, found ${cases.length}`);
  }
  if (!documentsBySplit.dev || !documentsBySplit.test) {
    errors.push('v3 plan must include documents in both dev and test splits');
  }
  if (!casesBySplit.dev || !casesBySplit.test) {
    errors.push('v3 plan must include cases in both dev and test splits');
  }

  const corpus = documents.map((document) => document.text ?? '').join('\n').toLowerCase();

  for (const testCase of cases) {
    if (!V3_KINDS.has(testCase?.kind)) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has unsupported v3 kind "${testCase?.kind ?? ''}"`);
    }
    if (!Array.isArray(testCase?.tags) || testCase.tags.length === 0) {
      errors.push(`case ${testCase?.id ?? 'unknown'} has no tags`);
    }
    if (testCase?.datasetVersion !== dataset.version) {
      errors.push(`case ${testCase?.id ?? 'unknown'} datasetVersion does not match ${dataset.version}`);
    }

    if (!testCase?.expectNoAnswer) {
      continue;
    }

    if (!Array.isArray(testCase.absentMarkers) || testCase.absentMarkers.length === 0) {
      errors.push(`unanswerable case ${testCase.id} has no absentMarkers`);
      continue;
    }

    for (const marker of testCase.absentMarkers) {
      if (typeof marker !== 'string' || marker.trim().length === 0) {
        errors.push(`unanswerable case ${testCase.id} has an empty absent marker`);
      } else if (corpus.includes(marker.toLowerCase())) {
        errors.push(`unanswerable case ${testCase.id} absent marker appears in the corpus: "${marker}"`);
      }
    }
  }

  let disjointness = null;
  try {
    disjointness = validateV3Disjointness(plan);
  } catch (error) {
    errors.push(error.message);
  }

  if (errors.length > 0) {
    throw new Error(`Invalid v3 evaluation plan:\n- ${errors.join('\n- ')}`);
  }

  const byKind = countBy(cases, (testCase) => testCase.kind);
  const bySplitAndKind = {};
  for (const split of ['dev', 'test']) {
    bySplitAndKind[split] = countBy(cases.filter((testCase) => testCase.split === split), (testCase) => testCase.kind);
  }

  return {
    ...base,
    schemaVersion: plan.schemaVersion,
    documentsBySplit,
    casesBySplit,
    casesByKind: byKind,
    casesBySplitAndKind: bySplitAndKind,
    calibration: {
      split: plan.calibration.split,
      testCasesUsed: plan.calibration.testCasesUsed
    },
    disjointness
  };
}
