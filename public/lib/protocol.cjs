"use strict";

// Chromium's global URL is not accepted by Node 16's HTTP request overloads.
const { URL } = require("node:url");

function validateParameters(parameters, protocol) {
  if (!parameters || typeof parameters.stream !== "boolean")
    throw new Error("请设置是否流式输出");
  const rules = [
    ["temperature", 0, 2, false, "模型温度"],
    ["topP", 0, 1, false, "Top-P"],
    [
      "maxTokens",
      protocol === "responses" ? 16 : 1,
      Number.MAX_SAFE_INTEGER,
      true,
      "最大 Token 数",
    ],
    ["historyLimit", 0, Number.MAX_SAFE_INTEGER, true, "保留最近消息数"],
  ];
  for (const [key, min, max, integer, label] of rules) {
    const value = parameters[key];
    if (value === null) continue;
    if (
      typeof value !== "number" ||
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (integer && !Number.isInteger(value))
    ) {
      throw new Error(
        `${label}需为 ${min}–${max} 范围内的${integer ? "整数" : "数值"}`,
      );
    }
  }
}

function getEndpoint(baseUrl, protocol) {
  const url = new URL(baseUrl);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("API 根地址需为 HTTP(S) 地址，且不含凭据、查询参数或片段");
  }
  url.pathname =
    url.pathname.replace(/\/+$/, "") +
    (protocol === "responses" ? "/responses" : "/chat/completions");
  return url;
}

function buildRequest(provider, request) {
  const protocol = provider.protocol;
  if (!["responses", "chat-completions"].includes(protocol))
    throw new Error("不支持的接口协议");
  if (!provider.models.some((model) => model.id === request.model))
    throw new Error("所选模型不存在，请重新选择");
  if (
    typeof request.instructions !== "string" ||
    !Array.isArray(request.messages) ||
    request.messages.length === 0
  )
    throw new Error("缺少消息或系统提示词");
  for (const message of request.messages) {
    if (
      !["user", "assistant"].includes(message.role) ||
      typeof message.content !== "string"
    )
      throw new Error("消息格式无效");
  }
  validateParameters(request.parameters, protocol);
  const { temperature, topP, maxTokens, stream } = request.parameters;
  const body = { model: request.model, stream };
  if (temperature !== null) body.temperature = temperature;
  if (topP !== null) body.top_p = topP;
  if (protocol === "responses") {
    body.instructions = request.instructions;
    body.input = request.messages;
    // History is explicitly trimmed by the conversation, never inherited server-side.
    body.store = false;
    if (maxTokens !== null) body.max_output_tokens = maxTokens;
  } else {
    // Many compatible endpoints reject an empty system message; omit it entirely.
    body.messages = request.instructions
      ? [{ role: "system", content: request.instructions }, ...request.messages]
      : [...request.messages];
    const field = provider.tokenField || "max_completion_tokens";
    if (!["max_completion_tokens", "max_tokens"].includes(field))
      throw new Error("最大 Token 字段配置无效");
    if (maxTokens !== null) body[field] = maxTokens;
  }
  return { url: getEndpoint(provider.baseUrl, protocol), body };
}

function responseText(response) {
  if (!Array.isArray(response.output))
    throw new Error("Responses 返回缺少 output 数组");
  let text = "";
  let refused = false;
  for (const item of response.output) {
    if (item.type !== "message") continue;
    for (const part of item.content || []) {
      if (part.type === "output_text" && typeof part.text === "string")
        text += part.text;
      if (part.type === "refusal" && typeof part.refusal === "string") {
        text += part.refusal;
        refused = true;
      }
    }
  }
  return { text, refused };
}

function parseJSONResponse(protocol, body) {
  if (!body || typeof body !== "object")
    throw new Error("供应商返回了无效的 JSON");
  if (body.error) throw new Error(body.error.message || "供应商返回错误");
  if (protocol === "responses") {
    if (!["completed", "incomplete"].includes(body.status))
      throw new Error(
        body.error?.message || `响应未完成：${body.status || "未知状态"}`,
      );
    const result = responseText(body);
    return {
      ...result,
      status: result.refused ? "refused" : body.status,
      reason: body.incomplete_details?.reason,
    };
  }
  const choice = body.choices?.[0];
  if (!choice?.message || !choice.finish_reason)
    throw new Error("Chat Completions 返回缺少有效消息或结束状态");
  if (["tool_calls", "function_call"].includes(choice.finish_reason))
    throw new Error("模型请求了工具调用，当前助手仅支持文本聊天");
  if (!["stop", "length", "content_filter"].includes(choice.finish_reason))
    throw new Error(`未知结束状态：${choice.finish_reason}`);
  const content = choice.message.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((part) => part.type === "text")
            .map((part) => part.text || "")
            .join("")
        : "";
  const refused =
    Boolean(choice.message.refusal) ||
    choice.finish_reason === "content_filter";
  return {
    text: text + (choice.message.refusal || ""),
    refused,
    status: refused
      ? "refused"
      : choice.finish_reason === "length"
        ? "incomplete"
        : "completed",
    reason: choice.finish_reason,
  };
}

module.exports = {
  validateParameters,
  getEndpoint,
  buildRequest,
  responseText,
  parseJSONResponse,
};
