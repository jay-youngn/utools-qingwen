import { describe, expect, it, vi } from "vitest";
import { createChatStore } from "../src/store";
import { assistant, memoryBridge, provider } from "./helpers";

describe("聊天状态与持久化", () => {
  it("连续快速回复在重载后仍按提问、回复的顺序排列", () => {
    vi.spyOn(Date, "now").mockReturnValue(100);
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题一");
    mock.latest().emit({ type: "done", status: "completed", text: "回复一" });
    store.send("问题二");
    mock.latest().emit({ type: "done", status: "completed", text: "回复二" });
    store.reload();
    expect(store.state.messages.map((message) => message.content)).toEqual([
      "问题一",
      "回复一",
      "问题二",
      "回复二",
    ]);
  });
  it("未配置模型的旧聊天不会隐式继承后来设置的助手默认模型", () => {
    const mock = memoryBridge({
      assistants: [{ ...assistant, providerId: "", modelId: "" }],
    });
    const store = createChatStore(mock.bridge);
    store.newConversation();
    store.saveAssistant(assistant);
    expect(() => store.send("问题")).toThrow("选择模型");
    expect(mock.bridge.start).not.toHaveBeenCalled();
  });
  it("首次读取失败后重试，仍恢复中断的提问", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("中断问题");
    vi.mocked(mock.bridge.load).mockImplementationOnce(() => {
      throw new Error("数据库暂不可用");
    });
    const reopened = createChatStore(mock.bridge);
    expect(reopened.state.fatalError).toBe(true);
    reopened.reload();
    expect(reopened.state.fatalError).toBe(false);
    expect(reopened.state.error).toBe("");
    expect(reopened.state.messages.at(-1)!.status).toBe("cancelled");
  });
  it("提示词修改仅影响新聊天，模型切换保留参数", () => {
    const { bridge } = memoryBridge();
    const store = createChatStore(bridge);
    const first = store.newConversation();
    store.saveAssistant({ ...assistant, systemPrompt: "新的系统提示词" });
    const second = store.newConversation();
    expect(first.systemPrompt).toBe(assistant.systemPrompt);
    expect(second.systemPrompt).toBe("新的系统提示词");
    store.updateConversation({
      ...second,
      parameters: { ...second.parameters, temperature: 0.3 },
    });
    store.updateConversation({
      ...store.conversation()!,
      modelId: provider.models[0]!.id,
    });
    expect(store.conversation()!.parameters.temperature).toBe(0.3);
  });
  it("切换聊天后结果回到原会话，发送时固定参数", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const first = store.newConversation();
    store.send("第一个问题");
    const request = mock.latest();
    store.updateConversation({
      ...first,
      parameters: { ...first.parameters, temperature: 0 },
    });
    const second = store.newConversation();
    store.send("第二个问题");
    request.emit({ type: "delta", text: "后台" });
    request.emit({ type: "done", text: "后台回复", status: "completed" });
    expect(store.state.conversationId).toBe(second.id);
    expect(
      store.state.messages.find(
        (m) => m.conversationId === first.id && m.role === "assistant",
      )!.content,
    ).toBe("后台回复");
    expect(request.input.parameters.temperature).toBeNull();
    expect(
      mock.data.messages.find((m) => m.content === "后台回复"),
    ).toBeTruthy();
  });
  it("流式增量不写数据库，取消保留片段，重试不重复用户消息", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.newConversation();
    store.send("问题");
    vi.mocked(mock.bridge.save).mockClear();
    mock.latest().emit({ type: "delta", text: "部分输出" });
    expect(mock.bridge.save).not.toHaveBeenCalled();
    store.stop(store.state.conversationId);
    const reply = store.state.messages.at(-1)!;
    expect(reply.status).toBe("cancelled");
    expect(reply.content).toBe("部分输出");
    store.send("", reply.id);
    expect(store.state.messages.filter((m) => m.role === "user")).toHaveLength(
      1,
    );
    expect(mock.latest().input.messages).toEqual([
      { role: "user", content: "问题" },
    ]);
    mock.latest().emit({ type: "done", text: "完成", status: "completed" });
    expect(
      mock.data.messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(1);
  });
  it("同一聊天禁止重复发送；旧请求事件不会污染重试", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    const old = mock.latest();
    expect(() => store.send("重复")).toThrow("正在生成");
    store.stop(store.state.conversationId);
    store.send("", store.state.messages.at(-1)!.id);
    old.emit({ type: "delta", text: "迟到片段" });
    expect(store.state.messages.at(-1)!.content).toBe("");
  });
  it("重启恢复消息和配置；中途退出提供重试入口", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const chat = store.newConversation();
    store.send("中断的问题");
    const reopened = createChatStore(mock.bridge);
    reopened.state.conversationId = chat.id;
    expect(reopened.state.messages.at(-1)!.status).toBe("cancelled");
    reopened.send("", reopened.state.messages.at(-1)!.id);
    expect(mock.latest().input.instructions).toBe(assistant.systemPrompt);
    expect(mock.data.messages.filter((m) => m.role === "user")).toHaveLength(1);
  });
  it("终态保存失败保留文本并可重试保存", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
      throw new Error("磁盘写入失败");
    });
    mock
      .latest()
      .emit({ type: "done", text: "有价值的回复", status: "completed" });
    expect(store.state.messages.at(-1)!.content).toBe("有价值的回复");
    expect(Object.keys(store.state.unsaved)).toHaveLength(1);
    expect(() => store.send("新消息")).toThrow("未保存");
    store.retrySaving();
    expect(Object.keys(store.state.unsaved)).toHaveLength(0);
    expect(mock.data.messages.at(-1)!.content).toBe("有价值的回复");
  });
  it("发送前存储失败不会发请求；配置缺失不创建空消息", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.newConversation();
    vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
      throw new Error("无法保存");
    });
    expect(() => store.send("问题")).toThrow("无法保存");
    expect(mock.bridge.start).not.toHaveBeenCalled();
    const empty = memoryBridge({ providers: [] });
    const emptyStore = createChatStore(empty.bridge);
    expect(() => emptyStore.send("问题")).toThrow("供应商");
    expect(emptyStore.state.messages).toHaveLength(0);
  });
  it("保护被引用供应商和模型，删除聊天后允许解除引用", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const chat = store.newConversation();
    expect(() => store.removeProvider(provider.id)).toThrow("引用");
    expect(() =>
      store.saveProvider({
        ...provider,
        models: [{ id: "another", name: "另一模型" }],
      }),
    ).toThrow("引用");
    store.removeConversation(chat.id);
    store.saveAssistant({ ...assistant, providerId: "", modelId: "" });
    store.removeProvider(provider.id);
    expect(store.state.providers).toHaveLength(0);
  });
  it("助手删除级联删除其消息，不影响其他助手", () => {
    const mock = memoryBridge({
      assistants: [assistant, { ...assistant, id: "assistant-2" }],
    });
    const store = createChatStore(mock.bridge);
    store.newConversation();
    store.send("需要删除的消息");
    mock.latest().emit({ type: "done", text: "回答", status: "completed" });
    store.removeAssistant(assistant.id);
    expect(store.state.assistants).toHaveLength(1);
    expect(mock.data.messages).toHaveLength(0);
    expect(mock.data.conversations).toHaveLength(0);
  });
  it("云端同步刷新不覆盖进行中的流式文本", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    mock.latest().emit({ type: "delta", text: "增量" });
    store.reload();
    expect(store.state.messages.at(-1)!.content).toBe("增量");
  });
});
