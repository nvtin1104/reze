import { defineConfig } from "vite";
import preact from "@preact/preset-vite";
import tailwindcss from "@tailwindcss/vite";

// Builds the SPA to ../dist, which the Worker serves via [assets] (wrangler.toml).
export default defineConfig({
  root: "web",
  plugins: [preact(), tailwindcss()],
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/chart.js")) return "vendor-charts";
          if (id.includes("/src/life/") || id.includes("/src/today/")) return "life-workspace";
        },
      },
    },
  },
  server: { proxy: { "/api": "http://localhost:8787" } },
});
