/**
 * App.jsx — Top-level layout. Holds shared settings state (case, sampling,
 * telemetry) and the server-ready flag, and composes the sidebar with the
 * single-run view.
 */

import { useState } from "react";
import Sidebar from "./components/Sidebar.jsx";
import SingleRun from "./components/SingleRun.jsx";
import { CASES } from "./cases.js";

export default function App() {
  const [settings, setSettings] = useState({
    caseKey: "A",
    temperature: 0.7,
    topP: 0.9,
    maxTokens: CASES.A.maxTokens,
    pollMs: 200,
  });
  const [serverReady, setServerReady] = useState(false);

  return (
    <div className="app">
      <Sidebar
        settings={settings}
        setSettings={setSettings}
        onReadyChange={setServerReady}
      />
      <main className="main">
        <header className="topbar">
          <h1>Distributed vLLM Inference</h1>
          <p>
            Three prompts fired concurrently over Server-Sent Events · scheduler
            state polled live · output streamed token-by-token.
          </p>
        </header>
        <SingleRun settings={settings} serverReady={serverReady} />
      </main>
    </div>
  );
}
