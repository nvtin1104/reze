// Runs tests/*.test.ts with node:test. Vite (already a dev dependency) compiles the Worker's TypeScript.
// One process per file: node:test ends the run before a second file loaded later could register its tests.
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

const file = process.argv[2];
if (!file) {
  const files = readdirSync("tests").filter((n) => n.endsWith(".test.ts"));
  const failed = files.filter((f) => {
    console.log(`\n== ${f}`);
    return spawnSync(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), f], { stdio: "inherit" }).status !== 0;
  });
  console.log(failed.length ? `\nFAILED: ${failed.join(", ")}` : `\nAll ${files.length} test files passed`);
  process.exit(failed.length || !files.length ? 1 : 0);
}

const { createServer } = await import("vite");
const server = await createServer({
  configFile: false, root: process.cwd(), appType: "custom", logLevel: "error",
  server: { middlewareMode: true, hmr: false, ws: false, watch: null }, optimizeDeps: { noDiscovery: true },
});
after(() => server.close());
await server.ssrLoadModule(`/tests/${file}`);
