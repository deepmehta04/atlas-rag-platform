# Retrieval evaluation and strategy comparison

**Status: active.** Atlas now has a versioned technical-documentation corpus, a
dev/test split, multi-cutoff metrics, no-answer calibration, four controlled
strategy configurations, and a reproducible report generator. All runs target a
disposable local database. No production data, credentials, active model,
embedding-space provenance, production threshold, or deployment configuration is
changed by the evaluation tooling.

The goal is decision-quality measurement of **retrieval quality only**. It does
not evaluate answer generation, prompt an LLM, or prove production SLOs.

## 1. Fairness protocol

A comparison is meaningful only when the variable under test is the retrieval
configuration. The tooling enforces:

- **Same corpus.** A run reads one seeded corpus and one chunking configuration.
- **Same queries and labels.** All configurations use the same resolved case
  file; dev calibration and held-out reporting are separate splits.
- **Same settings.** `--top-k`, `--k-values`, `--min-recall`, `--fusion-k`,
  `--rerank`, and `--rerank-candidate-multiplier` are explicit in each report.
- **One embedding space per run.** A run fails if any retrieved row reports a
  space other than the selected one (`allSingleSpace`).
- **No cross-space score comparison.** Cosine similarity is comparable only
  within the reported embedding space. Reports always record `provider`, `space`,
  and `spaceConfig`.
- **No production threshold reuse for no-answer decisions.** The existing 0.50
  retrieval threshold remains unchanged. The no-answer decision threshold is
  calibrated on the dev split and applied only to held-out analysis.

## 2. Dataset

The active fixture is:

- Plan: `scripts/dev/fixtures/retrieval-eval-plan.v2.json`
- Resolved cases: `scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json`
- Dataset id/version: `atlas-retrieval-quality-v2` / `2.0.0`

It contains 12 technical product documents, 65 unique queries, and exact text
markers that resolve to concrete `(documentId, chunkIndex)` labels.

| Kind | Purpose | Cases |
| --- | --- | ---: |
| `answerable` | single-fact lookups with one clear answer | 45 |
| `ambiguous` | several defensible chunks/documents; graded relevance | 2 |
| `cross-chunk` | answer needs two chunks of the same document | 6 |
| `cross-document` | answer needs two different documents | 4 |
| `unanswerable` | facts absent from the corpus | 8 |

Split summary: 37 dev cases and 28 held-out test cases. Queries and case ids are
globally unique, so there is no duplicate-query leakage between splits. The v2
split is query-disjoint, not topic-disjoint; documents and underlying topics can
recur across dev and test. The v2 plan metadata uses older `topic-disjoint`
wording, but validation only enforces query-disjointness. Do not use v2 for
topic-generalisation claims; v3 enforces topic/document disjointness.

Design rules:

- Queries are written the way a user would ask, not copied verbatim from text.
- Labels are attached by exact markers, then resolved by
  `scripts/dev/lib/resolve-cases.mjs`. Missing markers fail loudly.
- `validateEvalPlan(plan, { requireSplits: true })` checks document ids, unique
  case ids, unique queries, grades, marker presence, and dev/test coverage.
- Resolved cases carry `split` and `datasetVersion`, so reports do not silently
  mix dataset versions.

The older 20-case fixture remains for historical comparison only. It is too
small and homogeneous for acceptance decisions.

### v3 dataset

The v3 benchmark has been executed against a disposable local database:

- Plan: `scripts/dev/fixtures/retrieval-eval-plan.v3.json`
- Resolved cases: `scripts/dev/fixtures/retrieval-eval-cases.resolved.v3.json`
- Manifest: `scripts/dev/fixtures/retrieval-eval-manifest.v3.json`
- Dataset id/version: `atlas-retrieval-quality-v3` / `3.0.0`
- Report: `reports/retrieval-eval/quality-validation-v3.json`

