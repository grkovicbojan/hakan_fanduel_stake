import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Served at /fanduel/ inside the BetBurger tool (sport.weienwong.online). The pages call /fanduel-api/*,
// which that server passes on to this project's server behind its login. In `vite dev`/`preview`, the same
// path goes straight to the local server (BACKEND_PORT).
export default defineConfig(({ mode }) => {
  const envDir = "..";
  const env = loadEnv(mode, envDir, "");
  const backend = `http://127.0.0.1:${Number.parseInt(env.BACKEND_PORT || "4000", 10)}`;
  const dev = {
    host: env.VITE_DEV_HOST || "127.0.0.1",
    port: Number.parseInt(env.VITE_FRONTEND_PORT || "5173", 10),
    strictPort: true,
    proxy: {
      "/fanduel-api": { target: backend, changeOrigin: true, rewrite: (path) => path.replace(/^\/fanduel-api/, "") }
    }
  };
  return { base: "/fanduel/", envDir, plugins: [react()], server: dev, preview: dev };
});
