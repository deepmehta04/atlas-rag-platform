# Retrieval evaluation and strategy comparison

**Status: active.** The 20-case fixture has been seeded into a disposable local
database and measured for dense, lexical, and hybrid retrieval. The tooling also
supports fair BGE 384 vs Voyage 1024 provider comparison with offline budgeting.
No Voyage or other paid API calls are required for the local strategy runs, and
production databases are never targeted.

The goal is a decision-quality comparison of **retrieval quality only** on a
small synthetic fixture. It does not evaluate the answer-generation model, never
prompts an LLM, and is not validated real-world performance. The generated
reports include intentionally failing ambiguous/no-answer cases and are not
pass/fail gates.

## 1. Fairness protocol

The comparison is only meaningful if the two spaces differ **solely** in the
embedding provider. Enforced by the tooling:

- **Same corpus.** Both runs read the same documents and chunking.
  `embedding-retrieval-eval` queries the baseline `chunks` table (BGE space) or
  the `embedding_shadow_chunks` table filtered to one space (`--space`), but the
  underlying documents and chunk boundaries are identical.
- **Same queries and labels.** One `--cases` file is used for both runs, so the
  query strings and relevance labels are byte-for-byte identical.
- **Same settings.** `--top-k`, `--min-recall`, and `--no-answer-threshold` are
  passed identically. Time is the only variable.
- **No threshold leakage.** Cosine similarity is **not** comparable across
  embedding spaces, so no-answer queries are never judged by an absolute cosine
  cutoff. They are judged by whether the no-answer similarity distribution is
  **separable** from the answerable one *within the same space* (see §4).
- **One space per run.** A run fails if any retrieved row reports a space other
  than the selected one (`allSingleSpace`), so a half-migrated table can never
  produce a passing score.

## 2. Dataset

The current staging fixture (`staging-retrieval-cases.resolved.json`) is too small
(6 answerable + 1 unanswerable) and homogeneous for a decision. The proposed
replacement is `scripts/dev/fixtures/retrieval-eval-plan.json`:

| Kind | Purpose | Proposed cases |
| --- | --- | --- |
| `answerable` | single-fact lookups with one clear answer | 10 |
| `ambiguous` | several defensible chunks/documents; graded relevance | 2 |
| `cross-chunk` | answer needs two chunks of the same document | 2 |
| `cross-document` | answer needs two different documents | 2 |
| `unanswerable` | facts absent from the corpus (no-answer behaviour) | 4 |

Design rules:

- Queries are written the way a user would ask, not copied from the source text.
- Labels are attached by **exact text markers**, then resolved to concrete
  `(documentId, chunkIndex)` pairs by `scripts/dev/lib/resolve-cases.mjs`. A
  marker that no longer matches fails loudly, so labels cannot silently drift.
- Relevance is **graded** (3 = directly answers, 1 = related). This lets nDCG
  distinguish "found the right chunk" from "found a vaguely related one".

The fixture is active (`"status": "active"`). `seed-eval-corpus.mjs` inserts only
new documents and resolves markers against the database; `retrieval-eval.mjs`
can budget entirely offline with `--plan`.

## 3. Metrics

Computed per case by `scripts/dev/lib/retrieval-metrics.mjs` and aggregated as a
macro average (each case weighted equally):

- **Recall@k** — fraction of labelled relevant items present in the top *k*.
- **Precision@k** — fraction of the top *k* that are relevant.
- **MRR** — reciprocal rank of the first relevant item.
- **nDCG@k** — graded, rank-discounted gain normalised by the ideal ordering.
- **Hit rate@k** — share of queries with at least one relevant item in the top *k*.

Reported overall and **per kind**, so a win on easy factual lookups cannot hide a
regression on cross-chunk or ambiguous queries against the `payload.tail` shape.

## 4. No-answer behaviour

Because absolute cosine values are space-specific, no-answer quality is measured
as **separability**:

- `maxNoAnswer` — highest top-1 similarity among unanswerable queries.
- `minAnswerable` — lowest top-1 similarity among answerable queries.
- `margin = minAnswerable − maxNoAnswer`; `separated = margin > 0`.
- **False-positive rate** at an optional threshold (`--no-answer-threshold`): the
  share of unanswerable queries whose top-1 *would* be accepted.

A space that "answers" no-answer queries is worse even if its Recall@k is higher,
so separability and FPR are reported next to recall rather than folded into it.

## 5. Retrieval quality ≠ generation quality

This plan scores **only** whether the right chunks are retrieved. Answer
faithfulness, hallucination, and citation quality belong to a separate evaluation
that calls the generation model; mixing them makes a retrieval regression
impossible to see. Keep the two tracks independent. A retrieval comparison here
is a valid input to the provider decision on its own.

## 6. Token and cost budgeting (before any live call)

Voyage usage is estimated **offline** before spending anything:

