function number(value, digits = 4) {
  if (!Number.isFinite(value)) {
    return 'n/a';
  }
  return Number(value).toFixed(digits);
}

function fraction(value) {
  if (!Number.isFinite(value)) {
    return 'n/a';
  }
  return `${(value * 100).toFixed(1)}%`;
}

function metricRow(configuration) {
  const metrics = configuration.report.strategies[0]?.metrics ?? {};
  const byK = metrics.metricsByK ?? {};
  const abstention = metrics.abstention ?? {};
  const latency = metrics.latency ?? {};

  return [
    configuration.label,
    configuration.strategy,
    configuration.rerank,
    number(byK[5]?.recallAtK),
    number(byK[10]?.recallAtK),
    number(byK[20]?.recallAtK),
    number(byK[10]?.ndcgAtK),
    number(metrics.mrr),
    fraction(abstention.falseAcceptanceRate),
    fraction(abstention.falseRejectionRate),
    number(latency.p50Ms, 2),
    number(latency.p95Ms, 2),
    configuration.report.passed ? 'pass' : 'fail'
  ];
}

function stageRows(configurations) {
  const rows = [];
  for (const configuration of configurations) {
    const stageLatency = configuration.report.strategies[0]?.metrics?.stageLatency ?? {};
    for (const [stage, summary] of Object.entries(stageLatency)) {
      rows.push([configuration.label, stage, number(summary.meanMs, 2), number(summary.p95Ms, 2), number(summary.maxMs, 2)]);
    }
  }
  return rows;
}

function resourceRows(configurations) {
  return configurations.map((configuration) => {
    const resource = configuration.report.resource ?? {};
    return [
      configuration.label,
      Number(resource.heapUsedDeltaBytes ?? 0),
      Number(resource.rssDeltaBytes ?? 0),
      Number(resource.cpuUserMicroseconds ?? 0),
      Number(resource.cpuSystemMicroseconds ?? 0)
    ];
  });
}

function answerabilityRows(configurations) {
  return configurations
    .filter((configuration) => configuration.answerability)
    .map((configuration) => {
      const answerability = configuration.answerability;
      const binary = answerability.binary ?? {};
      return [
        configuration.label,
        answerability.cases,
        binary.answerableCount,
        binary.trueAnswerable,
        binary.falseAccept,
        binary.falseReject,
        binary.trueAbstain,
        fraction(binary.falseAcceptanceRate),
        fraction(binary.falseRejectionRate),
        fraction(answerability.accuracy),
        fraction(answerability.balancedAccuracy)
      ];
    });
}

function answerabilityDecisionRows(configurations) {
  const rows = [];
  for (const configuration of configurations) {
    if (!configuration.answerability) {
      continue;
    }
    for (const [decision, count] of Object.entries(configuration.answerability.decisions ?? {})) {
      rows.push([configuration.label, decision, count]);
    }
  }
  return rows;
}

