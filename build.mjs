import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const rootDir = process.cwd();
const distDir = path.join(rootDir, "dist");
fs.mkdirSync(distDir, { recursive: true });

// 1. 打包 MCP Server（Node ESM，外部依赖走本地 node_modules）
await build({
  entryPoints: [path.join(rootDir, "src", "server", "index.ts")],
  outdir: distDir,
  entryNames: "[name]",
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  packages: "external",
  outExtension: { ".js": ".mjs" },
});

fs.renameSync(path.join(distDir, "index.mjs"), path.join(distDir, "server.mjs"));

// 2. 打包前端 UI 并内联为单一自包含 HTML 文档（符合 MCP App CSP 要求）
const uiResult = await build({
  entryPoints: [path.join(rootDir, "src", "ui", "main.ts")],
  bundle: true,
  write: false,
  platform: "browser",
  target: "es2022",
  format: "iife",
  minify: true,
});

const bundledJs = uiResult.outputFiles[0].text;
const templateHtml = fs.readFileSync(path.join(rootDir, "src", "ui", "index.html"), "utf-8");
const safeJs = bundledJs.replace(/<\/script>/gi, "<\\/script>");
const safeScriptTag = `<script>\n${safeJs}\n</script>`;
// 使用回调函数防止 String.prototype.replace 解析打包代码中的 $& / $' / $` 特殊替换符
const finalHtml = templateHtml.replace("<!-- APP_SCRIPT -->", () => safeScriptTag);

if (finalHtml.includes("<!-- APP_SCRIPT -->")) {
  throw new Error("模板占位符 <!-- APP_SCRIPT --> 未被替换");
}

fs.writeFileSync(path.join(distDir, "app.html"), finalHtml, "utf-8");
console.log("Build completed: dist/server.mjs, dist/hook.mjs, dist/app.html");