1. Seed/resolve the corpus (offline resolve of the plan is also available):
   `node scripts/dev/seed-eval-corpus.mjs --dry-run --database-url "$EVAL_DB_URL"`
2. Print the request/token plan without touching the network or DB:
   `node scripts/dev/embedding-retrieval-eval.mjs --plan --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json`

`--plan` uses a conservative ~4-characters-per-token heuristic
(`scripts/dev/lib/token-estimate.mjs`) and reports query tokens, request count,
and whether a corpus re-embed is included. It is **an estimate, not a
measurement**; real usage comes from `VoyageProvider.getUsageSnapshot()` after a
run.

To avoid re-embedding queries on repeat runs, pass a cache:
`--query-cache <file.json>` maps `caseId → query vector`. Cached queries are
reported (`cachedQueryVectors`) and cost nothing.

Prefer offline / cached evaluation:
- Use the baseline (`huggingface`/local) provider for repeat runs — zero API cost.
- For Voyage, resolve and budget with `--plan` first, then run once with a query
  cache and a small `--delay-ms` to respect rate limits.

## 7. Deterministic tests and fixtures

Pure modules are unit-tested with no I/O or network:

- `tests/retrieval/retrieval-metrics.test.js` — relevance maps, Recall/MRR/nDCG,
  and no-answer separability/FPR.
- `tests/retrieval/token-estimate.test.js` — heuristic token accounting.
- `tests/retrieval/resolve-cases.test.js` — marker resolution, legacy fixtures,
  and a validation pass over the whole active plan fixture.
- `tests/retrieval/rank-fusion.test.js`, `rerankers.test.js`,
  `retrieval-config.test.js`, `retrieval-service.test.js`,
  `retrieval-evaluation.test.js`, and `safe-target.test.js` — hybrid fusion,
  reranking, config parsing, strategy orchestration, evaluation summaries, and
  disposable-target safety.

These run under `node --test`. Synthetic data is also used by the disposable
local evaluation fixture described below; the saved reports are synthetic and are
not production benchmarks. Live evaluation requires a real corpus.

## 8. How to run a comparison

All commands target a disposable local DB and never touch production.

```
# 0. Create and bootstrap a disposable local DB from database/schema.sql. The
#    plan marks four documents "action": "reuse"; they must already exist and be
#    embedded (for example from scripts/dev/seed-staging-corpus.mjs against the
#    same disposable DB) before step 1. seed-eval-corpus.mjs refuses to proceed
#    if a reuse document is missing.

# 1. Seed the evaluation corpus (adds only new "action": "seed" docs; reuses the
#    existing embedded docs untouched when present; resolves labels against the DB)
node scripts/dev/seed-eval-corpus.mjs --dry-run --database-url "$EVAL_DB_URL"
node scripts/dev/seed-eval-corpus.mjs --database-url "$EVAL_DB_URL"

# 2. Compare dense, lexical, and hybrid without any paid API calls. The explicit
#    user/space/document/fusion flags match the saved report metadata; omitting
#    them changes the ranked pool.
DOC_IDS='a1a1a1a1-1111-4111-8111-111111111111,b2b2b2b2-2222-4222-8222-222222222222,c3c3c3c3-3333-4333-8333-333333333333,d4d4d4d4-4444-4444-8444-444444444444,e5e5e5e5-5555-4555-8555-555555555555,f6f6f6f6-6666-4666-8666-666666666666'
node scripts/dev/retrieval-eval.mjs --database-url "$EVAL_DB_URL" \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json \
  --strategies dense,lexical,hybrid --top-k 5 --min-recall 1 --provider local \
  --space bge-small-en-v1.5-mean-l2-int8-v1 --dimensions 384 --fusion-k 60 \
  --rerank off --documents "$DOC_IDS" --user-id eval-user \
  --out reports/retrieval-eval/local-strategy-comparison.json

# 2a. Optional reranking comparison over the same fixed pool
node scripts/dev/retrieval-eval.mjs --database-url "$EVAL_DB_URL" \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json \
  --strategies dense,hybrid --top-k 5 --min-recall 1 --provider local \
  --space bge-small-en-v1.5-mean-l2-int8-v1 --dimensions 384 --fusion-k 60 \
  --rerank term-overlap --documents "$DOC_IDS" --user-id eval-user \
  --out reports/retrieval-eval/local-rerank-comparison.json

# 2b. Offline budget for the Voyage pass (no DB, no network)
node scripts/dev/embedding-retrieval-eval.mjs --plan \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json

# 3. Baseline space (BGE), no paid calls
node scripts/dev/embedding-retrieval-eval.mjs --database-url "$EVAL_DB_URL" \
  --provider local --source baseline --top-k 5 \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json \
  --out reports/retrieval-eval/bge-baseline.json

# 4. Voyage (billable, approved): migrate new docs, build a batched query cache,
#    then evaluate with zero extra calls.
node --env-file=.env scripts/dev/embedding-migration.mjs --apply --confirm-disposable \
  --provider voyage --database-url "$EVAL_DB_URL"
node --env-file=.env scripts/dev/voyage-query-cache.mjs \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json --out /tmp/voyage-query-cache.json
node --env-file=.env scripts/dev/embedding-retrieval-eval.mjs --database-url "$EVAL_DB_URL" \
  --provider voyage --source shadow --space voyage-4-lite-query-document-l2-1024-v1 \
  --top-k 5 --query-cache /tmp/voyage-query-cache.json \
  --cases scripts/dev/fixtures/retrieval-eval-cases.resolved.json \
  --out reports/retrieval-eval/voyage.json
```

