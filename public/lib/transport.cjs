"use strict";

const http = require("node:http");
const https = require("node:https");
const { StringDecoder } = require("node:string_decoder");
const { SSEParser } = require("./sse.cjs");
const {
  buildRequest,
  parseJSONResponse,
  responseText,
} = require("./protocol.cjs");

function redact(value, apiKey) {
  let text = String(value || "未知错误");
  // Short keys (e.g. "key") would replace ordinary words inside error messages.
  if (apiKey && apiKey.length >= 6)
    text = text.split(apiKey).join("[已隐藏密钥]");
  return text
    .replace(/Bearer\s+[^\s"'<]+/gi, "Bearer [已隐藏密钥]")
    .slice(0, 1500);
}

function httpErrorMessage(statusCode, detail, parameterHint = true) {
  const labels = {
    401: "认证失败，请检查 API Key",
    403: "访问被拒绝，请检查模型权限",
    404: "接口或模型不存在，请检查根地址与协议",
    429: "请求被限流，请稍后重试",
  };
  const label = labels[statusCode] || `请求失败（HTTP ${statusCode}）`;
  const hint =
    parameterHint && statusCode === 400
      ? "；若错误涉及自定义参数，请关闭该参数后重试"
      : "";
  return `${label}：${detail}${hint}`;
}

// A tiny non-streaming request used by the "测试连接" button. It proves the
// base URL, protocol, key and model are accepted without generating a reply.
function probeConnection(provider, apiKey, model, options = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let request;
    let response;
    let timer;
    const timeoutMs = options.timeoutMs || 20000;
    const limit = options.maxBytes || 1024 * 1024;
    function finish(result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      response?.destroy();
      request?.destroy();
      resolve(result);
    }
    function fail(message) {
      finish({ ok: false, message: redact(message, apiKey) });
    }
    let url;
    let body;
    try {
      // Responses requires at least 16 output tokens; Chat Completions accepts 1.
      const probe = {
        model,
        instructions: "",
        messages: [{ role: "user", content: "ping" }],
        parameters: {
          temperature: null,
          topP: null,
          maxTokens: provider.protocol === "responses" ? 16 : 1,
          stream: false,
          historyLimit: null,
        },
      };
      ({ url, body } = buildRequest(provider, probe));
    } catch (error) {
      fail(error.message);
      return;
    }
    const payload = JSON.stringify(body);
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "Content-Length": Buffer.byteLength(payload),
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    timer = setTimeout(
      () =>
        fail(
          `连接超时：${Math.round(timeoutMs / 1000)} 秒内未响应，请检查网络与根地址`,
        ),
      timeoutMs,
    );
    request = (url.protocol === "https:" ? https : http).request(
      url,
      { method: "POST", headers },
      (incoming) => {
        response = incoming;
        const decoder = new StringDecoder("utf8");
        let raw = "";
        let received = 0;
        incoming.on("data", (chunk) => {
          if (settled) return;
          received += chunk.length;
          if (received > limit) return fail("响应内容过大，请检查根地址");
          raw += decoder.write(chunk);
        });
        incoming.on("end", () => {
          if (settled) return;
          raw += decoder.end();
          const status = incoming.statusCode;
          if (status < 200 || status >= 300) {
            let detail = raw;
            try {
              const errorBody = JSON.parse(raw);
              detail = errorBody.error?.message || errorBody.message || raw;
            } catch (_) {
              /* Non-JSON gateway errors are still useful. */
            }
            return fail(httpErrorMessage(status, detail, false));
          }
          try {
            parseJSONResponse(provider.protocol, JSON.parse(raw));
            finish({ ok: true, message: "连接成功" });
          } catch (error) {
            fail(`响应解析失败：${error.message}`);
          }
        });
        incoming.on("aborted", () => fail("连接中断，请检查网络后重试"));
        incoming.on("close", () => {
          if (settled || incoming.complete) return;
          fail("连接中断，请检查网络后重试");
        });
        incoming.on("error", (error) => fail(`网络错误：${error.message}`));
      },
    );
    request.on("error", (error) => fail(`网络错误：${error.message}`));
    request.end(payload);
  });
}

