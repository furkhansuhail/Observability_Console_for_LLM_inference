/**
 * Charts.jsx — recharts replacements for the Plotly figures in streamlit_app.py.
 *
 *   Waterfall          per-request prefill (amber) + decode (green) bars,
 *                      offset by submit time. Overlap = continuous batching.
 *   ITLChart           inter-token latency per request over token index.
 *   SchedulerTimeline  running/waiting requests + KV-cache % over time
 *                      (dual y-axis), from the polled /metrics snapshots.
 */

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  LineChart,
  Line,
  ComposedChart,
} from "recharts";
import {
  ttftMs,
  durationSeconds,
  interTokenLatenciesMs,
} from "../api.js";

const AMBER = "#f5a623";
const GREEN = "#3ddc84";
const BLUE = "#4aa3ff";
const ORANGE = "#ff8a3d";

const axisStyle = { fontSize: 11, fontFamily: "var(--font-mono)", fill: "var(--ink-dim)" };

function ChartFrame({ title, hint, children, height = 240 }) {
  return (
    <div className="chart">
      <div className="chart-head">
        <span className="chart-title">{title}</span>
        {hint && <span className="chart-hint">{hint}</span>}
      </div>
      <ResponsiveContainer width="100%" height={height}>
        {children}
      </ResponsiveContainer>
    </div>
  );
}

// ---- Timing waterfall ------------------------------------------------------

export function Waterfall({ results, batchStart }) {
  // Each bar is stacked: an invisible "offset" spacer, then prefill, then
  // decode. That places each request's prefill/decode at the right absolute
  // time on a shared horizontal axis (seconds since batch start).
  const data = results.map((r, i) => {
    const submittedRel = r.submittedAt - batchStart;
    const firstTokenRel =
      r.firstTokenAt != null ? r.firstTokenAt - batchStart : submittedRel;
    const completedRel =
      r.completedAt != null ? r.completedAt - batchStart : firstTokenRel;
    return {
      name: `Req ${i + 1}`,
      offset: Math.max(submittedRel, 0),
      prefill: Math.max(firstTokenRel - submittedRel, 0),
      decode: Math.max(completedRel - firstTokenRel, 0),
    };
  });

  return (
    <ChartFrame
      title="Timing waterfall"
      hint="amber = prefill/TTFT · green = decode · overlap = continuous batching"
      height={60 + results.length * 56}
    >
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 8, bottom: 4 }}>
        <CartesianGrid strokeDasharray="2 4" stroke="var(--grid)" horizontal={false} />
        <XAxis type="number" tick={axisStyle} stroke="var(--grid)"
          label={{ value: "seconds since batch start", position: "insideBottom", offset: -2, style: axisStyle }} />
        <YAxis type="category" dataKey="name" tick={axisStyle} stroke="var(--grid)" width={52} />
        <Tooltip
          contentStyle={tooltipStyle}
          formatter={(v, n) =>
            n === "offset" ? null : [`${n === "prefill" ? (v * 1000).toFixed(0) + " ms" : v.toFixed(2) + " s"}`, n]
          }
        />
        <Legend wrapperStyle={legendStyle} />
        <Bar dataKey="offset" stackId="a" fill="transparent" legendType="none" />
        <Bar dataKey="prefill" stackId="a" fill={AMBER} radius={[2, 0, 0, 2]} />
        <Bar dataKey="decode" stackId="a" fill={GREEN} radius={[0, 2, 2, 0]} />
      </BarChart>
    </ChartFrame>
  );
}

// ---- Inter-token latency ---------------------------------------------------

