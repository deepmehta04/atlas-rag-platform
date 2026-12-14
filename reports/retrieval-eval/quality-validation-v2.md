# Retrieval quality benchmark

Generated: 2026-12-01T07:29:05.131Z
Commit: e4b1c17f437c3b81cd10ca7062d0a3ffa4649dcc
Target: localhost:5432/atlas_retrieval_eval_disposable_20261201_v2
Provider: local / bge-small-en-v1.5-mean-l2-int8-v1

## Scope

- Disposable local database only; no production data was read or modified.
- Production retrieval threshold and embedding provenance were not changed.
- Scores are comparable only within the reported embedding space.
- Benchmark execution completed successfully; retrieval quality failed all four configurations.
- The v2 split is query-disjoint, not topic-disjoint.

## Dataset

- Dataset: atlas-retrieval-quality-v2 v2.0.0
- Plan SHA-256: 9ed031b488866df848986dc2756e00e577f7aceba1a8e4925bb4bec64d53204c
- Cases SHA-256: 5b3cfc40b101611f916fd01ad3d392dd03d2877a315364b99ba436b1cbeba747
- Total cases: 65 (dev 37, test 28)
- Held-out cases: 28

## No-answer calibration

- Calibration split: dev
- Selected threshold: 0.6388
- Balanced accuracy: 75.4%
- False acceptance rate: 25.0%
- False rejection rate: 24.2%

## Held-out results

| Configuration | Strategy | Rerank | Recall@5 | Recall@10 | Recall@20 | nDCG@10 | MRR | FAR | FRR | p95 latency (ms) | Status |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| A: dense | dense | off | 0.9792 | 1.0000 | 1.0000 | 0.8722 | 0.8438 | 0.0% | 41.7% | 6.84 | fail |
| B: lexical | lexical | off | 0.9583 | 0.9583 | 1.0000 | 0.8844 | 0.8713 | 100.0% | 0.0% | 5.09 | fail |
| C: hybrid RRF | hybrid | off | 0.9792 | 1.0000 | 1.0000 | 0.9257 | 0.9028 | 75.0% | 0.0% | 11.81 | fail |
| D: hybrid + rerank | hybrid | term-overlap | 0.9792 | 1.0000 | 1.0000 | 0.9312 | 0.9097 | 50.0% | 0.0% | 10.90 | fail |

## Per-kind results for dense baseline

| Kind | Cases | Passed | Recall@10 | nDCG@10 | MRR |
| --- | ---: | ---: | ---: | ---: | ---: |
| answerable | 21 | 20 | 1.0000 | 0.8699 | 0.8452 |
| cross-chunk | 1 | 1 | 1.0000 | 1.0000 | 1.0000 |
| cross-document | 2 | 2 | 1.0000 | 0.8327 | 0.7500 |
| unanswerable | 4 | 4 | n/a | n/a | n/a |

## Stage latency

| Configuration | Stage | Mean (ms) | p95 (ms) | Max (ms) |
| --- | --- | ---: | ---: | ---: |
| A: dense | dense | 8.14 | 6.83 | 76.28 |
| B: lexical | lexical | 3.07 | 5.08 | 20.31 |
| C: hybrid RRF | dense | 6.86 | 6.01 | 70.49 |
| C: hybrid RRF | lexical | 3.14 | 4.13 | 7.17 |
| C: hybrid RRF | fusion | 0.19 | 0.21 | 4.61 |
| D: hybrid + rerank | dense | 6.90 | 6.74 | 70.04 |
| D: hybrid + rerank | lexical | 3.07 | 3.99 | 6.60 |
| D: hybrid + rerank | fusion | 0.01 | 0.03 | 0.03 |
| D: hybrid + rerank | rerank | 0.30 | 0.45 | 0.82 |

## Resource delta

| Configuration | Heap delta (bytes) | RSS delta (bytes) | CPU user (µs) | CPU system (µs) |
| --- | ---: | ---: | ---: | ---: |
| A: dense | -1702024 | 73089024 | 847418 | 20273 |
| B: lexical | -9483384 | -4292608 | 44207 | 4361 |
| C: hybrid RRF | 13916208 | 14155776 | 838044 | 18761 |
| D: hybrid + rerank | 1403560 | 6897664 | 831595 | 18832 |

## Interpretation

- Dense and hybrid retrieval used the existing 0.50 production threshold; lexical retrieval used rank scores.
- The no-answer threshold was calibrated on the dev split and applied only to held-out test analysis.
- No production retrieval threshold, embedding model, embedding-space provenance, or tenant filter was changed.
- Dense and hybrid scores are comparable within the reported embedding space only.
- Resource deltas are Node process-level measurements and are not OS-level peak RSS.

