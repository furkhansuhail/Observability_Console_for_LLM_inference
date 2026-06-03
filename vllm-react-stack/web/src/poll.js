/**
 * poll.js — Cancellable /metrics polling loop, the JS counterpart to
 * poll_metrics() in inference_client.py.
 *
 * While a batch runs we poll /metrics every `intervalMs` and push snapshots
 * into an array (kept by reference so the caller can read it as it grows).
 * Polling stops when the returned controller's .stop() is called.
 */

import { getMetrics } from "./api.js";

function nowSec() {
  return performance.now() / 1000 + performance.timeOrigin / 1000;
}

/**
 * Start polling. Returns { stop } — call stop() to end the loop.
 * Snapshots are appended to the provided `snapshots` array in place.
 */
export function startMetricsPoll(snapshots, { intervalMs = 200 } = {}) {
  let stopped = false;

  async function loop() {
    while (!stopped) {
      const tickStart = nowSec();
      try {
        const data = await getMetrics();
        const sched = data.scheduler || {};
        if ("num_running_requests" in sched) {
          snapshots.push({
            timestamp: tickStart,
            numRunning: Number(sched.num_running_requests || 0),
            numWaiting: Number(sched.num_waiting_requests || 0),
            gpuCacheUsagePerc: Number(sched.gpu_cache_usage_perc || 0),
            gpuBlocksUsed: sched.gpu_blocks_used ?? null,
            gpuBlocksTotal: sched.gpu_blocks_total ?? null,
            stepCounter: Number(sched.step_counter || 0),
            statsAgeSeconds: sched.stats_age_seconds ?? null,
          });
        }
      } catch {
        // Ignore transient poll errors (e.g. server briefly busy); keep going.
      }
      const elapsed = nowSec() - tickStart;
      const wait = Math.max(0, intervalMs / 1000 - elapsed);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }

  loop();
  return {
    stop() {
      stopped = true;
    },
  };
}
