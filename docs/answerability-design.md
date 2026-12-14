# Strategy-aware answerability design

## Goal

Separate retrieval ranking from evidence relevance, evidence sufficiency, and the
final answer/abstention decision. The current production gate in
`generationService.js` and `chatService.js` conflates these concerns by combining
a top retrieval score with a token-overlap count and then choosing RAG or
fallback. That gate remains unchanged.

The new path is diagnostic only in this phase. `ANSWERABILITY_MODE` defaults to
`shadow`, which evaluates evidence and emits structured telemetry without
changing prompts, sources, answers, streams, document-status handling, or OCR
handling. `legacy` disables evaluation. `enforce` is represented by the
configuration parser but is not enabled in this phase.

## Core distinction

Relevance is not sufficiency.

A chunk can be relevant because it mentions the query terms. It is sufficient
only when the retrieved set supports a complete answer. Sufficiency considers:

- top evidence strength;
- number of independently relevant chunks;
- top-1/top-2 evidence separation;
- distinct-document support;
- query-to-evidence coverage;
- cross-chunk and cross-document evidence;
- conflicting evidence;
- missing or incomplete evidence.

## Decision flow

1. **Retrieval ranking — unchanged.**
   `createRetrievalService` keeps dense, lexical, hybrid RRF, and reranked
   ordering. Native `relevanceScore`, `similarity`, `denseRank`, `lexicalRank`,
   `rrfScore`, `rerankScore`, and `scoreKind` are preserved.

2. **Evidence relevance — new, per chunk.**
   `termOverlapScore(query, source)` produces an ordinal evidence score. It does
   not reinterpret cosine, lexical rank, or RRF as probability.

3. **Evidence sufficiency — new, per result set.**
   The evaluator aggregates independent chunk count, distinct document count,
   query coverage, top evidence strength, top-1/top-2 gap, cross-chunk and
   cross-document signals, and heuristic conflict terms.

4. **Answerability decision — new, shadow only.**
   Explicit decisions:
   - `ANSWERABLE`
   - `INSUFFICIENT_CONTEXT`
   - `CONFLICTING_EVIDENCE`
   - `GENERAL_KNOWLEDGE_FALLBACK`

   Existing document-status and OCR failure reasons remain on their existing
   code paths and are not replaced.

## Score-kind isolation

The evaluator records both final score kind and native score kind. A reranked
result reports `scoreKind: 'rerank'` with an underlying native kind such as
`rrf` or `cosine`. Dense cosine, lexical rank, and hybrid RRF values are never
compared as if they shared a scale. The only default cutoff in the evaluator is
for the independent ordinal evidence score.

Each evaluation carries a configuration key built from evaluator version,
strategy, score kind, reranker, embedding space, fusion K, and top K. It is
marked `uncalibrated-shadow`; v2 is not used for a statistically reliable
threshold because it has only four development unanswerable cases.

## Alternatives considered

| Approach | Decision | Rationale |
| --- | --- | --- |
| Calibrated score transformations | Plumbing only | Monotone transforms cannot create separation when lexical top-1 is constant or RRF margins are negative. |
| Separate thresholds per strategy/score kind | Supported by metadata | Necessary to avoid cross-scale comparisons, but insufficient without evidence sufficiency. |
| Evidence-based confidence | Current shadow evaluator | Uses chunk-level and document-level support; appropriate with ordinal, explainable signals. |
| Lightweight answerability classifier | Deferred | No answer-correctness labels and too few v3/v2 negatives for a defensible model artifact. |

## Telemetry

Shadow telemetry includes:

- surface: `generation`, `chat`, or `chatStream`;
- mode: `shadow`;
- legacy user-facing mode: `rag` or `fallback`;
- decision and reasons;
- ordinal strength, not a probability;
- score kinds and native top score;
- evidence features;
- calibration key and status.

Chunk text, user query text, and tenant identifiers are not logged.

## Calibration methodology for v3

- Tune only on the development split; held-out test is final evaluation only.
- Build calibration metadata per strategy, score kind, reranker, embedding space,
  fusion K, top K, and evaluator version.
- Fit thresholds for evidence strength, coverage, independent chunk count, and
  conflict handling using development labels.
- Select thresholds by balanced accuracy under a maximum false-acceptance-rate
  budget.
- Report bootstrap confidence intervals because unanswerable samples remain
  limited.
- Use Brier score or ECE only if a probability-calibrated scorer is introduced.
  The current heuristic must not be described as calibrated probability.

## Required tests

- Pure evaluator tests for score-kind preservation, empty results, insufficient
  evidence, conflicting evidence, cross-chunk support, and cross-document
  support.
- Generation and chat tests proving shadow mode preserves legacy RAG/fallback
  prompts, sources, answers, and streams.
- Strategy-specific score-semantics tests for dense, lexical rank, hybrid RRF,
  and reranker ordering.
- Existing `0.50` production boundary test.
- Dataset validation tests for hashes, split preservation, and report diagnostic
  status.

## Rollout

- Phase implemented now: shadow only.
- Future: calibrate on v3 dev, evaluate on v3 held-out, then consider enforce as
  a separate explicitly approved change.
- Production threshold, generation fallback behaviour, embedding model,
  provenance, retrieval defaults, and tenant isolation remain untouched.
