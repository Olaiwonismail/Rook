import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The contract IDs that scripts/deploy-testnet.sh wrote.
const file = new URL("../deployments/testnet.env", import.meta.url);
const ids = Object.fromEntries(
  readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.includes("="))
    .map((line) => line.split("=", 2)),
);

export default defineConfig({
  plugins: [react()],
  define: { __DEPLOYMENT__: JSON.stringify(ids) },
  server: { proxy: { "/relay": "http://localhost:8787" } },
  build: { rollupOptions: { input: ["index.html", "panic/index.html", "take/index.html"] } },
  test: { testTimeout: 180_000 },
});
