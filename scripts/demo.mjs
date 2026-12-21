import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { parseEnv } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { createServer } from "node:net";

const base = "http://127.0.0.1:8787";
if (!existsSync(".dev.vars")) copyFileSync(".dev.vars.example", ".dev.vars");
const { INGEST_TOKEN } = parseEnv(readFileSync(".dev.vars", "utf8"));
if (!INGEST_TOKEN) throw new Error("Set a local INGEST_TOKEN in .dev.vars first.");

// Never seed a different process already listening on the demo port.
const probe = createServer();
probe.listen(8787, "127.0.0.1");
await once(probe, "listening");
probe.close();
const wrangler = "node_modules/wrangler/bin/wrangler.js";
execFileSync(process.execPath, [wrangler, "d1", "migrations", "apply", "DB", "--local", "--force"], {stdio: "inherit"});
const child = spawn(process.execPath, [wrangler, "dev", "--ip", "127.0.0.1", "--port", "8787"], {stdio: "inherit"});
const finished = once(child, "exit");
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
try {
  for (let i = 0; ; i++) {
    if (i >= 120 || child.exitCode !== null) throw new Error("Demo server did not start.");
    const health = await fetch(base + "/api/health", {redirect: "error"}).catch(() => null);
    if (health?.ok && (await health.json()).ok) break;
    await delay(250);
  }
  const digest = JSON.parse(readFileSync("examples/digest.example.json", "utf8"));
  digest.generated_at = new Date().toISOString();
  digest.date = digest.generated_at.slice(0, 10);
  const response = await fetch(base + "/api/digests", {
    method: "POST", redirect: "error",
    headers: {authorization: "Bearer " + INGEST_TOKEN, "content-type": "application/json"},
    body: JSON.stringify(digest),
  });
  if (!response.ok) throw new Error("Could not seed the demo (HTTP " + response.status + ").");
  console.log("Fullstop Digest\n" + base + "\n" + base + "/prompt\nPress Ctrl+C to stop.");
  const [code] = await finished;
  process.exitCode = code ?? 0;
} finally {
  if (child.exitCode === null) child.kill();
}
