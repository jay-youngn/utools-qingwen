// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createRequire } from "node:module";
import { StringDecoder } from "node:string_decoder";
import type { GenerationEvent, Protocol } from "../src/types";
const require = createRequire(import.meta.url);
const {
  startRequest,
  probeConnection,
  redact,
} = require("../public/lib/transport.cjs");
const { SSEParser } = require("../public/lib/sse.cjs");
const servers: Server[] = [];
const parameters = {
  temperature: null,
  topP: null,
  maxTokens: null,
  historyLimit: null,
  stream: true,
};
const output = (text: string, status = "completed") => ({
  status,
  output: [{ type: "message", content: [{ type: "output_text", text }] }],
});
const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

async function endpoint(
  handler: (req: IncomingMessage, res: ServerResponse, body: any) => void,
) {
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => handler(req, res, JSON.parse(raw)));
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}/prefix/v1`;
}
function run(baseUrl: string, protocol: Protocol, stream = true, options = {}) {
  const events: GenerationEvent[] = [];
  let resolve: (event: GenerationEvent) => void;
  const done = new Promise<GenerationEvent>((accept) => {
    resolve = accept;
  });
  const handle = startRequest(
    {
      baseUrl,
      protocol,
      models: [{ id: "test-model" }],
      tokenField: "max_completion_tokens",
    },
    "synthetic-secret",
    {
      model: "test-model",
      instructions: "系统",
      messages: [{ role: "user", content: "你好" }],
      parameters: { ...parameters, stream },
    },
    (event: GenerationEvent) => {
      events.push(event);
      if (event.type !== "delta") resolve(event);
    },
    options,
  );
  return { handle, events, done };
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe("SSE 协议解析", () => {
  it("中文逐字节输入、CRLF 分片、多行 data 和注释", () => {
    const events: any[] = [];
    const parser = new SSEParser((event: any) => events.push(event));
    const decoder = new StringDecoder("utf8");
    const buffer = Buffer.from(
      ': heartbeat\r\nevent: message\r\ndata: {"text":\r\ndata: "你好世界"}\r\n\r\n',
    );
    for (const byte of buffer) parser.push(decoder.write(Buffer.from([byte])));
    parser.push(decoder.end(), true);
    expect(events).toEqual([
      { event: "message", data: '{"text":\n"你好世界"}' },
    ]);
    expect(JSON.parse(events[0].data)).toEqual({ text: "你好世界" });
  });
  it("接受 CR 换行和没有尾部空行的完整事件", () => {
    const events: any[] = [];
    const parser = new SSEParser((event: any) => events.push(event));
    parser.push("data: first\r\rdata: second");
    parser.push("", true);
    expect(events.map((event) => event.data)).toEqual(["first", "second"]);
  });
  it("忽略流开头的 UTF-8 BOM，后续内容中的 BOM 不作为字段前缀处理", () => {
    const events: any[] = [];
    const parser = new SSEParser((event: any) => events.push(event));
    parser.push("\uFEFFdata: first\n\n");
    expect(events.map((event) => event.data)).toEqual(["first"]);
    parser.push("data: \uFEFFsecond\n\n");
    expect(events.map((event) => event.data)).toEqual([
      "first",
      "\uFEFFsecond",
    ]);
  });
  it("CR 空行立即结束事件，CRLF 跨分片仍保留多行 data", () => {
    const events: any[] = [];
    const parser = new SSEParser((event: any) => events.push(event));
    parser.push("data: done\r\r");
    expect(events.map((event) => event.data)).toEqual(["done"]);
    parser.push("data: first\r");
    parser.push("\ndata: second\r\n\r");
    parser.push("\n");
    expect(events.map((event) => event.data)).toEqual([
      "done",
      "first\nsecond",
    ]);
  });
});

describe("原生 HTTP 集成", () => {
  it("Chat Completions SSE 以 UTF-8 BOM 开头时保留首段文本", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      const first = Buffer.from(
        sse({ choices: [{ delta: { content: "首段" }, finish_reason: null }] }),
      );
      res.write(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), first]));
      res.end(
        sse({
          choices: [{ delta: { content: "尾段" }, finish_reason: "stop" }],
        }),
      );
    });
    const request = run(url, "chat-completions");
    expect(await request.done).toMatchObject({
      type: "done",
      text: "首段尾段",
      status: "completed",
    });
    expect(request.events.filter((event) => event.type === "delta")).toEqual([
      { type: "delta", text: "首段" },
      { type: "delta", text: "尾段" },
    ]);
  });
  it("CR 换行且完成事件以空行结束、连接保持打开时立即完成", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.flushHeaders();
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: "完成" }, finish_reason: "stop" }],
        })}\r\r`,
      );
    });
    expect(
      await run(url, "chat-completions", true, { timeoutMs: 300 }).done,
    ).toMatchObject({
      type: "done",
      text: "完成",
      status: "completed",
    });
  });
  it("连接测试的中文错误跨字节分块时不会乱码", async () => {
    const url = await endpoint((_req, res) => {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      const payload = Buffer.from(
        JSON.stringify({ error: { message: "参数无效：请检查模型名称" } }),
        "utf8",
      );
      const marker = payload.indexOf(Buffer.from("参"));
      res.write(payload.subarray(0, marker + 1));
      setTimeout(() => res.end(payload.subarray(marker + 1)), 10);
    });
    const result = await probeConnection(
      {
        baseUrl: url,
        protocol: "responses",
        models: [{ id: "test-model" }],
      },
      "synthetic-secret",
      "test-model",
      { timeoutMs: 2000 },
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain("参数无效：请检查模型名称");
    expect(result.message).not.toContain("\uFFFD");
  });
  it.each(["responses", "chat-completions"] as const)(
    "%s 非流式请求和返回",
    async (protocol) => {
      let captured: any;
      const url = await endpoint((req, res, body) => {
        captured = { url: req.url, body, auth: req.headers.authorization };
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify(
            protocol === "responses"
              ? output("完整回复")
              : {
                  choices: [
                    { message: { content: "完整回复" }, finish_reason: "stop" },
                  ],
                },
          ),
        );
      });
      expect(await run(url, protocol, false).done).toMatchObject({
        type: "done",
        text: "完整回复",
        status: "completed",
      });
      expect(captured.url).toBe(
        `/prefix/v1/${protocol === "responses" ? "responses" : "chat/completions"}`,
      );
      expect(captured.auth).toBe("Bearer synthetic-secret");
      expect(captured.body.stream).toBe(false);
      expect(captured.body.temperature).toBeUndefined();
    },
  );
  it.each([
    ["responses", "text/event-stream"],
    ["chat-completions", "text/event-stream"],
    ["responses", "Text/Event-Stream; charset=utf-8"],
    ["chat-completions", "TEXT/EVENT-STREAM ; charset=UTF-8"],
  ] as const)(
    "%s 识别 %s，流式文本不会重复拼接终态",
    async (protocol, contentType) => {
      const url = await endpoint((_req, res) => {
        res.setHeader("Content-Type", contentType);
        if (protocol === "responses") {
          res.write(sse({ type: "response.output_text.delta", delta: "你好" }));
          res.end(
            sse({ type: "response.completed", response: output("你好") }),
          );
        } else {
          res.write(
            sse({
              choices: [{ delta: { content: "你好" }, finish_reason: null }],
            }),
          );
          res.end(
            sse({ choices: [{ delta: {}, finish_reason: "stop" }] }) +
              "data: [DONE]\n\n",
          );
        }
      });
      const request = run(url, protocol);
      expect(await request.done).toMatchObject({
        type: "done",
        text: "你好",
        status: "completed",
      });
      expect(request.events.filter((event) => event.type === "delta")).toEqual([
        { type: "delta", text: "你好" },
      ]);
    },
  );
  it("Content-Type 参数内的 text/event-stream 不改变 JSON 解析", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader(
        "Content-Type",
        'application/json; note="text/event-stream"',
      );
      res.end(JSON.stringify(output("普通回复")));
    });
    expect(await run(url, "responses").done).toMatchObject({
      type: "done",
      text: "普通回复",
    });
  });
  it("Responses 输出截断保留文本及原因", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.end(
        sse({
          type: "response.incomplete",
          response: {
            ...output("部分输出", "incomplete"),
            incomplete_details: { reason: "max_output_tokens" },
          },
        }),
      );
    });
    expect(await run(url, "responses").done).toMatchObject({
      type: "done",
      status: "incomplete",
      text: "部分输出",
      reason: "max_output_tokens",
    });
  });
  it("Chat Token 截断被识别为未完成", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.end(
        sse({
          choices: [{ delta: { content: "部分" }, finish_reason: "length" }],
        }),
      );
    });
    expect(await run(url, "chat-completions").done).toMatchObject({
      status: "incomplete",
      text: "部分",
    });
  });
  it("支持拒绝文本而不把空 content 当成解析失败", async () => {
    const url = await endpoint((_req, res) => {
      res.end(
        JSON.stringify({
          status: "completed",
          output: [
            {
              type: "message",
              content: [{ type: "refusal", refusal: "无法提供该内容" }],
            },
          ],
        }),
      );
    });
    expect(await run(url, "responses", false).done).toMatchObject({
      type: "done",
      text: "无法提供该内容",
      status: "refused",
    });
  });
  it("缺失完成事件的正常 EOF 仍判定失败", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.end(sse({ type: "response.output_text.delta", delta: "未完成" }));
    });
    const request = run(url, "responses");
    expect(await request.done).toMatchObject({
      type: "error",
      error: { code: "unexpected_eof" },
    });
    expect(request.events[0]).toEqual({ type: "delta", text: "未完成" });
  });
  it("连接中途被断开时立即判定 unexpected_eof 并保留已收到文本", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.flushHeaders();
      res.write(sse({ type: "response.output_text.delta", delta: "半句" }));
      setTimeout(() => res.socket?.destroy(), 10);
    });
    const request = run(url, "responses");
    expect(await request.done).toMatchObject({
      type: "error",
      error: { code: "unexpected_eof" },
    });
    expect(request.events[0]).toEqual({ type: "delta", text: "半句" });
  });
  it.each([401, 403, 404, 429, 400])(
    "HTTP %s 错误可见且密钥被遮罩",
    async (status) => {
      const url = await endpoint((_req, res) => {
        res.statusCode = status;
        res.end(
          JSON.stringify({
            error: { message: "rejected synthetic-secret Bearer abc-123" },
          }),
        );
      });
      const result = await run(url, "responses").done;
      expect(result).toMatchObject({
        type: "error",
        error: { code: `http_${status}` },
      });
      expect(JSON.stringify(result)).not.toContain("synthetic-secret");
      expect(JSON.stringify(result)).not.toContain("abc-123");
    },
  );
  it("流中的供应商失败只发一个终态", async () => {
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.end(
        sse({
          type: "response.failed",
          response: { error: { message: "模型不可用" } },
        }),
      );
    });
    const request = run(url, "responses");
    expect(await request.done).toMatchObject({
      type: "error",
      error: { message: "模型不可用" },
    });
    expect(request.events.filter((e) => e.type !== "delta")).toHaveLength(1);
  });
  it("取消会关闭底层连接，且不产生第二个终态", async () => {
    let closed: () => void;
    const connectionClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    let started: () => void;
    const responseStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const url = await endpoint((_req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.write(": connected\n\n");
      res.on("close", () => closed());
      started();
    });
    const request = run(url, "responses");
    await responseStarted;
    request.handle.cancel();
    await connectionClosed;
    expect(await request.done).toEqual({ type: "cancelled" });
    expect(request.events.filter((e) => e.type !== "delta")).toHaveLength(1);
  });
  it("超时覆盖等待首字节", async () => {
    const url = await endpoint(() => {});
    expect(
      await run(url, "responses", true, { timeoutMs: 35 }).done,
    ).toMatchObject({ type: "error", error: { code: "timeout" } });
  });
  it.each(["responses", "chat-completions"] as const)(
    "%s 回复文本后的 SSE 心跳不能让缺失完成事件的请求永久生成",
    async (protocol) => {
      const url = await endpoint((_req, res) => {
        res.setHeader("Content-Type", "text/event-stream");
        res.write(
          sse(
            protocol === "responses"
              ? { type: "response.output_text.delta", delta: "已输出文本" }
              : {
                  choices: [
                    { delta: { content: "已输出文本" }, finish_reason: null },
                  ],
                },
          ),
        );
        const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 5);
        const end = setTimeout(() => res.end(), 250);
        res.on("close", () => {
          clearInterval(heartbeat);
          clearTimeout(end);
        });
      });
      const request = run(url, protocol, true, { timeoutMs: 40 });
      expect(await request.done).toMatchObject({
        type: "error",
        error: { code: "timeout" },
      });
      expect(request.events[0]).toEqual({ type: "delta", text: "已输出文本" });
      expect(
        request.events.filter((event) => event.type !== "delta"),
      ).toHaveLength(1);
    },
  );
  it.each(["responses", "chat-completions"] as const)(
    "%s 持续有效增量会延长等待，完成事件立即结束尚未关闭的连接",
    async (protocol) => {
      const url = await endpoint((_req, res) => {
        res.setHeader("Content-Type", "text/event-stream");
        let count = 0;
        const progress = setInterval(() => {
          count++;
          res.write(
            sse(
              protocol === "responses"
                ? { type: "response.output_text.delta", delta: "文" }
                : {
                    choices: [
                      { delta: { content: "文" }, finish_reason: null },
                    ],
                  },
            ),
          );
          if (count === 6) {
            clearInterval(progress);
            res.write(
              sse(
                protocol === "responses"
                  ? {
                      type: "response.completed",
                      response: output("文".repeat(count)),
                    }
                  : { choices: [{ delta: {}, finish_reason: "stop" }] },
              ),
            );
          }
        }, 20);
        res.on("close", () => clearInterval(progress));
      });
      expect(
        await run(url, protocol, true, { timeoutMs: 80 }).done,
      ).toMatchObject({
        type: "done",
        text: "文".repeat(6),
        status: "completed",
      });
    },
  );
  it("无效 JSON 与不支持的工具调用提供错误", async () => {
    const url = await endpoint((_req, res) => {
      res.end("<html>bad gateway</html>");
    });
    expect(await run(url, "responses", false).done).toMatchObject({
      type: "error",
      error: { code: "invalid_response" },
    });
    const tools = await endpoint((_req, res) => {
      res.end(
        JSON.stringify({
          choices: [
            { message: { content: null }, finish_reason: "tool_calls" },
          ],
        }),
      );
    });
    expect(await run(tools, "chat-completions", false).done).toMatchObject({
      type: "error",
    });
  });
  it("超出响应容量时取消请求", async () => {
    const url = await endpoint((_req, res) => res.end("x".repeat(1000)));
    expect(
      await run(url, "responses", false, { maxBytes: 20 }).done,
    ).toMatchObject({ type: "error", error: { code: "response_too_large" } });
  });
  it("连接测试只发送最小非流式请求并识别成功", async () => {
    let captured: any;
    const url = await endpoint((req, res, body) => {
      captured = {
        path: req.url,
        authorization: req.headers.authorization,
        body,
      };
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify(
          req.url!.endsWith("/responses")
            ? {
                status: "incomplete",
                incomplete_details: { reason: "max_output_tokens" },
                output: [],
              }
            : {
                choices: [
                  { message: { content: "" }, finish_reason: "length" },
                ],
              },
        ),
      );
    });
    const provider = {
      baseUrl: url,
      protocol: "responses",
      models: [{ id: "test-model" }],
      tokenField: "max_completion_tokens",
    };
    expect(
      await probeConnection(provider, "synthetic-secret", "test-model", {
        timeoutMs: 2000,
      }),
    ).toEqual({ ok: true, message: "连接成功" });
    expect(captured.authorization).toBe("Bearer synthetic-secret");
    expect(captured.path).toBe("/prefix/v1/responses");
    expect(captured.body).toMatchObject({
      model: "test-model",
      stream: false,
      max_output_tokens: 16,
      instructions: "",
      store: false,
    });
    expect(captured.body.input).toEqual([{ role: "user", content: "ping" }]);
    const chat = await probeConnection(
      { ...provider, protocol: "chat-completions" },
      "",
      "test-model",
      { timeoutMs: 2000 },
    );
    expect(chat).toEqual({ ok: true, message: "连接成功" });
    expect(captured.authorization).toBeUndefined();
    expect(captured.body).toMatchObject({
      max_completion_tokens: 1,
      stream: false,
    });
    expect(captured.body.messages).toEqual([{ role: "user", content: "ping" }]);
    const missing = await probeConnection(provider, "", "other-model", {
      timeoutMs: 2000,
    });
    expect(missing.ok).toBe(false);
    expect(missing.message).toContain("所选模型不存在");
  });
  it("连接测试返回可读的 HTTP 错误并隐藏密钥", async () => {
    const url = await endpoint((_req, res) => {
      res.statusCode = 401;
      res.end(
        JSON.stringify({
          error: {
            message: "Incorrect API key provided: synthetic-secret",
          },
        }),
      );
    });
    const result = await probeConnection(
      {
        baseUrl: url,
        protocol: "responses",
        models: [{ id: "test-model" }],
      },
      "synthetic-secret",
      "test-model",
      { timeoutMs: 2000 },
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain("认证失败");
    expect(result.message).toContain("[已隐藏密钥]");
    expect(result.message).not.toContain("synthetic-secret");
  });
  it("短密钥不破坏错误文本，长密钥和 Bearer 凭证仍被遮罩", () => {
    expect(redact("invalid api key", "key")).toBe("invalid api key");
    expect(redact("denied: synthetic-secret", "synthetic-secret")).toBe(
      "denied: [已隐藏密钥]",
    );
    expect(redact("Bearer abc-123", "abc-123")).toBe("Bearer [已隐藏密钥]");
  });
});