It contains 150 synthetic questions and 28 synthetic documents: 84 dev and 66
held-out. Topics, sources, and documents are disjoint across splits; dev is the
only split allowed for threshold calibration. Coverage includes answerable
factual, unanswerable, ambiguous, exact-identifier, cross-chunk, cross-document,
similar-terminology, conflicting-evidence, and insufficient-evidence cases. The
manifest records hashes, byte counts, split assignments, provenance, and safety
metadata.

The v3 run executed all four configurations but failed strict diagnostic quality
bars in every configuration. The dense dev calibration selected threshold
`0.6627` with balanced accuracy `75.8%`, FAR `26.7%`, and FRR `21.7%`. Held-out
retrieval metrics were:

| Configuration | Recall@5 | Recall@10 | nDCG@10 | MRR | FAR | FRR |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A: dense | 0.9259 | 0.9907 | 0.8413 | 0.8511 | 41.7% | 20.4% |
| B: lexical | 0.9815 | 0.9907 | 0.8806 | 0.8657 | 100.0% | 0.0% |
| C: hybrid RRF | 0.9722 | 1.0000 | 0.9173 | 0.9136 | 100.0% | 0.0% |
| D: hybrid + rerank | 0.9846 | 0.9907 | 0.9306 | 0.9265 | 100.0% | 0.0% |

The new answerability evaluator also remains uncalibrated and weak on held-out
v3: balanced accuracy ranged from `53.3%` to `56.4%`, with binary FAR `75.0%` to
`76.9%`. Conflicting-evidence cases were never classified as
`CONFLICTING_EVIDENCE`; they were mostly labelled `ANSWERABLE` or
`INSUFFICIENT_CONTEXT`. These are diagnostic results only; no production
threshold or production answerability behavior changed.

## 3. Metrics

Computed per case by `scripts/dev/lib/retrieval-metrics.mjs` and aggregated as a
macro average (each case weighted equally):

- **Recall@k** — fraction of labelled relevant items present in the top *k*.
- **Precision@k** — fraction of the top *k* that are relevant; divides by fixed
  *k*, not by the number of returned rows.
- **MRR** — reciprocal rank of the first relevant item.
- **nDCG@k** — graded, rank-discounted gain normalised by the ideal ordering.
- **Hit rate@k** — share of queries with at least one relevant item in the top *k*.

The runner retrieves at the largest requested cutoff and reports metrics at
`--k-values` (default `5,10,20`). Results are available overall and per `kind`,
so a win on easy factual lookups cannot hide a regression on cross-chunk,
cross-document, or ambiguous queries.

Undefined metrics remain `null`; they are not converted to zero. MRR uses zero
only when no relevant item appears in the returned window.

## 4. No-answer behaviour

No-answer quality is measured as a binary abstention problem:

- A score **below** the calibrated threshold is an abstention.
- A score **at or above** the threshold is an answer.

The benchmark calibrates the threshold on the dense dev split by maximizing
balanced accuracy, then reports held-out:

- **FAR / false-acceptance rate** — unanswerable queries incorrectly answered.
- **FRR / false-rejection rate** — answerable queries incorrectly abstained.
- Accuracy, balanced accuracy, true abstain/accept counts, and top-1 separation
  margin.

The older `maxNoAnswer`, `minAnswerable`, `margin`, and `separated` fields remain
for continuity. Lexical rank scores and dense cosine scores are not on the same
scale, so no-answer results must be compared per configuration, not pooled.

## 5. Configurations

`scripts/dev/retrieval-benchmark.mjs` runs four held-out configurations:

| Configuration | Strategy | Rerank |
| --- | --- | --- |
| A | dense | off |
| B | lexical | off |
| C | hybrid RRF | off |
| D | hybrid RRF | term-overlap |

Dense and hybrid retrieval keep the existing 0.50 production threshold. The
term-overlap reranker is deterministic and lexical, not a learned semantic
reranker. A win for configuration D does not by itself justify changing the
production default.

## 6. Latency and resources

