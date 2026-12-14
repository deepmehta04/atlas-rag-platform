import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { buildChunkIndex, validateEvalPlan } from '../../scripts/dev/lib/resolve-cases.mjs';

const PLAN_PATH = new URL('../../scripts/dev/fixtures/retrieval-eval-plan.v2.json', import.meta.url);
const CASES_PATH = new URL('../../scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json', import.meta.url);
const REPORT_PATH = new URL('../../reports/retrieval-eval/quality-validation-v2.json', import.meta.url);

async function loadJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

test('v2 evaluation plan validates with held-out dev/test splits', async () => {
  const plan = await loadJson(PLAN_PATH);
  const validation = validateEvalPlan(plan, { requireSplits: true });

  assert.equal(validation.documents, plan.documents.length);
  assert.equal(validation.cases, plan.cases.length);
  assert.equal(validation.splits.dev + validation.splits.test, plan.cases.length);
  assert.ok(validation.splits.dev > 0);
  assert.ok(validation.splits.test > 0);
  assert.ok(plan.cases.every((testCase) => testCase.datasetVersion === plan.dataset.version));
});

test('v2 resolved cases match the plan and resolve every marker to a real chunk', async () => {
  const plan = await loadJson(PLAN_PATH);
  const resolved = await loadJson(CASES_PATH);
  const chunkIndex = buildChunkIndex(plan.documents, plan.chunking);

  assert.equal(resolved.length, plan.cases.length);
  assert.deepEqual(resolved.map((testCase) => testCase.id), plan.cases.map((testCase) => testCase.id));
  assert.ok(resolved.every((testCase) => ['dev', 'test'].includes(testCase.split)));

  for (const testCase of resolved) {
    if (testCase.expectNoAnswer) {
      continue;
    }

    assert.ok(testCase.relevance.length > 0, `${testCase.id} has no resolved relevance`);
    for (const entry of testCase.relevance) {
      const chunks = chunkIndex.get(entry.documentId) ?? [];
      assert.ok(chunks.some((chunk) => chunk.chunkIndex === entry.chunkIndex), `${testCase.id} has invalid chunk label`);
    }
  }
});

test('v2 plan rejects duplicate queries and invalid splits', async () => {
  const plan = await loadJson(PLAN_PATH);
  const duplicate = structuredClone(plan);
  duplicate.cases[1].query = duplicate.cases[0].query;

  assert.throws(() => validateEvalPlan(duplicate, { requireSplits: true }), /duplicates a query/);

  const unsplit = structuredClone(plan);
  delete unsplit.cases[0].split;
  assert.throws(() => validateEvalPlan(unsplit, { requireSplits: true }), /invalid split/);
});

test('v2 benchmark report hashes match fixtures and preserves diagnostic failures', async () => {
  const planBytes = await readFile(PLAN_PATH, 'utf8');
  const casesBytes = await readFile(CASES_PATH, 'utf8');
  const report = await loadJson(REPORT_PATH);
  const sha256 = (value) => createHash('sha256').update(value).digest('hex');

  assert.equal(report.dataset.planSha256, sha256(planBytes));
  assert.equal(report.dataset.casesSha256, sha256(casesBytes));
  assert.equal(report.dataset.totalCases, 65);
  assert.equal(report.dataset.devCases, 37);
  assert.equal(report.dataset.testCases, 28);
  assert.equal(report.calibration.split, 'dev');
  assert.equal(report.passed, false);
  assert.equal(report.configurations.length, 4);
  assert.ok(report.configurations.every((configuration) => configuration.report.passed === false));
});
