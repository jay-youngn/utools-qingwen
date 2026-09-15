import { readFile, readdir, access } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
for (const file of [manifest.main, manifest.logo, manifest.preload])
  await access(join("dist", file));
// uTools requires preload and its dependencies to remain readable, unbundled source.
for (const file of [
  "preload.js",
  "package.json",
  ...(await readdir("public/lib")).map((name) => `lib/${name}`),
]) {
  assert.deepEqual(
    await readFile(`dist/${file}`),
    await readFile(`public/${file}`),
    `${file} must be copied verbatim`,
  );
}
const html = await readFile("dist/index.html", "utf8");
assert(
  !html.includes('src="/assets/'),
  "file:// assets must use relative paths",
);
assert.equal(
  JSON.parse(await readFile("dist/package.json", "utf8")).type,
  "commonjs",
);
console.log("构建检查通过：入口齐全、资源使用相对路径、preload 源码原样保留。");
