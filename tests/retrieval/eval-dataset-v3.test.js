import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  V3_DATASET_ID,
  V3_DATASET_VERSION,
  V3_SCHEMA_VERSION,
  buildChunkIndex,
  resolveCases,
  validateEvalPlanV3,
  validateV3Disjointness
} from '../../scripts/dev/lib/resolve-cases.mjs';

const PLAN_PATH = new URL('../../scripts/dev/fixtures/retrieval-eval-plan.v3.json', import.meta.url);
const CASES_PATH = new URL('../../scripts/dev/fixtures/retrieval-eval-cases.resolved.v3.json', import.meta.url);
const MANIFEST_PATH = new URL('../../scripts/dev/fixtures/retrieval-eval-manifest.v3.json', import.meta.url);

const EXPECTED_KINDS = [
  'answerable',
  'exact-identifier',
  'cross-chunk',
  'cross-document',
  'ambiguous',
  'similar-terminology',
  'conflicting-evidence',
  'insufficient-evidence',
  'unanswerable'
];

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function setsForSplit(plan, split) {
  const topics = plan.topics.filter((topic) => topic.split === split);
  const documents = plan.documents.filter((document) => document.split === split);
  return {
    topics: new Set(topics.map((topic) => topic.id)),
    sources: new Set(topics.map((topic) => topic.sourceId)),
    documents: new Set(documents.map((document) => document.id))
  };
}

test('v3 plan declares the required dataset metadata and split distribution', async () => {
  const plan = await loadJson(PLAN_PATH);
  const validation = validateEvalPlanV3(plan);

  assert.equal(plan.schemaVersion, V3_SCHEMA_VERSION);
  assert.equal(plan.dataset.id, V3_DATASET_ID);
  assert.equal(plan.dataset.version, V3_DATASET_VERSION);
  assert.equal(plan.dataset.provenance.synthetic, true);
  assert.equal(validation.documents, 28);
  assert.equal(validation.cases, 150);
  assert.deepEqual(validation.documentsBySplit, { dev: 16, test: 12 });
  assert.deepEqual(validation.casesBySplit, { dev: 84, test: 66 });
  assert.ok(plan.cases.every((testCase) => testCase.datasetVersion === plan.dataset.version));
  assert.ok(plan.cases.every((testCase) => Array.isArray(testCase.tags) && testCase.tags.length > 0));

  for (const kind of EXPECTED_KINDS) {
    assert.ok((validation.casesByKind[kind] ?? 0) > 0, `missing v3 kind ${kind}`);
  }

  assert.equal(validation.calibration.split, 'dev');
  assert.equal(validation.calibration.testCasesUsed, false);
  assert.equal(plan.calibration.split, 'dev');
  assert.equal(plan.calibration.testCasesUsed, false);
  assert.deepEqual(plan.calibration.allowedSplits, ['dev']);
});

test('v3 topics, documents, and sources are disjoint across dev and test', async () => {
  const plan = await loadJson(PLAN_PATH);
  const disjointness = validateV3Disjointness(plan);
  const dev = setsForSplit(plan, 'dev');
  const test = setsForSplit(plan, 'test');

  for (const label of ['topics', 'sources', 'documents']) {
    const overlap = [...dev[label]].filter((value) => test[label].has(value));
    assert.deepEqual(overlap, [], `${label} leaked across dev and test`);
  }

  assert.equal(disjointness.splitAssignments.dev.topics.length, 8);
  assert.equal(disjointness.splitAssignments.test.topics.length, 6);
  assert.equal(disjointness.splitAssignments.dev.documents.length, 16);
  assert.equal(disjointness.splitAssignments.test.documents.length, 12);
  assert.equal(disjointness.splitAssignments.dev.sources.length, 8);
  assert.equal(disjointness.splitAssignments.test.sources.length, 6);

  const topicsById = new Map(plan.topics.map((topic) => [topic.id, topic]));
  for (const document of plan.documents) {
    const topic = topicsById.get(document.topicId);
    assert.ok(topic, `${document.id} references a missing topic`);
    assert.equal(document.split, topic.split, `${document.id} split differs from its topic`);
    assert.equal(document.sourceId, topic.sourceId, `${document.id} source differs from its topic`);
    assert.equal(topic.documentIds.filter((id) => id === document.id).length, 1);
  }

  for (const testCase of plan.cases) {
    const topic = topicsById.get(testCase.topicId);
    assert.ok(topic, `${testCase.id} references a missing topic`);
    assert.equal(testCase.split, topic.split, `${testCase.id} split differs from its topic`);

    for (const entry of testCase.relevance ?? []) {
      const document = plan.documents.find((item) => item.id === entry.documentId);
      assert.ok(document, `${testCase.id} references a missing document`);
      assert.equal(document.split, testCase.split, `${testCase.id} uses a document from another split`);
      assert.equal(document.topicId, testCase.topicId, `${testCase.id} uses a document from another topic`);
      assert.equal(document.sourceId, topic.sourceId, `${testCase.id} uses a document from another source`);
    }
  }
});

