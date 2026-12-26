// The app for the Windows suite, built the way it ships (one bundle, no development code) into a folder of its own in the
// system's temp folder, and served from there. `node e2e/windows/serve.mjs 1455` keeps one running; restart it after a change.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build, preview } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));

export async function serve(port = 0) {
  const outDir = path.join(os.tmpdir(), `fileporter-windows-suite-${process.pid}`), configFile = path.join(root, "vite.config.ts");
  await build({ root, configFile, logLevel: "error", build: { outDir, emptyOutDir: true } });
  const server = await preview({ root, configFile, logLevel: "error", build: { outDir }, preview: { port: port || 1455, strictPort: !!port, host: "localhost" } });
  return { base: server.resolvedUrls.local[0].replace(/\/$/, ""), close: () => server.close() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const { base } = await serve(Number(process.argv[2]) || 1455);
  console.log(base);
}