The harness records end-to-end retrieval latency per case plus stage timings
emitted by `server/retrieval/retrievalService.js` through the opt-in `onStage`
hook:

- `dense` — query embedding plus vector search.
- `lexical` — text search.
- `fusion` — reciprocal-rank fusion.
- `rerank` — deterministic reranking.

Reports include mean, p50, p95, and max latency. Resource sections record Node
process-level heap/RSS deltas and CPU microseconds. These are in-process local
measurements, not OS-level peak RSS or a production SLO.

## 7. Held-out tenant-isolation tests

`tests/integration/retrieval-tenant-isolation.test.js` uses the disposable
integration database harness and verifies adversarial cases across dense,
lexical, and hybrid strategies:

- Identical queries for different users never return the other tenant's chunk.
- `conversationId` filters do not widen visibility to sibling documents.
- `documentIds` filters do not widen visibility to other users or documents.
- Unanswerable queries return only tenant-scoped neighbours.

These tests never use `DATABASE_URL` and skip unless
`ATLAS_BACKFILL_INTEGRATION_DATABASE_URL` points to a local disposable database.

## 8. Token and cost budgeting

Voyage usage is estimated offline before spending anything:

```
node scripts/dev/embedding-retrieval-eval.mjs --plan \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json
```

`--plan` uses a conservative ~4-characters-per-token heuristic and performs no
database or network access. It is an estimate, not a measurement. Live Voyage
calls remain a separate, explicitly approved activity and are not part of the
local quality benchmark.

## 9. Deterministic tests and fixtures

Pure modules are unit-tested with no I/O or network:

- `tests/retrieval/retrieval-metrics.test.js` — relevance maps, multi-K metrics,
  no-answer rates, and calibration.
- `tests/retrieval/retrieval-evaluation.test.js` — case scoring, summaries, stage
  latency, and abstention thresholds.
- `tests/retrieval/eval-dataset.test.js` — v2 plan, resolved fixture integrity,
  report hashes, split preservation, and diagnostic FAIL status.
- `tests/retrieval/eval-dataset-v3.test.js` — v3 hashes, disjoint splits,
  category coverage, absent-marker validation, and calibration metadata.
- `tests/retrieval/answerability.test.js` — native score-kind preservation,
  evidence sufficiency, conflicts, cross-chunk evidence, and shadow modes.
- `tests/generation/answerability-strategy-regression.test.js` — score semantics,
  empty results, the existing 0.50 boundary, and shadow telemetry.
- `tests/chat/answerability-shadow-parity.test.js` — chat and streaming parity.
- `tests/integration/retrieval-reranker-tenant-isolation.test.js` — reranked
  dense/hybrid tenant isolation with adversarial decoys.
- `tests/retrieval/retrieval-report.test.js` — markdown report rendering.
- `tests/retrieval/resolve-cases.test.js` — marker resolution and legacy fixtures.
- `tests/retrieval/rank-fusion.test.js`, `rerankers.test.js`,
  `retrieval-config.test.js`, `retrieval-service.test.js`, and
  `safe-target.test.js` — fusion, reranking, config parsing, instrumentation, and
  disposable-target safety.

## 10. How to run

All commands below require a disposable local database. Never point
`$EVAL_DB_URL` at staging or production.

