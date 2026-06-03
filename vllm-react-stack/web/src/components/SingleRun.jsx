/**
 * SingleRun.jsx — Fires the three prompts of the selected case concurrently,
 * streams tokens live into three columns, polls /metrics during the batch,
 * then renders batch analysis (headline metrics + charts) and CSV export.
 *
 * Mirrors the "Single run" tab of streamlit_app.py.
 */

import { useCallback, useRef, useState } from "react";
import { CASES } from "../cases.js";
import {
  streamGenerate,
  ttftMs,
  durationSeconds,
  throughputTokensPerSec,
} from "../api.js";
import { startMetricsPoll } from "../poll.js";
import { Waterfall, ITLChart, SchedulerTimeline } from "./Charts.jsx";

export default function SingleRun({ settings, serverReady }) {
  const caseObj = CASES[settings.caseKey];

  const [running, setRunning] = useState(false);
  const [columns, setColumns] = useState(() => caseObj.prompts.map(blankCol));
  const [analysis, setAnalysis] = useState(null);
  const abortRef = useRef(null);

  // Live token callback. We update one column in place; tokens already live on
  // the same result object, so we bump a counter to trigger a re-render.
  const onToken = useCallback((idx, result) => {
    setColumns((cols) => {
      const next = cols.slice();
      next[idx] = {
        ...next[idx],
        text: result.text,
        tokenCount: result.tokens.length,
        ttft: ttftMs(result),
        liveRate:
          result.tokens.length /
          Math.max((performance.now() / 1000 + performance.timeOrigin / 1000) - result.submittedAt, 1e-6),
      };
      return next;
    });
  }, []);

  async function run() {
    setRunning(true);
    setAnalysis(null);
    setColumns(caseObj.prompts.map((p) => ({ ...blankCol(p), waiting: true })));

    const controller = new AbortController();
    abortRef.current = controller;

    const snapshots = [];
    const poller = startMetricsPoll(snapshots, { intervalMs: settings.pollMs });
    const batchStart = performance.now() / 1000 + performance.timeOrigin / 1000;

    try {
      const results = await Promise.all(
        caseObj.prompts.map((prompt, i) =>
          streamGenerate({
            prompt,
            caseKey: caseObj.key,
            maxTokens: settings.maxTokens,
            temperature: settings.temperature,
            topP: settings.topP,
            signal: controller.signal,
            onToken: (r) => onToken(i, r),
          })
        )
      );
      // Settle final per-column state.
      setColumns(
        results.map((r, i) => ({
          prompt: caseObj.prompts[i],
          waiting: false,
          text: r.text,
          tokenCount: r.totalTokens,
          ttft: ttftMs(r),
          duration: durationSeconds(r),
          throughput: throughputTokensPerSec(r),
          finishReason: r.finishReason,
          attempts: r.attempts,
          error: r.error,
        }))
      );
      poller.stop();
      setAnalysis(buildAnalysis(results, snapshots, batchStart, caseObj.key));
    } finally {
      poller.stop();
      abortRef.current = null;
      setRunning(false);
    }
  }

  function cancel() {
    abortRef.current?.abort();
  }

  return (
    <div className="single">
      <div className="run-bar">
        <button
          className="run-btn"
          onClick={running ? cancel : run}
          disabled={!serverReady && !running}
          title={serverReady ? "" : "Server isn't ready — see status panel"}
        >
          {running ? "■ Cancel" : `▶ Run case ${caseObj.key}`}
        </button>
        <span className="run-note">
          runs on whatever model the server currently has loaded
        </span>
      </div>

      <div className="cols">
        {columns.map((c, i) => (
          <RequestColumn key={i} idx={i} col={c} running={running} />
        ))}
      </div>

      {analysis && <BatchAnalysis a={analysis} caseKey={caseObj.key} />}
    </div>
  );
}

function blankCol(prompt = "") {
  return {
    prompt,
    waiting: false,
    text: "",
    tokenCount: 0,
    ttft: null,
    liveRate: 0,
    duration: null,
    throughput: null,
    finishReason: null,
    attempts: 1,
    error: null,
  };
}

