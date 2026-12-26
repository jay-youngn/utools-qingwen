import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import {
  contextMessages,
  createConversation,
  defaultParameters,
  validateParameters,
  validateProvider,
} from "../src/domain";
import { assistant, provider } from "./helpers";
import type { Message } from "../src/types";
const require = createRequire(import.meta.url);
const {
  buildRequest,
  validateParameters: nativeValidate,
} = require("../public/lib/protocol.cjs");

describe("会话与上下文合同", () => {
  it("新会话复制系统提示词且参数独立", () => {
    const first = createConversation(assistant),
      second = createConversation(assistant);
    first.parameters.temperature = 0;
    expect(second.parameters.temperature).toBeNull();
    expect(first.systemPrompt).toBe("原始系统提示词");
    expect(first.modelId).toBe("test-model");
  });
  it("新会话继承助手默认参数且字段独立", () => {
    const translator = {
      ...assistant,
      parameters: {
        ...defaultParameters(),
        historyLimit: 0,
        stream: false,
        temperature: 0.2,
      },
    };
    const chat = createConversation(translator);
    expect(chat.parameters).toEqual({
      temperature: 0.2,
      topP: null,
      maxTokens: null,
      stream: false,
      historyLimit: 0,
    });
    chat.parameters.temperature = 1;
    expect(translator.parameters.temperature).toBe(0.2);
    expect(createConversation(assistant).parameters).toEqual(
      defaultParameters(),
    );
  });
  const message = (
    id: number,
    role: "user" | "assistant",
    turnId: string,
    status: Message["status"] = "completed",
  ): Message => ({
    id: `${id}`,
    role,
    turnId,
    status,
    conversationId: "chat",
    content: `消息${id}`,
    createdAt: id,
  });
  const history = [
    message(1, "user", "a"),
    message(2, "assistant", "a"),
    message(3, "user", "b"),
    message(4, "assistant", "b", "cancelled"),
    message(5, "user", "c"),
    message(6, "assistant", "c"),
    message(7, "user", "d"),
  ];
  it.each([
    [null, [1, 2, 5, 6, 7]],
    [0, [7]],
    [1, [6, 7]],
    [3, [2, 5, 6, 7]],
    [99, [1, 2, 5, 6, 7]],
  ] as const)(
    "历史上限 %s 只按消息条数裁剪完整轮次的历史",
    (limit, expected) => {
      expect(
        contextMessages(history, history[6]!, limit).map(
          (item) => item.content,
        ),
      ).toEqual(expected.map((id) => `消息${id}`));
      expect(history).toHaveLength(7);
    },
  );
  it("不同聊天的消息不进入上下文", () => {
    expect(
      contextMessages(
        [
          ...history,
          { ...message(8, "assistant", "d"), conversationId: "elsewhere" },
        ],
        history[6]!,
        null,
      ),
    ).toHaveLength(5);
  });
});

describe("请求映射和边界", () => {
  const input = () => ({
    model: "test-model",
    instructions: "提示词快照",
    messages: [{ role: "user", content: "你好" }],
    parameters: defaultParameters(),
  });
  it("Responses 模型默认字段省略，历史显式传递，保留自定义根路径", () => {
    const { url, body } = buildRequest(
      { ...provider, baseUrl: "https://example.com/gateway/v1///" },
      input(),
    );
    expect(url.href).toBe("https://example.com/gateway/v1/responses");
    expect(body).toEqual({
      model: "test-model",
      stream: true,
      instructions: "提示词快照",
      input: [{ role: "user", content: "你好" }],
      store: false,
    });
  });
  it.each(["max_completion_tokens", "max_tokens"])(
    "Chat 使用 %s，系统提示词不受历史上限影响",
    (tokenField) => {
      const request = input();
      Object.assign(request.parameters, {
        temperature: 0,
        topP: 0,
        maxTokens: 128,
        stream: false,
      });
      const { body } = buildRequest(
        { ...provider, protocol: "chat-completions", tokenField },
        request,
      );
      expect(body).toEqual({
        model: "test-model",
        stream: false,
        temperature: 0,
        top_p: 0,
        [tokenField]: 128,
        messages: [
          { role: "system", content: "提示词快照" },
          { role: "user", content: "你好" },
        ],
      });
    },
  );
  it("Chat 系统提示词为空时不发送空 system 消息", () => {
    const request = input();
    request.instructions = "";
    const { body } = buildRequest(
      { ...provider, protocol: "chat-completions" },
      request,
    );
    expect(body.messages).toEqual([{ role: "user", content: "你好" }]);
  });
  it("Responses 最大输出字段正确", () => {
    const request = input();
    request.parameters.maxTokens = 16;
    expect(buildRequest(provider, request).body.max_output_tokens).toBe(16);
  });
  it.each([
    { temperature: -0.1 },
    { temperature: 2.1 },
    { topP: 1.1 },
    { maxTokens: 15 },
    { maxTokens: 16.5 },
    { historyLimit: -1 },
    { historyLimit: 1.5 },
    { temperature: NaN },
  ])("前端和 preload 都拒绝非法值 %j", (override) => {
    const values = { ...defaultParameters(), ...override };
    expect(validateParameters(values, "responses")).not.toBe("");
    expect(() => nativeValidate(values, "responses")).toThrow();
  });
  it("支持边界零值以及 Chat 正整数 Token", () => {
    const values = {
      temperature: 0,
      topP: 1,
      maxTokens: 1,
      historyLimit: 0,
      stream: false,
    };
    expect(validateParameters(values, "chat-completions")).toBe("");
    expect(() => nativeValidate(values, "chat-completions")).not.toThrow();
  });
  it("校验供应商模型和 URL", () => {
    expect(validateProvider({ ...provider, baseUrl: "file:///etc" })).not.toBe(
      "",
    );
    expect(
      validateProvider({
        ...provider,
        baseUrl: "https://key:secret@example.com/v1",
      }),
    ).not.toBe("");
    expect(
      validateProvider({
        ...provider,
        models: [provider.models[0]!, provider.models[0]!],
      }),
    ).not.toBe("");
    expect(() =>
      buildRequest(provider, { ...input(), model: "missing" }),
    ).toThrow("模型不存在");
  });
});
