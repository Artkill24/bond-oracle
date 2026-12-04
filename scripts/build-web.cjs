// Bundle the frontend into web/dist (static files, servable from anywhere).
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..", "web");
const dist = path.join(root, "dist");
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
for (const f of fs.readdirSync(path.join(root, "public"))) {
  fs.copyFileSync(path.join(root, "public", f), path.join(dist, f));
}

esbuild
  .build({
    entryPoints: [path.join(root, "src", "app.js")],
    bundle: true,
    minify: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    outfile: path.join(dist, "app.js"),
    define: { "process.env.NODE_ENV": '"production"', global: "globalThis" },
    inject: [path.join(__dirname, "buffer-shim.js")],
    external: ["fs", "process", "path", "os", "crypto"],
    logLevel: "info",
  })
  .catch(() => process.exit(1));