function RequestColumn({ idx, col, running }) {
  const truncated =
    col.prompt.length > 110 ? col.prompt.slice(0, 110) + "…" : col.prompt;
  return (
    <div className="col">
      <div className="col-head">
        <span className="col-idx">REQUEST {idx + 1}</span>
        {col.error ? (
          <span className="tag tag-bad">error</span>
        ) : col.finishReason ? (
          <span className="tag tag-ok">{col.finishReason}</span>
        ) : col.tokenCount > 0 ? (
          <span className="tag tag-live">streaming</span>
        ) : null}
      </div>
      <p className="col-prompt">{truncated}</p>
      <div className="col-body">
        {col.error ? (
          <span className="col-error">Request failed: {col.error}</span>
        ) : col.text ? (
          <>
            {col.text}
            {running && col.tokenCount > 0 && <span className="caret">▌</span>}
          </>
        ) : (
          <span className="col-wait">{col.waiting ? "(waiting for tokens…)" : "—"}</span>
        )}
      </div>
      <div className="col-metrics">
        <Metric label="TTFT" value={col.ttft != null ? `${col.ttft.toFixed(0)} ms` : "…"} />
        <Metric label="Tokens" value={col.tokenCount} />
        {col.throughput != null ? (
          <Metric label="Throughput" value={`${col.throughput.toFixed(1)} tok/s`} />
        ) : (
          <Metric label="Live rate" value={`${(col.liveRate || 0).toFixed(1)} tok/s`} />
        )}
        {col.duration != null && <Metric label="Duration" value={`${col.duration.toFixed(2)} s`} />}
        {col.attempts > 1 && <Metric label="Attempts" value={col.attempts} />}
      </div>
    </div>
  );
}

function Metric({ label, value }) {
  return (
    <div className="m">
      <span className="m-label">{label}</span>
      <span className="m-value">{value}</span>
    </div>
  );
}

function BatchAnalysis({ a, caseKey }) {
  return (
    <section className="analysis">
      <h2 className="analysis-h">Batch analysis</h2>
      <p className="hint">model: <code>{a.models.join(", ") || "?"}</code></p>

      <div className="headline">
        <Headline label="Total tokens" value={a.totalTokens.toLocaleString()} />
        <Headline label="Batch duration" value={`${a.batchDuration.toFixed(2)} s`} />
        <Headline label="Aggregate throughput" value={`${a.aggThroughput.toFixed(1)} tok/s`} accent />
        <Headline label="Mean TTFT" value={`${a.meanTtft.toFixed(0)} ms`} />
        <Headline label="Failed" value={`${a.failures}/${a.count}`} bad={a.failures > 0} />
        <Headline label="Retries" value={a.retries} />
      </div>

      <Waterfall results={a.results} batchStart={a.batchStart} />
      <ITLChart results={a.results} />
      <SchedulerTimeline snapshots={a.snapshots} batchStart={a.batchStart} />

      {a.snapshots.length > 0 && (
        <div className="headline small">
          <Headline label="Peak concurrent" value={a.peakRunning} />
          <Headline label="Peak KV cache" value={`${a.peakCache.toFixed(1)}%`} />
          <Headline label="Peak blocks" value={a.peakBlocks} />
          <Headline label="Polls captured" value={a.snapshots.length} />
        </div>
      )}

      <div className="export">
        <h3 className="panel-h">Telemetry export</h3>
        <div className="export-row">
          <CsvButton label={`Per-request (${a.results.length})`}
            filename={`${a.fnamePrefix}_per_request.csv`} rows={a.perRequestRows} />
          <CsvButton label={`Per-token (${a.perTokenRows.length})`}
            filename={`${a.fnamePrefix}_per_token.csv`} rows={a.perTokenRows} />
          <CsvButton label={`Snapshots (${a.snapshotRows.length})`}
            filename={`${a.fnamePrefix}_scheduler_snapshots.csv`} rows={a.snapshotRows} />
        </div>
      </div>
    </section>
  );
}

function Headline({ label, value, accent, bad }) {
  return (
    <div className={`hl ${accent ? "hl-accent" : ""} ${bad ? "hl-bad" : ""}`}>
      <span className="hl-value">{value}</span>
      <span className="hl-label">{label}</span>
    </div>
  );
}

function CsvButton({ label, filename, rows }) {
  function download() {
    const csv = toCsv(rows);
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <button className="csv-btn" onClick={download} disabled={rows.length === 0}>
      ⬇ {label}
    </button>
  );
}

// ---- Analysis assembly (mirrors the Streamlit builders) -------------------

