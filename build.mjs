import { build } from "esbuild";

await build({
  entryPoints: ["src/worker.js"],
  outfile: "dist/server/index.js",
  bundle: true,
  format: "esm",
  target: "es2022",
  loader: { ".html": "text", ".css": "text", ".txt": "text" },
});
