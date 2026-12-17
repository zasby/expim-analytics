import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Обычный режим: дашборд ходит в API (apps/api) через прокси /api.
 * Демо-режим (VITE_DEMO=1, сборка для GitHub Pages): API и Postgres работают в браузере на PGlite.
 */
export default defineConfig(({ mode }) => {
  const demo = process.env.VITE_DEMO === "1" || mode === "demo";
  return {
    plugins: [react()],
    base: process.env.VITE_BASE ?? "/",
    resolve: {
      alias: [
        // текст отчётного SQL в браузере встраивается сборщиком, без node:fs
        {
          find: /^\.\/reportSql\.js$/,
          replacement: fileURLToPath(new URL("../../packages/core/src/pnl/reportSql.browser.ts", import.meta.url)),
        },
      ],
    },
    define: { "import.meta.env.VITE_DEMO": JSON.stringify(demo ? "1" : "") },
    optimizeDeps: { exclude: ["@electric-sql/pglite"] },
    server: {
      port: 5173,
      proxy: { "/api": `http://127.0.0.1:${process.env.API_PORT ?? 3001}` },
    },
  };
});