function buildAnalysis(results, snapshots, batchStart, caseKey) {
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const lastComplete = Math.max(...results.map((r) => r.completedAt || batchStart));
  const batchDuration = Math.max(lastComplete - batchStart, 1e-6);
  const aggThroughput = totalTokens / batchDuration;
  const ttfts = results.map(ttftMs).filter((v) => v != null);
  const meanTtft = ttfts.length ? ttfts.reduce((a, b) => a + b, 0) / ttfts.length : 0;
  const failures = results.filter((r) => r.error).length;
  const retries = results.reduce((s, r) => s + Math.max(0, r.attempts - 1), 0);

  const peakRunning = Math.max(0, ...snapshots.map((s) => s.numRunning));
  const peakCache = Math.max(0, ...snapshots.map((s) => s.gpuCacheUsagePerc));
  const peakBlocksUsed = Math.max(
    0,
    ...snapshots.map((s) => s.gpuBlocksUsed ?? 0)
  );
  const blocksTotal = snapshots.find((s) => s.gpuBlocksTotal != null)?.gpuBlocksTotal;
  const peakBlocks = blocksTotal ? `${peakBlocksUsed} / ${blocksTotal}` : `${peakBlocksUsed}`;

  const models = [...new Set(results.map((r) => r.modelKey || "?"))].sort();
  const modelTag = models.length === 1 ? models[0] : "mixed";
  const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 15);
  const fnamePrefix = `vllm_demo_case_${caseKey}_${modelTag}_${ts}`;

  return {
    results,
    snapshots,
    batchStart,
    count: results.length,
    totalTokens,
    batchDuration,
    aggThroughput,
    meanTtft,
    failures,
    retries,
    peakRunning,
    peakCache,
    peakBlocks,
    models,
    fnamePrefix,
    perRequestRows: perRequestRows(results, caseKey, batchStart, modelTag),
    perTokenRows: perTokenRows(results, batchStart, modelTag),
    snapshotRows: snapshotRows(snapshots, batchStart, modelTag),
  };
}

function perRequestRows(results, caseKey, batchStart, modelKey) {
  return results.map((r, i) => ({
    request_idx: i + 1,
    request_id: r.requestId,
    case: caseKey,
    model_key: modelKey || r.modelKey || "",
    prompt: r.prompt,
    submitted_ms: round((r.submittedAt - batchStart) * 1000, 2),
    first_token_ms: r.firstTokenAt ? round((r.firstTokenAt - batchStart) * 1000, 2) : null,
    completed_ms: r.completedAt ? round((r.completedAt - batchStart) * 1000, 2) : null,
    ttft_ms: ttftMs(r) != null ? round(ttftMs(r), 2) : null,
    duration_seconds: durationSeconds(r) != null ? round(durationSeconds(r), 4) : null,
    total_tokens: r.totalTokens,
    throughput_tokens_per_sec:
      throughputTokensPerSec(r) != null ? round(throughputTokensPerSec(r), 2) : null,
    finish_reason: r.finishReason || "",
    attempts: r.attempts,
    attempt_errors: r.attemptErrors.join(" | "),
    error: r.error || "",
  }));
}

function perTokenRows(results, batchStart, modelKey) {
  const rows = [];
  results.forEach((r, i) => {
    let prev = null;
    r.tokens.forEach((tok, j) => {
      rows.push({
        request_idx: i + 1,
        request_id: r.requestId,
        case: r.case,
        model_key: modelKey || r.modelKey || "",
        token_idx: j,
        timestamp_ms: round((tok.timestamp - batchStart) * 1000, 2),
        delta_from_prev_token_ms: prev ? round((tok.timestamp - prev) * 1000, 2) : 0,
        cumulative_token_count: tok.tokenCount,
        text: tok.text,
      });
      prev = tok.timestamp;
    });
  });
  return rows;
}

function snapshotRows(snapshots, batchStart, modelKey) {
  return snapshots.map((s) => ({
    model_key: modelKey || "",
    t_seconds: round(s.timestamp - batchStart, 3),
    num_running: s.numRunning,
    num_waiting: s.numWaiting,
    gpu_cache_usage_perc: round(s.gpuCacheUsagePerc, 2),
    gpu_blocks_used: s.gpuBlocksUsed,
    gpu_blocks_total: s.gpuBlocksTotal,
    step_counter: s.stepCounter,
    stats_age_seconds: s.statsAgeSeconds,
  }));
}

function round(v, n) {
  const f = 10 ** n;
  return Math.round(v * f) / f;
}

function toCsv(rows) {
  if (!rows.length) return "";
  const cols = Object.keys(rows[0]);
  const esc = (v) => {
    if (v == null) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = cols.join(",");
  const body = rows.map((r) => cols.map((c) => esc(r[c])).join(",")).join("\n");
  return `${head}\n${body}`;
}
