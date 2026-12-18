// pnpm build: bundles the handheld page into dist/web (no CDN, no network at runtime).
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const out = path.resolve("dist/web");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["web/main.ts"],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  minify: true,
  sourcemap: false,
  outfile: path.join(out, "app.js"),
  logLevel: "warning",
});
for (const f of ["index.html", "style.css"]) fs.copyFileSync(path.join("web", f), path.join(out, f));
const size = fs.statSync(path.join(out, "app.js")).size;
console.log(`built dist/web (app.js ${(size / 1024).toFixed(0)} KiB)`);