The migration tool only processes documents without a `completed` progress row
for the target space, so reusing existing shadow embeddings is automatic. The
baseline and Voyage runs must use identical `--cases`, `--top-k`, and
`--min-recall` values. These report commands use explicit CLI flags; do not rely
on `RETRIEVAL_*` environment defaults when reproducing them.

## 9. Current evidence: local strategy comparison

Measured on a disposable local database from the 20 resolved cases and the same
6-document pool. Full detail is in
`reports/retrieval-eval/local-strategy-comparison.json`.

| Metric | Dense | Lexical | Hybrid (RRF) |
| --- | ---: | ---: | ---: |
| Recall@5 | 0.9281 | 0.9125 | 0.9281 |
| Precision@5 | 0.2875 | 0.2625 | 0.2750 |
| MRR | 0.9375 | 0.8750 | 0.9187 |
| nDCG@5 | 0.9035 | 0.8692 | 0.9018 |
| Hit@5 | 1.0 | 0.9375 | 1.0 |
| Mean latency | 17.68 ms | 2.75 ms | 7.24 ms |
| p95 latency | 8.53 ms | 3.45 ms | 8.12 ms |
| No-answer separated | no (−0.1096) | no (0) | no (−0.0542) |

These reports were regenerated after correcting Precision@k to divide by fixed
*k* and preventing duplicate relevance labels from inflating nDCG. The dense
Precision@5 value changed from the previously published 0.3521 to 0.2875; the
reranked dense value changed from 0.3396 to 0.2750. Latency was remeasured, so it
is not directly comparable to the earlier table.

Latency is measured per case with `performance.now()` around
`retrievalService.retrieve` in `scripts/dev/retrieval-eval.mjs` (including query
embedding for dense/hybrid); mean and p95 aggregate those case timings. Seeding,
label resolution, report writing, and generation are excluded. These are local
in-process timings, not a network SLO or production benchmark.

Dense remains the strongest default on this fixture. Lexical uses OR semantics
after punctuation sanitisation; adding that changed lexical Recall@5 from 0.525
to 0.9125. Hybrid preserves dense recall and fixes the cross-document failures,
but lowers precision/MRR because lexical noise enters the RRF candidate pool.
`--rerank term-overlap` improves hybrid MRR to 0.9583 and nDCG@5 to 0.9091 in
`reports/retrieval-eval/local-rerank-comparison.json`, but reduces Recall@5 to
0.8938 and is therefore not the default. This is a deterministic lexical
reranker, not a learned semantic reranker, so it does not establish general
quality gains.

## 10. Provider evidence: BGE 384 vs Voyage 1024

The earlier fair provider comparison on the same 20 cases is in
`reports/retrieval-eval/comparison.md`.

| Metric | BGE (384-d) | Voyage (1024-d) |
| --- | --- | --- |
| Recall@5 | 0.9281 | 0.9594 |
| Precision@5 | 0.2875 | 0.3000 |
| MRR | 0.9375 | 0.9688 |
| nDCG@5 | 0.9035 | 0.9447 |
| Hit@5 | 1.0 | 1.0 |
| No-answer separated | no (margin −0.1096) | no (margin −0.2939) |

Voyage is modestly ahead on graded/order metrics on this tiny fixture. Neither
model separates answerable from unanswerable queries, so no fixed cosine
threshold is usable. This is **not** sufficient to justify a production cutover;
it is enough to proceed with the migration planning in
`docs/voyage-production-migration-plan.md`.

## 11. Open items

- Grow the corpus well beyond the 6-doc fixture before trusting the win margins.
- Decide a `--top-k` and `--min-recall` acceptance bar per kind; the default bar
  of 1.0 fails the deliberately ambiguous cases.
- Decide how to reject unanswerable queries. Dense and hybrid top scores overlap
  with answerable queries; lexical gives every query a top score of 1. The
  deliberately unanswerable cases remain failures in the generated reports.
- Tune hybrid fusion weights and rerank candidate thresholds before considering
  hybrid as the default.
- Confirm whether cross-document queries are in scope for the product's
  single-document answer path before weighting them.