export function ITLChart({ results }) {
  // Build one series per request: [{ idx, "Req 1": ms, "Req 2": ms, ... }]
  const series = results.map((r) => interTokenLatenciesMs(r));
  const maxLen = Math.max(0, ...series.map((s) => s.length));
  if (maxLen === 0) {
    return (
      <ChartFrame title="Inter-token latency" height={120}>
        <LineChart><XAxis hide /><YAxis hide /></LineChart>
      </ChartFrame>
    );
  }
  const data = [];
  for (let i = 0; i < maxLen; i++) {
    const row = { idx: i };
    series.forEach((s, ri) => {
      if (i < s.length) row[`Req ${ri + 1}`] = Number(s[i].toFixed(2));
    });
    data.push(row);
  }
  const colors = [GREEN, BLUE, ORANGE];

  return (
    <ChartFrame title="Inter-token latency" hint="ms between consecutive tokens">
      <LineChart data={data} margin={{ left: 8, right: 16, top: 8, bottom: 8 }}>
        <CartesianGrid strokeDasharray="2 4" stroke="var(--grid)" />
        <XAxis dataKey="idx" tick={axisStyle} stroke="var(--grid)"
          label={{ value: "token index", position: "insideBottom", offset: -2, style: axisStyle }} />
        <YAxis tick={axisStyle} stroke="var(--grid)" width={44}
          label={{ value: "ms", angle: -90, position: "insideLeft", style: axisStyle }} />
        <Tooltip contentStyle={tooltipStyle} />
        <Legend wrapperStyle={legendStyle} />
        {results.map((_, ri) => (
          <Line key={ri} type="monotone" dataKey={`Req ${ri + 1}`}
            stroke={colors[ri % colors.length]} dot={false} strokeWidth={1.6} isAnimationActive={false} />
        ))}
      </LineChart>
    </ChartFrame>
  );
}

// ---- Scheduler timeline ----------------------------------------------------

export function SchedulerTimeline({ snapshots, batchStart }) {
  if (!snapshots || snapshots.length === 0) {
    return (
      <ChartFrame title="Scheduler timeline" height={120}>
        <LineChart><XAxis hide /><YAxis hide /></LineChart>
      </ChartFrame>
    );
  }
  const data = snapshots.map((s) => ({
    t: Number((s.timestamp - batchStart).toFixed(2)),
    Running: s.numRunning,
    Waiting: s.numWaiting,
    "KV cache %": Number(s.gpuCacheUsagePerc.toFixed(1)),
  }));
  const anyWaiting = snapshots.some((s) => s.numWaiting > 0);

  return (
    <ChartFrame
      title="Scheduler timeline"
      hint="green = running requests · blue = KV-cache occupancy"
    >
      <ComposedChart data={data} margin={{ left: 8, right: 16, top: 8, bottom: 8 }}>
        <CartesianGrid strokeDasharray="2 4" stroke="var(--grid)" />
        <XAxis dataKey="t" tick={axisStyle} stroke="var(--grid)"
          label={{ value: "seconds since batch start", position: "insideBottom", offset: -2, style: axisStyle }} />
        <YAxis yAxisId="left" tick={axisStyle} stroke="var(--grid)" allowDecimals={false} width={36} />
        <YAxis yAxisId="right" orientation="right" tick={axisStyle} stroke="var(--grid)"
          width={44} unit="%" domain={[0, "auto"]} />
        <Tooltip contentStyle={tooltipStyle} />
        <Legend wrapperStyle={legendStyle} />
        <Line yAxisId="left" type="stepAfter" dataKey="Running" stroke={GREEN}
          strokeWidth={2.2} dot={false} isAnimationActive={false} />
        {anyWaiting && (
          <Line yAxisId="left" type="stepAfter" dataKey="Waiting" stroke={ORANGE}
            strokeWidth={1.4} strokeDasharray="3 3" dot={false} isAnimationActive={false} />
        )}
        <Line yAxisId="right" type="monotone" dataKey="KV cache %" stroke={BLUE}
          strokeWidth={1.8} dot={false} isAnimationActive={false} />
      </ComposedChart>
    </ChartFrame>
  );
}

const tooltipStyle = {
  background: "var(--panel-2)",
  border: "1px solid var(--grid)",
  borderRadius: 6,
  fontFamily: "var(--font-mono)",
  fontSize: 11,
  color: "var(--ink)",
};
const legendStyle = { fontFamily: "var(--font-mono)", fontSize: 11 };

export { ttftMs, durationSeconds };
