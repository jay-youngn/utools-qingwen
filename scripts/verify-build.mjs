import { readFile, readdir, access } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";

const manifest = JSON.parse(await readFile("dist/plugin.json", "utf8"));
const primaryFeatures = manifest.features.filter(
  (feature) => feature.code === "qingwen",
);
assert.equal(primaryFeatures.length, 1, "ordinary entry must remain unique");
assert.deepEqual(primaryFeatures[0].cmds, [
  "轻问",
  "AI 聊天",
  "模型对话",
  "AI 对话",
]);
const newChatFeatures = manifest.features.filter(
  (feature) => feature.code === "qingwen-new-chat",
);
assert.equal(newChatFeatures.length, 1, "new-chat entry must remain unique");
assert.deepEqual(newChatFeatures[0].cmds, ["轻问 新聊天"]);
assert.equal(
  manifest.features
    .flatMap((feature) => feature.cmds)
    .filter((command) => command === "轻问 新聊天").length,
  1,
  "new-chat command must only match its dedicated entry",
);
for (const file of [manifest.main, manifest.logo, manifest.preload])
  await access(join("dist", file));
// uTools requires preload and its dependencies to remain readable, unbundled source.
for (const file of [
  "preload.js",
  "plugin.json",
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
  `构建检查通过：普通与新建聊天入口齐全、资源使用相对路径、preload 源码原样保留；版本 ${pkg.version}${expected ? "（已核对）" : "（打包 UPXS 时请保持一致）"}。`,
);
