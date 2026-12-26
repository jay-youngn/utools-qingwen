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
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const expected = process.env.PLUGIN_VERSION;
if (expected && expected !== pkg.version)
  throw new Error(
    `PLUGIN_VERSION (${expected}) 与 package.json (${pkg.version}) 不一致`,
  );
console.log(
  `构建检查通过：入口齐全、资源使用相对路径、preload 源码原样保留；版本 ${pkg.version}${expected ? "（已核对）" : "（打包 UPXS 时请保持一致）"}。`,
);