```
EVAL_DB_URL='postgresql://<local-user>@localhost:5432/atlas_retrieval_eval_disposable_20261201_v2'

# 1. Create an empty local database and apply the schema.
createdb -h localhost -p 5432 -U <local-user> atlas_retrieval_eval_disposable_20261201_v2 2>/dev/null || true
psql "$EVAL_DB_URL" -f database/schema.sql

# 2. Seed the versioned corpus and regenerate resolved labels.
node scripts/dev/seed-eval-corpus.mjs \
  --database-url "$EVAL_DB_URL" \
  --plan scripts/dev/fixtures/retrieval-eval-plan.v2.json \
  --out scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json \
  --user-id eval-user

# 3. Run the full four-configuration benchmark. Dev calibrates no-answer;
#    test produces the reported metrics.
npm run eval:retrieval:benchmark -- \
  --database-url "$EVAL_DB_URL" \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json \
  --plan-file scripts/dev/fixtures/retrieval-eval-plan.v2.json \
  --user-id eval-user \
  --provider local \
  --space bge-small-en-v1.5-mean-l2-int8-v1 \
  --dimensions 384 \
  --fusion-k 60 \
  --k-values 5,10,20 \
  --out-json reports/retrieval-eval/quality-validation-v2.json \
  --out-md reports/retrieval-eval/quality-validation-v2.md

# 4. Optional single-strategy comparison.
node scripts/dev/retrieval-eval.mjs \
  --database-url "$EVAL_DB_URL" \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.v2.json \
  --split test \
  --strategies dense,lexical,hybrid \
  --top-k 5 --k-values 5,10,20 --min-recall 1 \
  --provider local \
  --space bge-small-en-v1.5-mean-l2-int8-v1 \
  --dimensions 384 \
  --fusion-k 60 \
  --user-id eval-user
```

`retrieval-eval.mjs --plan` remains available for offline budgeting. It performs
no database or network access.

## 11. Saved evidence

Current local reports:

- `reports/retrieval-eval/quality-validation-v2.json`
- `reports/retrieval-eval/quality-validation-v2.md`
- `reports/retrieval-eval/quality-validation-v3.json`
- `reports/retrieval-eval/quality-validation-v3.md`

The JSON report is intentionally large because it keeps per-case evidence for
diagnosing rank failures. Local execution metadata is retained only where it
supports reproducibility: disposable target name, provider/space, tool settings,
dataset hashes, resource deltas, and failure details. No credentials or
production targets are included.

The saved v2 run targeted a disposable local database with the local
`bge-small-en-v1.5-mean-l2-int8-v1` space. It calibrated a dense dev threshold of
`0.6388` (balanced accuracy `75.4%`) and reported four held-out configurations as
diagnostic failures:

| Configuration | Recall@10 | nDCG@10 | MRR | FAR | FRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| A: dense | 1.0000 | 0.8722 | 0.8438 | 0.0% | 41.7% |
| B: lexical | 0.9583 | 0.8844 | 0.8713 | 100.0% | 0.0% |
| C: hybrid RRF | 1.0000 | 0.9257 | 0.9028 | 75.0% | 0.0% |
| D: hybrid + rerank | 1.0000 | 0.9312 | 0.9097 | 50.0% | 0.0% |

These are decision inputs, not acceptance; the no-answer threshold was calibrated
only from the dense dev split, and lexical rank scores are not comparable to
cosine scores. `test-deploy-rollback` also fails strict full-recall in every
configuration because overlapping chunk labels require both duplicate chunks to
be retrieved.

Historical reports:

- `reports/retrieval-eval/local-strategy-comparison.json`
- `reports/retrieval-eval/local-rerank-comparison.json`
- `reports/retrieval-eval/comparison.md`

Historical reports target the older 20-case fixture and must not be used as
acceptance evidence for `atlas-retrieval-quality-v2`.

## 12. Open items

- Decide acceptance bars per kind and cutoff; the default `--min-recall 1` is a
  diagnostic bar, not a product SLO.
- Improve or recalibrate the answerability heuristic before considering enforce
  mode; v3 conflicting-evidence, insufficient-evidence, and unanswerable cases
  remain weak, and binary false acceptance is high.
- Decide whether overlapping chunk labels should be deduplicated or treated as
  separate required evidence; `test-deploy-rollback` currently exposes this policy gap.
- Treat the term-overlap reranker as a baseline only; a learned reranker would be
  a separate architectural decision.
- Keep Voyage shadow retrieval separate until its storage/path mismatch is
  resolved and explicitly approved.
- Do not change the production RAG gate from `0.50` based on cosine scores from a
  different embedding space.