test('v3 resolved cases match the plan and preserve split and datasetVersion', async () => {
  const plan = await loadJson(PLAN_PATH);
  const stored = await loadJson(CASES_PATH);
  const resolved = resolveCases(plan);
  const chunkIndex = buildChunkIndex(plan.documents, plan.chunking);

  assert.deepEqual(stored, resolved);
  assert.equal(stored.length, plan.cases.length);
  assert.deepEqual(stored.map((testCase) => testCase.id), plan.cases.map((testCase) => testCase.id));
  assert.deepEqual(stored.reduce((counts, testCase) => {
    counts[testCase.split] = (counts[testCase.split] ?? 0) + 1;
    return counts;
  }, {}), { dev: 84, test: 66 });

  for (const testCase of stored) {
    assert.ok(['dev', 'test'].includes(testCase.split));
    assert.equal(testCase.datasetVersion, plan.dataset.version);

    if (testCase.expectNoAnswer) {
      assert.equal(testCase.relevance, undefined, `${testCase.id} unexpectedly has relevance`);
      continue;
    }

    assert.ok(testCase.relevance.length > 0, `${testCase.id} has no resolved relevance`);
    for (const entry of testCase.relevance) {
      const chunks = chunkIndex.get(entry.documentId) ?? [];
      assert.ok(
        chunks.some((chunk) => chunk.chunkIndex === entry.chunkIndex),
        `${testCase.id} has an invalid chunk label`
      );
      assert.ok(Number.isInteger(entry.grade) && entry.grade >= 1 && entry.grade <= 3);
    }
  }
});

test('v3 cross-chunk, cross-document, and conflicting cases demand multiple real chunks or documents', async () => {
  const plan = await loadJson(PLAN_PATH);
  const resolved = await loadJson(CASES_PATH);
  const byId = new Map(resolved.map((testCase) => [testCase.id, testCase]));

  for (const testCase of plan.cases) {
    if (testCase.expectNoAnswer) {
      continue;
    }

    const result = byId.get(testCase.id);
    const chunks = new Set(result.relevance.map((entry) => `${entry.documentId}::${entry.chunkIndex}`));
    const documents = new Set(result.relevance.map((entry) => entry.documentId));

    if (testCase.kind === 'cross-chunk') {
      assert.ok(chunks.size >= 2, `${testCase.id} resolved to fewer than two chunks`);
    }
    if (testCase.kind === 'cross-document') {
      assert.ok(documents.size >= 2, `${testCase.id} resolved to fewer than two documents`);
    }
    if (testCase.kind === 'conflicting-evidence') {
      assert.ok(chunks.size >= 2, `${testCase.id} resolved to fewer than two evidence chunks`);
    }
  }
});

test('v3 unanswerable cases carry absent markers that never occur in the corpus', async () => {
  const plan = await loadJson(PLAN_PATH);
  const resolved = await loadJson(CASES_PATH);
  const byId = new Map(resolved.map((testCase) => [testCase.id, testCase]));
  const corpus = plan.documents.map((document) => document.text).join('\n').toLowerCase();

  const unanswerable = plan.cases.filter((testCase) => testCase.expectNoAnswer);
  assert.ok(unanswerable.length > 0);
  assert.equal(unanswerable.length, 27);

  for (const testCase of unanswerable) {
    const result = byId.get(testCase.id);
    assert.equal(result.expectNoAnswer, true);
    assert.ok(Array.isArray(testCase.absentMarkers) && testCase.absentMarkers.length > 0);

    for (const marker of testCase.absentMarkers) {
      assert.equal(
        corpus.includes(marker.toLowerCase()),
        false,
        `${testCase.id} absent marker appears in the corpus: ${marker}`
      );
    }
  }
});

