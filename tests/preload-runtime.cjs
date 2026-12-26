"use strict";

// This suite deliberately runs without Vitest so the same file can run on Node 16.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const https = require("node:https");
const vm = require("node:vm");
const { URL: NodeURL } = require("node:url");
const { JSDOM } = require("jsdom");

const browser = new JSDOM("");
const modules = new Map();
function loadPreloadModule(filename) {
  const absolute = path.resolve(__dirname, "../public/lib", filename);
  if (modules.has(absolute)) return modules.get(absolute).exports;
  const module = { exports: {} };
  modules.set(absolute, module);
  vm.runInNewContext(
    fs.readFileSync(absolute, "utf8"),
    {
      module,
      exports: module.exports,
      require: (specifier) =>
        specifier.startsWith(".")
          ? loadPreloadModule(path.resolve(path.dirname(absolute), specifier))
          : require(specifier),
      // In Electron preload, the browser's global URL is not a node:url instance.
      URL: browser.window.URL,
      Buffer,
      queueMicrotask,
      setTimeout,
      clearTimeout,
    },
    { filename: absolute },
  );
  return module.exports;
}

async function verify() {
  assert.equal(
    new browser.window.URL("https://example.com") instanceof NodeURL,
    false,
  );
  const { getEndpoint } = loadPreloadModule("protocol.cjs");
  const { startRequest, probeConnection } = loadPreloadModule("transport.cjs");

  for (const scheme of ["http", "https"]) {
    const url = getEndpoint(`${scheme}://127.0.0.1:1/v1`, "responses");
    // Node 16 throws the reported listener/Object error here for a browser URL.
    const request = (scheme === "https" ? https : http).request(
      url,
      { method: "POST" },
      () => {},
    );
    request.on("error", () => {});
    request.destroy();
    assert(
      url instanceof NodeURL,
      "preload must return a native Node URL even with browser globals",
    );
  }

  let captured;
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      const body = JSON.parse(raw);
      captured = { path: request.url, method: request.method, body };
      const isResponses = request.url.endsWith("/responses");
      const result = isResponses
        ? {
            status: "completed",
            output: [
              {
                type: "message",
                content: [{ type: "output_text", text: "兼容验证成功" }],
              },
            ],
          }
        : {
            choices: [
              { message: { content: "兼容验证成功" }, finish_reason: "stop" },
            ],
          };
      if (body.stream) {
        response.setHeader("Content-Type", "text/event-stream");
        const events = isResponses
          ? [
              { type: "response.output_text.delta", delta: "兼容验证成功" },
              { type: "response.completed", response: result },
            ]
          : [
              {
                choices: [
                  { delta: { content: "兼容验证成功" }, finish_reason: null },
                ],
              },
              { choices: [{ delta: {}, finish_reason: "stop" }] },
            ];
        response.end(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        );
      } else {
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify(result));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    for (const protocol of ["responses", "chat-completions"]) {
      for (const stream of [true, false]) {
        const events = [];
        const result = await new Promise((resolve) => {
          startRequest(
            {
              baseUrl: `http://127.0.0.1:${server.address().port}/gateway/v1`,
              protocol,
              models: [{ id: "test-model" }],
            },
            "",
            {
              model: "test-model",
              instructions: "测试系统提示词",
              messages: [{ role: "user", content: "测试" }],
              parameters: {
                temperature: null,
                topP: null,
                maxTokens: null,
                historyLimit: null,
                stream,
              },
            },
            (event) => {
              events.push(event);
              if (event.type !== "delta") resolve(event);
            },
            { timeoutMs: 3000 },
          );
        });
        assert.equal(result.type, "done", result.error?.message);
        assert.equal(result.status, "completed");
        assert.equal(result.text, "兼容验证成功");
        assert.equal(
          events.filter((event) => event.type === "delta").length,
          stream ? 1 : 0,
        );
        assert.equal(captured.method, "POST");
        assert.equal(
          captured.path,
          `/gateway/v1/${protocol === "responses" ? "responses" : "chat/completions"}`,
        );
        assert.equal(captured.body.model, "test-model");
        assert.equal(captured.body.stream, stream);
      }
      const probed = await probeConnection(
        {
          baseUrl: `http://127.0.0.1:${server.address().port}/gateway/v1`,
          protocol,
          models: [{ id: "test-model" }],
        },
        "",
        "test-model",
        { timeoutMs: 3000 },
      );
      assert.equal(probed.ok, true, probed.message);
      assert.equal(probed.message, "连接成功");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  console.log(
    `preload 兼容验证通过（Node ${process.versions.node}）：浏览器全局 URL、HTTP/HTTPS 请求构造、双协议流式/非流式真实 HTTP 请求与连接探测。`,
  );
}

verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => browser.window.close());
