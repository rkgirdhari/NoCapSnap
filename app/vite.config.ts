import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";

const host = process.env.TAURI_DEV_HOST;
const backend = process.env.CAPSNAP_BACKEND_URL || "http://127.0.0.1:8080";

export default defineConfig({
  plugins: [sveltekit()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || "127.0.0.1",
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    proxy: {
      "^/api(?:/|$)": { target: backend, changeOrigin: false },
      "^/g(?:/|$)": { target: backend, changeOrigin: false },
      "^/privacy$": { target: backend, changeOrigin: false },
    },
    watch: { ignored: ["**/src-tauri/**"] },
  },
});