test('v3 manifest hashes match file bytes and counts match the plan', async () => {
  const planBytes = await readFile(PLAN_PATH, 'utf8');
  const casesBytes = await readFile(CASES_PATH, 'utf8');
  const plan = JSON.parse(planBytes);
  const resolved = JSON.parse(casesBytes);
  const manifest = await loadJson(MANIFEST_PATH);
  const validation = validateEvalPlanV3(plan);

  assert.equal(manifest.dataset.id, plan.dataset.id);
  assert.equal(manifest.dataset.version, plan.dataset.version);
  assert.equal(manifest.dataset.schemaVersion, plan.schemaVersion);
  assert.equal(manifest.provenance.synthetic, true);
  assert.equal(manifest.files.plan.path, 'scripts/dev/fixtures/retrieval-eval-plan.v3.json');
  assert.equal(manifest.files.cases.path, 'scripts/dev/fixtures/retrieval-eval-cases.resolved.v3.json');
  assert.equal(manifest.files.plan.sha256, sha256(planBytes));
  assert.equal(manifest.files.cases.sha256, sha256(casesBytes));
  assert.equal(manifest.files.plan.bytes, Buffer.byteLength(planBytes, 'utf8'));
  assert.equal(manifest.files.cases.bytes, Buffer.byteLength(casesBytes, 'utf8'));
  assert.deepEqual(manifest.chunking, plan.chunking);

  assert.deepEqual(manifest.counts.documents, { total: 28, dev: 16, test: 12 });
  assert.deepEqual(manifest.counts.cases, {
    total: 150,
    dev: 84,
    test: 66,
    answerable: 123,
    unanswerable: 27
  });
  assert.deepEqual(manifest.counts.byKind, validation.casesByKind);
  assert.deepEqual(manifest.counts.bySplitAndKind, validation.casesBySplitAndKind);
  assert.equal(resolved.length, manifest.counts.cases.total);

  const dev = setsForSplit(plan, 'dev');
  const testSplit = setsForSplit(plan, 'test');
  assert.deepEqual(manifest.splitAssignments.dev.topics, [...dev.topics].sort());
  assert.deepEqual(manifest.splitAssignments.dev.sources, [...dev.sources].sort());
  assert.deepEqual(manifest.splitAssignments.dev.documents, [...dev.documents].sort());
  assert.deepEqual(manifest.splitAssignments.test.topics, [...testSplit.topics].sort());
  assert.deepEqual(manifest.splitAssignments.test.sources, [...testSplit.sources].sort());
  assert.deepEqual(manifest.splitAssignments.test.documents, [...testSplit.documents].sort());

  assert.equal(manifest.calibration.split, 'dev');
  assert.equal(manifest.calibration.testCasesUsed, false);
  assert.deepEqual(manifest.calibration.allowedSplits, ['dev']);
  assert.equal(manifest.safety.syntheticOnly, true);
  assert.equal(manifest.safety.containsProductionData, false);
  assert.equal(manifest.safety.containsSecrets, false);
  assert.equal(manifest.safety.networkAccess, false);
  assert.equal(manifest.safety.benchmarkExecuted, true);
});

test('v3 validator rejects leakage, bad calibration metadata, and fabricated absence markers', async () => {
  const plan = await loadJson(PLAN_PATH);

  const leakedDocument = structuredClone(plan);
  leakedDocument.documents.find((document) => document.split === 'test').split = 'dev';
  assert.throws(() => validateEvalPlanV3(leakedDocument), /split does not match topic|leakage/);

  const leakedSource = structuredClone(plan);
  const devSource = plan.topics.find((topic) => topic.split === 'dev').sourceId;
  const testTopic = leakedSource.topics.find((topic) => topic.split === 'test');
  testTopic.sourceId = devSource;
  for (const document of leakedSource.documents.filter((item) => item.topicId === testTopic.id)) {
    document.sourceId = devSource;
  }
  assert.throws(() => validateV3Disjointness(leakedSource), /source leakage/);

  const badCalibration = structuredClone(plan);
  badCalibration.calibration.testCasesUsed = true;
  assert.throws(() => validateEvalPlanV3(badCalibration), /must not use test cases/);

  const badAbsence = structuredClone(plan);
  badAbsence.cases.find((testCase) => testCase.expectNoAnswer).absentMarkers = ['API key'];
  assert.throws(() => validateEvalPlanV3(badAbsence), /absent marker appears in the corpus/);

  const badKind = structuredClone(plan);
  badKind.cases[0].kind = 'generated-at-runtime';
  assert.throws(() => validateEvalPlanV3(badKind), /unsupported v3 kind/);
});
