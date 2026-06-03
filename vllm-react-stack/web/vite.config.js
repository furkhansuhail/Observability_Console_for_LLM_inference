import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The React dev server. It talks to the Node BFF (default :8787), never to
// the FastAPI server directly. Override the BFF base with VITE_BFF_BASE.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173 },
});
