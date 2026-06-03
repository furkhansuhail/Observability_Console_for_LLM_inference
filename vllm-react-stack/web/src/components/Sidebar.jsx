/**
 * Sidebar.jsx — Server status panel + model swap + case/sampling/telemetry
 * controls. Mirrors the Streamlit sidebar. Health is polled on an interval so
 * the panel reflects swaps and boots without manual refresh.
 */

import { useEffect, useRef, useState } from "react";
import { getHealth, loadModel } from "../api.js";
import { CASES, CASE_KEYS } from "../cases.js";

const HEALTH_POLL_MS = 2000;
const SWAP_GRACE_MS = 90000; // keep polling through the engine's blocking load

export default function Sidebar({ settings, setSettings, onReadyChange }) {
  const [health, setHealth] = useState(null);
  const [healthErr, setHealthErr] = useState(null);
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapMsg, setSwapMsg] = useState(null);
  const swapGraceUntil = useRef(0);

  useEffect(() => {
    let alive = true;
    async function tick() {
      try {
        const h = await getHealth();
        if (!alive) return;
        setHealth(h);
        setHealthErr(null);
      } catch (e) {
        if (!alive) return;
        setHealth(null);
        setHealthErr(e.message);
      }
    }
    tick();
    const id = setInterval(tick, HEALTH_POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const status = health?.status;
  const ready = status === "ready" && health?.model_key != null;
  useEffect(() => onReadyChange?.(ready), [ready, onReadyChange]);

  const inGrace = Date.now() < swapGraceUntil.current;

  async function doSwap(target) {
    setSwapBusy(true);
    setSwapMsg(null);
    try {
      await loadModel(target);
      swapGraceUntil.current = Date.now() + SWAP_GRACE_MS;
      setSwapMsg(`Swapping to ${target}…`);
    } catch (e) {
      setSwapMsg(
        e.status ? `Swap rejected: HTTP ${e.status}` : `Could not swap: ${e.message}`
      );
    } finally {
      setSwapBusy(false);
    }
  }

  const caseObj = CASES[settings.caseKey];
  const available = health?.available_models || [];
  const currentModel = health?.model_key;

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-mark">◢◤</span>
        <div>
          <div className="brand-title">vLLM CONSOLE</div>
          <div className="brand-sub">distributed inference telemetry</div>
        </div>
      </div>

      {/* ---- Server status ---- */}
      <section className="panel">
        <h3 className="panel-h">Server</h3>
        <StatusLight
          status={status}
          health={health}
          healthErr={healthErr}
          inGrace={inGrace}
        />
      </section>

      {/* ---- Model swap ---- */}
      {available.length > 0 && status !== "swapping" && (
        <section className="panel">
          <h3 className="panel-h">Model</h3>
          <div className="model-row">
            {available.map((m) => (
              <button
                key={m}
                className={`chip ${m === currentModel ? "chip-on" : ""}`}
                disabled={swapBusy || m === currentModel}
                onClick={() => doSwap(m)}
              >
                {m}
              </button>
            ))}
          </div>
          {swapMsg && <p className="hint warn">{swapMsg}</p>}
        </section>
      )}

      {/* ---- Test case ---- */}
      <section className="panel">
        <h3 className="panel-h">Test case</h3>
        <div className="seg">
          {CASE_KEYS.map((k) => (
            <button
              key={k}
              className={`seg-btn ${settings.caseKey === k ? "seg-on" : ""}`}
              onClick={() => setSettings((s) => ({ ...s, caseKey: k, maxTokens: CASES[k].maxTokens }))}
            >
              {k}
            </button>
          ))}
        </div>
        <p className="case-name">{caseObj.name}</p>
        <p className="hint">{caseObj.description}</p>
      </section>

      {/* ---- Sampling ---- */}
      <section className="panel">
        <h3 className="panel-h">Sampling</h3>
        <Slider label="Temperature" min={0} max={1.5} step={0.05}
          value={settings.temperature}
          onChange={(v) => setSettings((s) => ({ ...s, temperature: v }))} />
        <Slider label="Top-p" min={0} max={1} step={0.05}
          value={settings.topP}
          onChange={(v) => setSettings((s) => ({ ...s, topP: v }))} />
        <NumberField label="Max tokens / request" min={32} max={2048} step={32}
          value={settings.maxTokens}
          onChange={(v) => setSettings((s) => ({ ...s, maxTokens: v }))} />
      </section>

      {/* ---- Telemetry ---- */}
      <section className="panel">
        <h3 className="panel-h">Telemetry</h3>
        <Slider label="Metrics poll (ms)" min={50} max={1000} step={50}
          value={settings.pollMs}
          onChange={(v) => setSettings((s) => ({ ...s, pollMs: v }))} />
        <p className="hint">
          How often to hit /metrics during a batch. 200 ms captures KV-cache
          ramp without adding meaningful server load.
        </p>
      </section>
    </aside>
  );
}

function StatusLight({ status, health, healthErr, inGrace }) {
  if (healthErr && !inGrace) {
    return (
      <div className="status status-bad">
        <span className="dot" /> CANNOT REACH SERVER
        <code className="status-detail">{healthErr}</code>
      </div>
    );
  }
  if (healthErr && inGrace) {
    return (
      <div className="status status-warn">
        <span className="dot pulse" /> LOADING MODEL
        <span className="status-detail">briefly unreachable while the engine loads (~20–30 s is normal)</span>
      </div>
    );
  }
  if (status === "ready") {
    return (
      <div className="status status-ok">
        <span className="dot" /> READY · <code>{health.model_key}</code>
        <span className="status-detail">uptime {Math.round(health.uptime_seconds || 0)} s</span>
      </div>
    );
  }
  if (status === "swapping") {
    return (
      <div className="status status-warn">
        <span className="dot pulse" /> SWAPPING → <code>{health.swap_target}</code>
        <span className="status-detail">elapsed {Math.round(health.swap_elapsed_seconds || 0)} s (typical ~35 s)</span>
      </div>
    );
  }
  if (status === "failed") {
    return (
      <div className="status status-bad">
        <span className="dot" /> FAILED
        <code className="status-detail">{health.swap_error || "unknown"}</code>
      </div>
    );
  }
  return (
    <div className="status status-warn">
      <span className="dot pulse" /> {String(status || "loading").toUpperCase()}
    </div>
  );
}

function Slider({ label, min, max, step, value, onChange }) {
  return (
    <label className="field">
      <span className="field-label">
        {label} <b>{value}</b>
      </span>
      <input type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function NumberField({ label, min, max, step, value, onChange }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <input type="number" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(Number(e.target.value))} className="num" />
    </label>
  );
}
