/**
 * api.js — Browser client for the vLLM dashboard.
 *
 * This is the JavaScript counterpart to the Python `inference_client.py`. It
 * talks to the Node BFF (not the FastAPI server directly), which proxies to
 * the GPU box.
 *
 * The key piece is `streamGenerate`: the server streams tokens as Server-Sent
 * Events over a POST response. The browser's built-in EventSource only does
 * GET, so we read the SSE stream manually with fetch() + a ReadableStream
 * reader and parse the "data: {...}\n\n" frames ourselves. Every relevant
 * timestamp (submit / first byte / first token / each token / complete) is
 * captured so TTFT, inter-token latency, and throughput fall out as derived
 * getters on the result object — mirroring the StreamResult dataclass.
 */

const BFF_BASE = import.meta.env.VITE_BFF_BASE || "http://localhost:8787/api";

// ---- Server probes --------------------------------------------------------

export async function getHealth() {
  const r = await fetch(`${BFF_BASE}/health`);
  if (!r.ok) throw new Error(`health HTTP ${r.status}`);
  return r.json();
}

export async function getMetrics() {
  const r = await fetch(`${BFF_BASE}/metrics`);
  if (!r.ok) throw new Error(`metrics HTTP ${r.status}`);
  return r.json();
}

export async function loadModel(modelKey) {
  const r = await fetch(`${BFF_BASE}/load_model`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model_key: modelKey }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(body.detail || `load_model HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return body;
}

// ---- Derived-metric helpers (mirror StreamResult properties) --------------

export function ttftMs(result) {
  if (result.firstTokenAt == null) return null;
  return (result.firstTokenAt - result.submittedAt) * 1000;
}

export function durationSeconds(result) {
  if (result.completedAt == null) return null;
  return result.completedAt - result.submittedAt;
}

export function throughputTokensPerSec(result) {
  const d = durationSeconds(result);
  if (d == null || d <= 0 || result.totalTokens === 0) return null;
  return result.totalTokens / d;
}

export function interTokenLatenciesMs(result) {
  const t = result.tokens;
  if (t.length < 2) return [];
  const out = [];
  for (let i = 1; i < t.length; i++) {
    out.push((t[i].timestamp - t[i - 1].timestamp) * 1000);
  }
  return out;
}

function newResult(requestId, prompt, caseKey) {
  return {
    requestId,
    prompt,
    case: caseKey,
    submittedAt: 0,
    firstByteAt: null,
    firstTokenAt: null,
    completedAt: null,
    tokens: [], // { timestamp, text, tokenCount }
    text: "",
    totalTokens: 0,
    finishReason: null,
    serverReceivedAt: null,
    modelKey: null,
    attempts: 1,
    attemptErrors: [],
    error: null,
  };
}

// ---- Retry config (mirrors RetryConfig) -----------------------------------
//
// Only the *connection phase* is retried. Once the first byte has arrived we
// surface failures instead of retrying, because the server discards the
// in-flight generation when our connection drops and a fresh attempt would
// silently lose the partial tokens already shown to the user.

const DEFAULT_RETRY = {
  maxAttempts: 3,
  backoffInitial: 0.5,
  backoffFactor: 2.0,
  retryOnStatus: [502, 503, 504],
};

const sleep = (s) => new Promise((res) => setTimeout(res, s * 1000));

// ---- Streaming inference call ---------------------------------------------

/**
 * Submit one prompt and consume the SSE stream end-to-end.
 *
 * @param {object} opts
 * @param {string} opts.prompt
 * @param {string} opts.caseKey
 * @param {number} [opts.maxTokens]
 * @param {number} [opts.temperature]
 * @param {number} [opts.topP]
 * @param {AbortSignal} [opts.signal]    cancels the whole call
 * @param {(r) => void} [opts.onToken]   called on every token with the result
 * @param {object} [opts.retry]
 * @returns {Promise<object>} the accumulated result
 */
export async function streamGenerate({
  prompt,
  caseKey,
  maxTokens = 256,
  temperature = 0.7,
  topP = 0.9,
  signal,
  onToken,
  retry = DEFAULT_RETRY,
}) {
  const rid =
    (crypto.randomUUID && crypto.randomUUID()) ||
    `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const result = newResult(rid, prompt, caseKey);
  const payload = {
    prompt,
    max_tokens: maxTokens,
    temperature,
    top_p: topP,
    request_id: rid,
  };

  result.submittedAt = performance.now() / 1000 + performance.timeOrigin / 1000;

  for (let attempt = 1; attempt <= retry.maxAttempts; attempt++) {
    result.attempts = attempt;
    let attemptErr = null;

    try {
      const resp = await fetch(`${BFF_BASE}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal,
      });

      if (retry.retryOnStatus.includes(resp.status)) {
        const body = (await resp.text().catch(() => "")).slice(0, 200);
        attemptErr = `HTTP ${resp.status}${body ? `: ${body.trim()}` : ""}`;
      } else if (!resp.ok) {
        // Non-retryable HTTP error (e.g. 400). Surface and stop.
        const body = (await resp.text().catch(() => "")).slice(0, 200);
        result.error = `HTTP ${resp.status}${body ? `: ${body.trim()}` : ""}`;
        result.completedAt = nowSec();
        return result;
      } else {
        const terminal = await consumeSSE(resp, result, onToken);
        if (terminal === "done" || terminal === "error") return result;
        if (result.firstByteAt != null) {
          result.error = "stream closed without 'done' or 'error' event";
          result.completedAt = nowSec();
          return result;
        }
        attemptErr = "server closed empty stream";
      }
    } catch (e) {
      if (signal?.aborted) {
        result.error = "cancelled";
        result.completedAt = nowSec();
        return result;
      }
      // A network error after first byte is a mid-stream drop — surface it.
      if (result.firstByteAt != null) {
        result.error = `stream dropped mid-flight: ${e.message}`;
        result.completedAt = nowSec();
        return result;
      }
      attemptErr = `${e.name}: ${e.message}`;
    }

    if (attemptErr != null) {
      result.attemptErrors.push(`attempt ${attempt}: ${attemptErr}`);
    }

    if (attempt < retry.maxAttempts) {
      const backoff = retry.backoffInitial * retry.backoffFactor ** (attempt - 1);
      await sleep(backoff);
    } else {
      result.error = `failed after ${attempt} attempts; last error: ${attemptErr}`;
      result.completedAt = nowSec();
      return result;
    }
  }
  return result;
}

function nowSec() {
  return performance.now() / 1000 + performance.timeOrigin / 1000;
}

/**
 * Drain an SSE response body. Returns 'done' | 'error' | 'closed'.
 *
 * SSE frames are newline-delimited "data: {json}\n\n". Network chunks don't
 * respect those boundaries, so we keep a rolling buffer and split on "\n",
 * processing only complete lines and stashing any partial trailing line.
 */
async function consumeSSE(resp, result, onToken) {
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    if (result.firstByteAt == null) result.firstByteAt = nowSec();
    buffer += decoder.decode(value, { stream: true });

    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data: ")) continue;

      let event;
      try {
        event = JSON.parse(line.slice("data: ".length));
      } catch {
        continue; // partial/garbled frame; skip
      }

      const type = event.type;
      if (type === "metadata") {
        result.serverReceivedAt = event.server_received_at ?? null;
        result.modelKey = event.model_key ?? null;
      } else if (type === "token") {
        const now = nowSec();
        if (result.firstTokenAt == null) result.firstTokenAt = now;
        const text = event.text || "";
        result.text += text;
        result.tokens.push({
          timestamp: now,
          text,
          tokenCount: event.token_count || 0,
        });
        if (onToken) onToken(result);
      } else if (type === "done") {
        result.completedAt = nowSec();
        result.totalTokens = event.total_tokens || 0;
        result.finishReason = event.finish_reason ?? null;
        return "done";
      } else if (type === "error") {
        result.error = event.message || "unknown server error";
        result.completedAt = nowSec();
        return "error";
      }
    }
  }
  return "closed";
}