export function renderRetrievalBenchmarkMarkdown(report) {
  const lines = [];
  const configurations = report.configurations ?? [];
  const dataset = report.dataset ?? {};
  const calibration = report.calibration ?? {};
  const primary = configurations.find((configuration) => configuration.name === 'dense') ?? configurations[0];
  const perKind = primary?.report.strategies[0]?.metrics?.perKind ?? {};

  lines.push('# Retrieval quality benchmark');
  lines.push('');
  lines.push(`Generated: ${report.generatedAt ?? 'unknown'}`);
  lines.push(`Commit: ${report.commit ?? 'unknown'}`);
  lines.push(`Target: ${report.target ?? 'unknown'}`);
  lines.push(`Provider: ${report.provider ?? 'unknown'} / ${report.space ?? 'unknown'}`);
  lines.push('');
  lines.push('## Scope');
  lines.push('');
  lines.push('- Disposable local database only; no production data was read or modified.');
  lines.push('- Production retrieval threshold and embedding provenance were not changed.');
  lines.push('- Scores are comparable only within the reported embedding space.');
  lines.push('');
  lines.push('## Dataset');
  lines.push('');
  lines.push(`- Dataset: ${dataset.id ?? 'unknown'} v${dataset.version ?? 'unknown'}`);
  lines.push(`- Plan SHA-256: ${dataset.planSha256 ?? 'unknown'}`);
  lines.push(`- Cases SHA-256: ${dataset.casesSha256 ?? 'unknown'}`);
  lines.push(`- Total cases: ${dataset.totalCases ?? 'unknown'} (dev ${dataset.devCases ?? 'unknown'}, test ${dataset.testCases ?? 'unknown'})`);
  lines.push(`- Held-out cases: ${dataset.testCases ?? 'unknown'}`);
  lines.push('');
  lines.push('## Legacy retrieval abstention calibration');
  lines.push('');
  lines.push(`- Calibration split: ${calibration.split ?? 'dev'}`);
  lines.push(`- Selected threshold: ${number(calibration.threshold)}`);
  lines.push(`- Balanced accuracy: ${fraction(calibration.balancedAccuracy)}`);
  lines.push(`- False acceptance rate: ${fraction(calibration.falseAcceptanceRate)}`);
  lines.push(`- False rejection rate: ${fraction(calibration.falseRejectionRate)}`);
  lines.push('');
  lines.push('## Held-out retrieval ranking and legacy abstention');
  lines.push('');
  lines.push('| Configuration | Strategy | Rerank | Recall@5 | Recall@10 | Recall@20 | nDCG@10 | MRR | FAR | FRR | p50 latency (ms) | p95 latency (ms) | Status |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const row of configurations.map(metricRow)) {
    lines.push(`| ${row.join(' | ')} |`);
  }
  lines.push('');
  lines.push('## Answerability (new heuristic evaluator)');
  lines.push('');
  lines.push('- Expected mapping: answerable kinds -> `ANSWERABLE`; conflicting evidence -> `CONFLICTING_EVIDENCE`; insufficient/unanswerable -> `INSUFFICIENT_CONTEXT`.');
  lines.push('- Binary false acceptance means an expected non-answerable case was classified `ANSWERABLE`.');
  lines.push('- This is an uncalibrated heuristic result, not a production decision or a calibrated probability.');
  lines.push('');
  const answerability = answerabilityRows(configurations);
  if (answerability.length > 0) {
    lines.push('| Configuration | Cases | Expected answerable | True answerable | False accept | False reject | True abstain | FAR | FRR | Accuracy | Balanced accuracy |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const row of answerability) {
      lines.push(`| ${row.join(' | ')} |`);
    }
    lines.push('');
    lines.push('### Answerability decision distribution');
    lines.push('');
    lines.push('| Configuration | Decision | Cases |');
    lines.push('| --- | --- | ---: |');
    for (const row of answerabilityDecisionRows(configurations)) {
      lines.push(`| ${row.join(' | ')} |`);
    }
    lines.push('');
  }
  lines.push('## Per-kind results for dense baseline');
  lines.push('');
  lines.push('| Kind | Cases | Passed | Recall@10 | nDCG@10 | MRR |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const [kind, metrics] of Object.entries(perKind)) {
    lines.push(`| ${kind} | ${metrics.count} | ${metrics.passed} | ${number(metrics.metricsByK?.[10]?.recallAtK)} | ${number(metrics.metricsByK?.[10]?.ndcgAtK)} | ${number(metrics.mrr)} |`);
  }
  lines.push('');
  lines.push('## Stage latency');
  lines.push('');
  lines.push('| Configuration | Stage | Mean (ms) | p95 (ms) | Max (ms) |');
  lines.push('| --- | --- | ---: | ---: | ---: |');
  for (const row of stageRows(configurations)) {
    lines.push(`| ${row.join(' | ')} |`);
  }
  lines.push('');
  lines.push('## Resource delta');
  lines.push('');
  lines.push('| Configuration | Heap delta (bytes) | RSS delta (bytes) | CPU user (µs) | CPU system (µs) |');
  lines.push('| --- | ---: | ---: | ---: | ---: |');
  for (const row of resourceRows(configurations)) {
    lines.push(`| ${row.join(' | ')} |`);
  }
  lines.push('');
  lines.push('## Interpretation');
  lines.push('');
  for (const note of report.notes ?? []) {
    lines.push(`- ${note}`);
  }
  lines.push('');

  return `${lines.join('\n')}\n`;
}
