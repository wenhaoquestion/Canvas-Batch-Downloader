import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "dist");

await rm(dist, { force: true, recursive: true });
await mkdir(dist, { recursive: true });

const common = {
  absWorkingDir: root,
  bundle: true,
  logLevel: "info",
  minify: false,
  sourcemap: true,
  target: ["chrome116", "edge116"],
  treeShaking: true,
  legalComments: "none",
  define: {
    "process.env.NODE_ENV": JSON.stringify(process.env.NODE_ENV ?? "production")
  }
};

await Promise.all([
  esbuild.build({
    ...common,
    entryPoints: ["src/content.ts"],
    outfile: "dist/content.js",
    format: "iife",
    platform: "browser"
  }),
  esbuild.build({
    ...common,
    entryPoints: ["src/background.ts"],
    outfile: "dist/background.js",
    format: "iife",
    platform: "browser"
  })
]);

await copyFile(resolve(root, "manifest.json"), resolve(dist, "manifest.json"));
await copyFile(resolve(root, "src/styles.css"), resolve(dist, "styles.css"));
await mkdir(resolve(dist, "icons"), { recursive: true });
await Promise.all(
  ["icon-16.png", "icon-32.png", "icon-48.png", "icon-128.png"].map((filename) =>
    copyFile(resolve(root, "icons", filename), resolve(dist, "icons", filename))
  )
);
