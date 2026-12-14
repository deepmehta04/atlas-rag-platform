# Retrieval quality benchmark

Generated: 2026-12-03T07:57:04.151Z
Commit: e4b1c17f437c3b81cd10ca7062d0a3ffa4649dcc
Target: localhost:5432/atlas_retrieval_eval_disposable_20261203_v3
Provider: local / bge-small-en-v1.5-mean-l2-int8-v1

## Scope

- Disposable local database only; no production data was read or modified.
- Production retrieval threshold and embedding provenance were not changed.
- Scores are comparable only within the reported embedding space.

## Dataset

- Dataset: atlas-retrieval-quality-v3 v3.0.0
- Plan SHA-256: 173128c023ad6a9c462578d95bfe71282032f31915c9363b8f7f6911d406cce8
- Cases SHA-256: c636ca2ba73921b7b50616a3ada8c4f737928dc1f762bf811e4ce7cc9799a784
- Total cases: 150 (dev 84, test 66)
- Held-out cases: 66

## Legacy retrieval abstention calibration

- Calibration split: dev
- Selected threshold: 0.6627
- Balanced accuracy: 75.8%
- False acceptance rate: 26.7%
- False rejection rate: 21.7%

## Held-out retrieval ranking and legacy abstention

| Configuration | Strategy | Rerank | Recall@5 | Recall@10 | Recall@20 | nDCG@10 | MRR | FAR | FRR | p50 latency (ms) | p95 latency (ms) | Status |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| A: dense | dense | off | 0.9259 | 0.9907 | 1.0000 | 0.8413 | 0.8511 | 41.7% | 20.4% | 5.41 | 7.23 | fail |
| B: lexical | lexical | off | 0.9815 | 0.9907 | 1.0000 | 0.8806 | 0.8657 | 100.0% | 0.0% | 3.93 | 5.81 | fail |
| C: hybrid RRF | hybrid | off | 0.9722 | 1.0000 | 1.0000 | 0.9173 | 0.9136 | 100.0% | 0.0% | 10.58 | 13.70 | fail |
| D: hybrid + rerank | hybrid | term-overlap | 0.9846 | 0.9907 | 0.9907 | 0.9306 | 0.9265 | 100.0% | 0.0% | 11.71 | 19.69 | fail |

## Answerability (new heuristic evaluator)

- Expected mapping: answerable kinds -> `ANSWERABLE`; conflicting evidence -> `CONFLICTING_EVIDENCE`; insufficient/unanswerable -> `INSUFFICIENT_CONTEXT`.
- Binary false acceptance means an expected non-answerable case was classified `ANSWERABLE`.
- This is an uncalibrated heuristic result, not a production decision or a calibrated probability.

| Configuration | Cases | Expected answerable | True answerable | False accept | False reject | True abstain | FAR | FRR | Accuracy | Balanced accuracy |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A: dense | 66 | 49 | 43 | 10 | 6 | 3 | 76.9% | 12.2% | 69.7% | 55.4% |
| B: lexical | 66 | 49 | 43 | 9 | 6 | 3 | 75.0% | 12.2% | 69.7% | 56.4% |
| C: hybrid RRF | 66 | 49 | 44 | 10 | 5 | 3 | 76.9% | 10.2% | 71.2% | 56.4% |
| D: hybrid + rerank | 66 | 49 | 40 | 9 | 9 | 3 | 75.0% | 18.4% | 65.1% | 53.3% |

### Answerability decision distribution

| Configuration | Decision | Cases |
| --- | --- | ---: |
| A: dense | ANSWERABLE | 53 |
| A: dense | INSUFFICIENT_CONTEXT | 6 |
| A: dense | CONFLICTING_EVIDENCE | 5 |
| A: dense | GENERAL_KNOWLEDGE_FALLBACK | 2 |
| B: lexical | ANSWERABLE | 52 |
| B: lexical | INSUFFICIENT_CONTEXT | 5 |
| B: lexical | CONFLICTING_EVIDENCE | 7 |
| B: lexical | GENERAL_KNOWLEDGE_FALLBACK | 2 |
| C: hybrid RRF | ANSWERABLE | 54 |
| C: hybrid RRF | INSUFFICIENT_CONTEXT | 5 |
| C: hybrid RRF | CONFLICTING_EVIDENCE | 5 |
| C: hybrid RRF | GENERAL_KNOWLEDGE_FALLBACK | 2 |
| D: hybrid + rerank | ANSWERABLE | 49 |
| D: hybrid + rerank | INSUFFICIENT_CONTEXT | 5 |
| D: hybrid + rerank | CONFLICTING_EVIDENCE | 10 |
| D: hybrid + rerank | GENERAL_KNOWLEDGE_FALLBACK | 2 |

## Per-kind results for dense baseline

| Kind | Cases | Passed | Recall@10 | nDCG@10 | MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| answerable | 18 | 17 | 1.0000 | 0.8887 | 0.8588 |
| exact-identifier | 7 | 7 | 1.0000 | 0.8659 | 0.8214 |
| cross-chunk | 6 | 5 | 0.9167 | 0.6505 | 0.8750 |
| cross-document | 6 | 4 | 1.0000 | 0.8373 | 0.8611 |
| conflicting-evidence | 5 | 4 | 1.0000 | 0.8956 | 1.0000 |
| ambiguous | 6 | 5 | 1.0000 | 0.8197 | 0.7500 |
| similar-terminology | 6 | 6 | 1.0000 | 0.8418 | 0.8055 |
| unanswerable | 6 | 4 | n/a | n/a | n/a |
| insufficient-evidence | 6 | 3 | n/a | n/a | n/a |

## Stage latency

| Configuration | Stage | Mean (ms) | p95 (ms) | Max (ms) |
| --- | --- | ---: | ---: | ---: |
| A: dense | dense | 6.73 | 7.22 | 78.59 |
| B: lexical | lexical | 3.95 | 5.80 | 19.53 |
| C: hybrid RRF | dense | 5.92 | 6.60 | 69.42 |
| C: hybrid RRF | lexical | 5.76 | 7.71 | 11.57 |
| C: hybrid RRF | fusion | 0.10 | 0.04 | 4.91 |
| D: hybrid + rerank | dense | 7.17 | 10.87 | 72.29 |
| D: hybrid + rerank | lexical | 5.98 | 8.39 | 10.50 |
| D: hybrid + rerank | fusion | 0.03 | 0.04 | 0.12 |
| D: hybrid + rerank | rerank | 0.50 | 0.64 | 0.98 |

## Resource delta

| Configuration | Heap delta (bytes) | RSS delta (bytes) | CPU user (µs) | CPU system (µs) |
| --- | ---: | ---: | ---: | ---: |
| A: dense | -5635928 | 102055936 | 1998916 | 35729 |
| B: lexical | 4153800 | 1622016 | 45869 | 5959 |
| C: hybrid RRF | 8217776 | -28049408 | 2010479 | 32210 |
| D: hybrid + rerank | 9488856 | 63143936 | 2126205 | 36193 |

## Interpretation

- Dense and hybrid retrieval used the existing 0.50 production threshold; lexical retrieval used rank scores.
- The legacy retrieval abstention threshold was calibrated on the dev split and applied only to held-out test analysis.
- Answerability is a separate held-out heuristic evaluation; it has no calibrated probability and does not affect production behavior.
- No v3 quality result is an acceptance decision merely because the benchmark executed successfully.
- No production retrieval threshold, embedding model, embedding-space provenance, or tenant filter was changed.
- Dense and hybrid scores are comparable within the reported embedding space only.
- Resource deltas are Node process-level measurements and are not OS-level peak RSS.

