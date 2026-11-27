import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const rawArgs = process.argv.slice(2);
const demoFlag = rawArgs.includes("--demo");
const extraArgs = rawArgs.filter((a) => a !== "--demo");

// Load local env files if present (earlier values are overridden by later ones).
const candidates = [
  resolve("..", ".env"),
  resolve("..", ".env.local"),
  resolve(".env"),
  resolve(".env.local"),
  resolve(".dev.vars"),
];

const envFiles = candidates.filter((p) => existsSync(p));
const wranglerArgs = ["exec", "wrangler", "dev", "--infer-origin-from-routes=false"];

for (const file of envFiles) {
  wranglerArgs.push("--env-file", file);
}
if (demoFlag) {
  wranglerArgs.push("--var", "LOCAL_DEMO:1");
}
wranglerArgs.push(...extraArgs);

if (envFiles.length) {
  console.log("[dev] Loading local env:", envFiles.map((f) => f.replace(resolve(".."), "").replace(/^[\\/]/, "")).join(", "));
}
if (demoFlag) {
  console.log("[dev] LOCAL_DEMO=1 enabled");
}

const child = spawn("pnpm", wranglerArgs, {
  stdio: "inherit",
  shell: process.platform === "win32",
});
child.on("exit", (code) => process.exit(code ?? 0));