function startRequest(provider, apiKey, input, onEvent, options = {}) {
  let settled = false;
  let request;
  let response;
  let timer;
  let text = "";
  let refused = false;
  const timeoutMs = options.timeoutMs || 90000;
  const limit = options.maxBytes || 16 * 1024 * 1024;

  function finish(event) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    response?.destroy();
    request?.destroy();
    onEvent(event);
  }
  function fail(code, message) {
    finish({
      type: "error",
      error: { code, message: redact(message, apiKey) },
    });
  }
  function watchdog() {
    clearTimeout(timer);
    timer = setTimeout(
      () =>
        fail(
          "timeout",
          "请求超时：90 秒内未收到有效响应进展，已有文本已保留；请重试或检查服务地址",
        ),
      timeoutMs,
    );
  }
  function delta(value) {
    if (settled || !value) return;
    if (typeof value !== "string") throw new Error("文本增量格式无效");
    text += value;
    onEvent({ type: "delta", text: value });
  }
  function complete(result) {
    const fullText = result.text || text;
    if (!fullText && result.status === "completed")
      return fail(
        "empty_response",
        "模型未返回文本，请检查模型能力或增加最大 Token 数",
      );
    finish({
      type: "done",
      text: fullText,
      status: result.status,
      reason: result.reason,
    });
  }
  function streamEvent(event) {
    if (settled) return;
    if (
      provider.protocol === "chat-completions" &&
      event.data.trim() === "[DONE]"
    ) {
      complete({ text, status: refused ? "refused" : "completed" });
      return;
    }
    const data = JSON.parse(event.data);
    const type = data.type || event.event;
    if (data.error || type === "error" || type === "response.failed") {
      fail(
        "provider_error",
        data.error?.message ||
          data.response?.error?.message ||
          data.message ||
          "供应商生成失败",
      );
      return;
    }
    if (provider.protocol === "responses") {
      if (typeof type === "string" && type.startsWith("response.")) watchdog();
      if (type === "response.output_text.delta") delta(data.delta);
      if (type === "response.refusal.delta") {
        refused = true;
        delta(data.delta);
      }
      if (type === "response.completed" || type === "response.incomplete") {
        const result = responseText(data.response || {});
        complete({
          text: result.text || text,
          status:
            result.refused || refused
              ? "refused"
              : type === "response.incomplete"
                ? "incomplete"
                : "completed",
          reason: data.response?.incomplete_details?.reason,
        });
      }
    } else {
      const choice = data.choices?.[0];
      if (!choice) return;
      watchdog();
      delta(choice.delta?.content);
      if (choice.delta?.refusal) {
        refused = true;
        delta(choice.delta.refusal);
      }
      if (choice.finish_reason) {
        if (["tool_calls", "function_call"].includes(choice.finish_reason))
          return fail(
            "unsupported_tools",
            "模型请求了工具调用，当前助手仅支持文本聊天",
          );
        if (
          !["stop", "length", "content_filter"].includes(choice.finish_reason)
        )
          return fail(
            "invalid_response",
            `未知结束状态：${choice.finish_reason}`,
          );
        complete({
          text,
          status:
            refused || choice.finish_reason === "content_filter"
              ? "refused"
              : choice.finish_reason === "length"
                ? "incomplete"
                : "completed",
          reason: choice.finish_reason,
        });
      }
    }
  }

  // Defer validation errors too, so callers can register the request before its first event.
  queueMicrotask(() => {
    if (settled) return;
    try {
      const { url, body } = buildRequest(provider, input);
      const payload = JSON.stringify(body);
      const headers = {
        "Content-Type": "application/json",
        Accept: body.stream ? "text/event-stream" : "application/json",
        "Content-Length": Buffer.byteLength(payload),
      };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      watchdog();
      request = (url.protocol === "https:" ? https : http).request(
        url,
        { method: "POST", headers },
        (incoming) => {
          response = incoming;
          const decoder = new StringDecoder("utf8");
          const parser = new SSEParser(streamEvent);
          const ok = incoming.statusCode >= 200 && incoming.statusCode < 300;
          const isSSE =
            ok &&
            body.stream &&
            String(incoming.headers["content-type"])
              .split(";", 1)[0]
              .trim()
              .toLowerCase() === "text/event-stream";
          let raw = "";
          let received = 0;
          watchdog();
          incoming.on("data", (chunk) => {
            if (settled) return;
            // SSE keepalive comments do not prove generation is still progressing.
            if (!isSSE) watchdog();
            received += chunk.length;
            if (received > limit)
              return fail(
                "response_too_large",
                "响应超过 16 MiB，请降低最大 Token 数",
              );
            try {
              const decoded = decoder.write(chunk);
              if (isSSE) parser.push(decoded);
              else raw += decoded;
            } catch (error) {
              fail("invalid_response", `响应解析失败：${error.message}`);
            }
          });
          incoming.on("end", () => {
            if (settled) return;
            try {
              if (!ok) {
                raw += decoder.end();
                let detail = raw;
                try {
                  const errorBody = JSON.parse(raw);
                  detail = errorBody.error?.message || errorBody.message || raw;
                } catch (_) {
                  /* Non-JSON gateway errors are still useful. */
                }
                const label = httpErrorMessage(
                  incoming.statusCode,
                  detail,
                  true,
                );
                fail(`http_${incoming.statusCode}`, label);
              } else if (isSSE) {
                parser.push(decoder.end(), true);
                if (!settled)
                  fail(
                    "unexpected_eof",
                    "连接提前结束，未收到完成事件；已收到的文本已保留",
                  );
              } else {
                complete(
                  parseJSONResponse(
                    provider.protocol,
                    JSON.parse(raw + decoder.end()),
                  ),
                );
              }
            } catch (error) {
              fail("invalid_response", `响应解析失败：${error.message}`);
            }
          });
          incoming.on("aborted", () =>
            fail("unexpected_eof", "连接中断，回复尚未完成"),
          );
          // Some proxies drop the socket without emitting aborted or end.
          incoming.on("close", () => {
            if (settled || incoming.complete) return;
            fail("unexpected_eof", "连接中断，回复尚未完成");
          });
          incoming.on("error", (error) =>
            fail("network_error", `网络错误：${error.message}`),
          );
        },
      );
      request.on("error", (error) =>
        fail("network_error", `网络错误：${error.message}`),
      );
      request.end(payload);
    } catch (error) {
      fail("configuration_error", error.message);
    }
  });

  return { cancel: () => finish({ type: "cancelled" }) };
}

module.exports = { startRequest, probeConnection, redact };
