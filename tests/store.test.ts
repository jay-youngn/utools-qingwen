import { beforeEach, describe, expect, it, vi } from "vitest";
import { computed } from "vue";
import { createChatStore } from "../src/store";
import { defaultParameters } from "../src/domain";
import type { Conversation, GenerationEvent } from "../src/types";
import { assistant, memoryBridge, provider } from "./helpers";

beforeEach(() => localStorage.clear());

const seedChat = (
  id: string,
  title: string,
  updatedAt: number,
): Conversation => ({
  id,
  assistantId: assistant.id,
  title,
  systemPrompt: "提示词",
  providerId: provider.id,
  modelId: "test-model",
  parameters: defaultParameters(),
  createdAt: 1,
  updatedAt,
});
const seedMsg = (id: string, conversationId: string) => ({
  id,
  conversationId,
  turnId: `turn-${id}`,
  role: "user" as const,
  content: `内容 ${id}`,
  status: "completed" as const,
  createdAt: 1,
});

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
  it("本机缺失密钥时发送给出友好报错，不创建聊天与请求", () => {
    const mock = memoryBridge({
      providers: [{ ...provider, hasApiKey: true, keyMissing: true }],
    });
    const store = createChatStore(mock.bridge);
    expect(() => store.send("问题")).toThrow("模型供应商」重新填写");
    expect(mock.bridge.start).not.toHaveBeenCalled();
    expect(store.state.conversations).toHaveLength(0);
    expect(store.state.messages).toHaveLength(0);
  });
  it("首次读取失败后重试，仅派生尚未回复提示", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("中断问题");
    const chatId = original.state.conversationId;
    vi.mocked(mock.bridge.load).mockImplementationOnce(() => {
      throw new Error("数据库暂不可用");
    });
    const reopened = createChatStore(mock.bridge);
    expect(reopened.state.fatalError).toBe(true);
    reopened.reload();
    expect(reopened.state.fatalError).toBe(false);
    expect(reopened.state.error).toBe("");
    expect(reopened.state.conversationId).toBe(chatId);
    expect(reopened.state.messages).toHaveLength(1);
    expect(
      reopened.unansweredMessages(chatId).map((item) => item.content),
    ).toEqual(["中断问题"]);
    expect(mock.data.messages).toHaveLength(1);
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
    reopened.selectConversation(chat.id);
    expect(reopened.state.messages.at(-1)!.role).toBe("user");
    expect(reopened.unansweredMessages(chat.id)).toHaveLength(1);
    reopened.send("", reopened.state.messages.at(-1)!.id);
    expect(mock.latest().input.instructions).toBe(assistant.systemPrompt);
    expect(mock.data.messages.filter((m) => m.role === "user")).toHaveLength(1);
  });
  it("双 store 同步打开和反复重载不落库伪回复，真实回复到达后提示消失", () => {
    const mock = memoryBridge();
    const deviceA = createChatStore(mock.bridge);
    deviceA.send("设备 A 的问题");
    const request = mock.latest();
    const chatId = deviceA.state.conversationId;
    const user = mock.data.messages[0]!;
    const deviceB = createChatStore(mock.bridge);
    vi.mocked(mock.bridge.save).mockClear();
    deviceB.selectConversation(chatId);
    deviceB.reload();
    deviceB.reload();
    expect(mock.bridge.save).not.toHaveBeenCalled();
    expect(deviceB.state.messages).toEqual([user]);
    expect(deviceB.unansweredMessages(chatId)).toEqual([user]);
    expect(deviceA.unansweredMessages(chatId)).toEqual([]);
    expect(
      deviceB.searchConversations(assistant.id, "尚未收到回复").ids.size,
    ).toBe(0);
    request.emit({
      type: "done",
      status: "completed",
      text: "设备 A 的真实回复",
    });
    deviceB.reload();
    expect(deviceB.unansweredMessages(chatId)).toEqual([]);
    expect(deviceB.state.messages).toHaveLength(2);
    expect(
      mock.data.messages.filter((item) => item.role === "assistant"),
    ).toHaveLength(1);
    deviceB.send("下一个问题");
    expect(mock.latest().input.messages).toEqual([
      { role: "user", content: "设备 A 的问题" },
      { role: "assistant", content: "设备 A 的真实回复" },
      { role: "user", content: "下一个问题" },
    ]);
  });
  it("手动重试前读取数据库，回复已同步则刷新且不发送或删除", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("问题");
    const chatId = original.state.conversationId;
    const reopened = createChatStore(mock.bridge);
    reopened.selectConversation(chatId);
    const user = reopened.state.messages[0]!;
    mock
      .latest()
      .emit({ type: "done", status: "completed", text: "刚到的回复" });
    vi.mocked(mock.bridge.start).mockClear();
    vi.mocked(mock.bridge.save).mockClear();
    reopened.send("", user.id);
    expect(reopened.state.messages.at(-1)!.content).toBe("刚到的回复");
    expect(reopened.unansweredMessages(chatId)).toEqual([]);
    expect(mock.bridge.start).not.toHaveBeenCalled();
    expect(mock.bridge.save).not.toHaveBeenCalled();
    expect(mock.bridge.remove).not.toHaveBeenCalled();
  });
  it("手动重试缺失回复复用用户和 turnId，保留之前的历史记录", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("已完成的问题");
    mock.latest().emit({ type: "done", status: "completed", text: "历史回答" });
    original.send("待回复的问题");
    const reopened = createChatStore(mock.bridge);
    reopened.selectConversation(original.state.conversationId);
    const user = reopened.state.messages.at(-1)!;
    const persisted = structuredClone(mock.data.messages);
    reopened.send("", user.id);
    expect(mock.latest().input.messages).toEqual([
      { role: "user", content: "已完成的问题" },
      { role: "assistant", content: "历史回答" },
      { role: "user", content: "待回复的问题" },
    ]);
    expect(mock.data.messages).toEqual(persisted);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    expect(reopened.state.messages.at(-1)).toMatchObject({
      role: "assistant",
      turnId: user.turnId,
      status: "generating",
    });
    expect(() => reopened.send("", user.id)).toThrow("正在生成");
    mock
      .latest()
      .emit({ type: "done", status: "completed", text: "手动重试回复" });
    expect(
      mock.data.messages.filter((item) => item.turnId === user.turnId),
    ).toHaveLength(2);
    expect(
      mock.data.messages.filter((item) => item.id === user.id),
    ).toHaveLength(1);
  });
  it("手动重试读取失败、末轮变化或提问被删除时不发请求", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("待回复的问题");
    const reopened = createChatStore(mock.bridge);
    reopened.selectConversation(original.state.conversationId);
    const user = reopened.state.messages[0]!;
    vi.mocked(mock.bridge.start).mockClear();
    vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
      throw new Error("同步数据库读取失败");
    });
    expect(() => reopened.send("", user.id)).toThrow("同步数据库读取失败");
    expect(reopened.state.messages).toEqual([user]);
    mock.data.messages.push({
      ...user,
      id: "new-user",
      turnId: "new-turn",
      createdAt: user.createdAt + 5,
    });
    expect(() => reopened.send("", user.id)).toThrow("提问已变化");
    expect(reopened.state.messages).toHaveLength(2);
    expect(() => reopened.send("", user.id)).toThrow("仅可重试最后");
    mock.data.messages.splice(0);
    expect(() => reopened.send("", "new-user")).toThrow("提问已变化");
    expect(mock.bridge.start).not.toHaveBeenCalled();
    expect(mock.bridge.remove).not.toHaveBeenCalled();
  });
  it("缺失回复重试仍校验模型参数与未保存状态", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("待回复的问题");
    const reopened = createChatStore(mock.bridge);
    reopened.selectConversation(original.state.conversationId);
    const user = reopened.state.messages[0]!;
    vi.mocked(mock.bridge.start).mockClear();
    reopened.updateConversation({
      ...reopened.conversation()!,
      parameters: { ...defaultParameters(), maxTokens: 1 },
    });
    expect(() => reopened.send("", user.id)).toThrow("最大 Token");
    reopened.state.unsaved[user.id] = { kind: "message", value: user };
    vi.mocked(mock.bridge.loadMessages).mockClear();
    expect(() => reopened.send("", user.id)).toThrow("未保存");
    expect(mock.bridge.loadMessages).not.toHaveBeenCalled();
    expect(mock.bridge.start).not.toHaveBeenCalled();
  });
  it("历史未匹配提问不进入后续上下文，也不会因重新打开而写入记录", () => {
    const mock = memoryBridge();
    const original = createChatStore(mock.bridge);
    original.send("未匹配的旧问题");
    const reopened = createChatStore(mock.bridge);
    reopened.selectConversation(original.state.conversationId);
    reopened.send("新的问题");
    expect(mock.latest().input.messages).toEqual([
      { role: "user", content: "新的问题" },
    ]);
    mock.latest().emit({ type: "done", status: "completed", text: "新的回答" });
    reopened.reload();
    expect(
      reopened
        .unansweredMessages(reopened.state.conversationId)
        .map((item) => item.content),
    ).toEqual(["未匹配的旧问题"]);
    expect(mock.data.messages).toHaveLength(3);
    expect(mock.data.messages.some((item) => item.status === "cancelled")).toBe(
      false,
    );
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
  it("移除被引用的模型时自动改指向剩余模型，不阻断保存", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.newConversation();
    const { remapped } = store.saveProvider({
      ...provider,
      models: [
        { id: "another", name: "另一模型" },
        { id: "third", name: "第三模型" },
      ],
    });
    expect(remapped).toBe(2);
    expect(store.state.assistants[0]).toMatchObject({
      providerId: provider.id,
      modelId: "another",
    });
    expect(mock.data.conversations[0].modelId).toBe("another");
    expect(
      store.saveProvider({
        ...provider,
        models: [{ id: "another", name: "另一模型" }],
      }).remapped,
    ).toBe(0);
  });
  it("待删聊天仍引用供应商时，删除不能先改动其他引用", () => {
    const mock = memoryBridge({
      providers: [provider, { ...provider, id: "other" }],
    });
    const store = createChatStore(mock.bridge);
    const hidden = store.newConversation();
    store.newConversation();
    store.softDeleteConversations([hidden.id]);
    const before = mock.bridge.load();
    expect(() => store.removeProvider(provider.id)).toThrow("待删除");
    expect(() =>
      store.removeProvider(provider.id, {
        providerId: "other",
        modelId: "test-model",
      }),
    ).toThrow("待删除");
    expect(mock.bridge.load()).toEqual(before);
    expect(store.assistant()?.providerId).toBe(provider.id);
    expect(store.conversation()?.providerId).toBe(provider.id);
    expect(mock.bridge.removeProvider).not.toHaveBeenCalled();
    expect(store.removeProvider("other")).toBe(0);
    store.undoDelete([hidden.id]);
    expect(store.removeProvider(provider.id)).toBe(3);
  });
  it("修改供应商移除模型时迁移待删聊天引用，撤销删除后仍可发送", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const chat = store.newConversation();
    store.softDeleteConversations([chat.id]);
    mock.data.conversations[0]!.title = "远端标题";
    const result = store.saveProvider({
      ...provider,
      models: [{ id: "next-model", name: "新模型" }],
    });
    expect(result.remapped).toBe(2);
    expect(mock.data.conversations[0]).toMatchObject({
      title: "远端标题",
      providerId: provider.id,
      modelId: "next-model",
    });
    expect(store.undoDelete([chat.id])).toEqual([chat.id]);
    const restored = store.state.conversations.find(
      (item) => item.id === chat.id,
    )!;
    expect(restored.modelId).toBe("next-model");
    store.selectConversation(chat.id);
    store.send("撤销后继续");
    expect(mock.latest().input.model).toBe("next-model");
  });
  it.each(["引用写入", "供应商删除"])("%s失败后恢复原模型引用", (failure) => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.newConversation();
    const before = mock.bridge.load();
    const fail = () => {
      throw new Error("写入失败");
    };
    if (failure === "引用写入") {
      const save = vi.mocked(mock.bridge.save);
      save
        .mockImplementationOnce(save.getMockImplementation()!)
        .mockImplementationOnce(fail);
    } else vi.mocked(mock.bridge.removeProvider).mockImplementationOnce(fail);
    expect(() => store.removeProvider(provider.id)).toThrow("写入失败");
    expect(mock.bridge.load()).toEqual(before);
    expect(store.assistant()?.providerId).toBe(provider.id);
    expect(store.conversation()?.providerId).toBe(provider.id);
  });
  it("删除被引用的供应商时迁移或清空助手与聊天的引用", () => {
    const other = {
      ...provider,
      id: "provider-2",
      name: "另一供应商",
      models: [{ id: "other-model", name: "另一模型" }],
    };
    const mock = memoryBridge({ providers: [provider, other] });
    const store = createChatStore(mock.bridge);
    store.newConversation();
    expect(() =>
      store.removeProvider(provider.id, {
        providerId: provider.id,
        modelId: "test-model",
      }),
    ).toThrow("替代模型");
    expect(
      store.removeProvider(provider.id, {
        providerId: other.id,
        modelId: "other-model",
      }),
    ).toBe(2);
    expect(store.state.assistants[0]).toMatchObject({
      providerId: other.id,
      modelId: "other-model",
    });
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: other.id,
      modelId: "other-model",
    });
    expect(store.state.providers.map((item) => item.id)).toEqual([other.id]);
    store.saveAssistant({
      ...assistant,
      providerId: other.id,
      modelId: "other-model",
    });
    store.removeProvider(other.id);
    expect(store.state.assistants[0]).toMatchObject({
      providerId: "",
      modelId: "",
    });
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: "",
      modelId: "",
    });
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
  it("重开插件恢复最后切换的助手及其聊天，失效助手回落首个并写回", () => {
    const second = { ...assistant, id: "assistant-2", name: "第二助手" };
    const mock = memoryBridge({ assistants: [assistant, second] });
    const store = createChatStore(mock.bridge);
    store.selectAssistant(second.id);
    const chat = store.newConversation();
    expect(localStorage.getItem("qingwen:last-assistant")).toBe(second.id);
    const reopened = createChatStore(mock.bridge);
    expect(reopened.state.assistantId).toBe(second.id);
    expect(reopened.state.conversationId).toBe(chat.id);
    expect(reopened.state.conversations[0]!.assistantId).toBe(second.id);
    localStorage.setItem("qingwen:last-assistant", "deleted-assistant");
    const fallback = createChatStore(mock.bridge);
    expect(fallback.state.assistantId).toBe(assistant.id);
    expect(localStorage.getItem("qingwen:last-assistant")).toBe(assistant.id);
  });

  const LAST_CONVERSATIONS_KEY = "qingwen:last-conversation-by-assistant";
  const remembered = () =>
    JSON.parse(localStorage.getItem(LAST_CONVERSATIONS_KEY) || "{}");

  describe("会话选择、置顶与后台完成", () => {
    const second = { ...assistant, id: "assistant-2", name: "第二助手" };
    const seeded = () =>
      memoryBridge({
        assistants: [assistant, second],
        conversations: [
          { ...seedChat("old", "较早聊天", 10), pinnedAt: 100 },
          seedChat("new", "最近聊天", 20),
          { ...seedChat("other", "其他助手", 30), assistantId: second.id },
        ],
        messages: [seedMsg("m-old", "old"), seedMsg("m-new", "new")],
      });

    it("无记忆冷启动留白，手动切换选择最近更新而非置顶聊天", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      expect(store.state.conversationId).toBe("");
      expect(mock.bridge.loadMessages).not.toHaveBeenCalled();
      store.selectAssistant(second.id);
      store.selectAssistant(assistant.id);
      expect(store.state.conversationId).toBe("new");
      expect(remembered()[assistant.id]).toBe("new");
    });

    it("每个助手恢复上次打开的聊天，重启只加载记忆目标，显式空白也保留", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      store.selectAssistant(second.id);
      store.selectAssistant(assistant.id);
      expect(store.state.conversationId).toBe("old");
      vi.mocked(mock.bridge.loadMessages).mockClear();
      const reopened = createChatStore(mock.bridge);
      expect(reopened.state.conversationId).toBe("old");
      expect(mock.bridge.loadMessages).toHaveBeenCalledExactlyOnceWith("old");
      reopened.selectAssistantDraft();
      expect(remembered()[assistant.id]).toBe("");
      reopened.selectAssistant(second.id);
      reopened.selectAssistant(assistant.id);
      expect(reopened.state.conversationId).toBe("");
      expect(createChatStore(mock.bridge).state.conversationId).toBe("");
      expect(mock.data.conversations).toHaveLength(3);
    });

    it.each(["missing", "other"])("无效记忆 %s 按无记忆处理", (id) => {
      localStorage.setItem(
        LAST_CONVERSATIONS_KEY,
        JSON.stringify({
          [assistant.id]: id,
          [second.id]: 42,
        }),
      );
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      expect(store.state.conversationId).toBe("");
      expect(mock.bridge.loadMessages).not.toHaveBeenCalled();
      store.selectAssistant(assistant.id);
      expect(store.state.conversationId).toBe("new");
      expect(remembered()[second.id]).toBeUndefined();
    });

    it("启动记忆目标读取失败时保留偏好，重试恢复原目标", () => {
      localStorage.setItem(
        LAST_CONVERSATIONS_KEY,
        JSON.stringify({ [assistant.id]: "old" }),
      );
      const mock = seeded();
      vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
        throw new Error("消息读取失败");
      });
      const store = createChatStore(mock.bridge);
      expect(store.state.fatalError).toBe(true);
      expect(store.state.error).toBe("消息读取失败");
      expect(remembered()[assistant.id]).toBe("old");
      expect(store.state.conversationId).toBe("");
      store.reload();
      expect(store.state.fatalError).toBe(false);
      expect(store.state.conversationId).toBe("old");
      expect(store.state.messages.map((item) => item.id)).toEqual(["m-old"]);
    });

    it("打开聊天或切助手读取失败不提交选择、偏好或已读状态", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      store.state.unread.add("other");
      const previous = localStorage.getItem(LAST_CONVERSATIONS_KEY);
      vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
        throw new Error("读取失败");
      });
      expect(() => store.selectAssistant(second.id)).toThrow("读取失败");
      expect(store.state.assistantId).toBe(assistant.id);
      expect(store.state.conversationId).toBe("old");
      expect(localStorage.getItem(LAST_CONVERSATIONS_KEY)).toBe(previous);
      expect(store.state.unread.has("other")).toBe(true);
      vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
        throw new Error("仍然失败");
      });
      expect(() => store.selectConversation("other")).toThrow("仍然失败");
      expect(store.state.conversationId).toBe("old");
      store.selectConversation("other");
      expect(store.state.assistantId).toBe(second.id);
      expect(store.state.unread.has("other")).toBe(false);
    });

    it("损坏或不可用的本机存储不阻止当前进程记忆选择", () => {
      localStorage.setItem(LAST_CONVERSATIONS_KEY, "{broken");
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
        throw new Error("不可读取");
      });
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw new Error("不可写入");
      });
      store.selectConversation("old");
      store.selectAssistant(second.id);
      store.selectAssistant(assistant.id);
      expect(store.state.conversationId).toBe("old");
      store.reload();
      expect(store.state.conversationId).toBe("old");
      expect(store.state.fatalError).toBe(false);
    });

    it("同步保留当前聊天与主动空白，确认远端删除才清理引用与未读", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      store.selectAssistant(second.id);
      store.selectConversation("new");
      store.state.unread.add("other");
      store.reload();
      expect(store.state.conversationId).toBe("new");
      store.selectAssistantDraft();
      store.reload();
      expect(store.state.conversationId).toBe("");
      expect(remembered()[assistant.id]).toBe("");
      mock.data.conversations.splice(
        mock.data.conversations.findIndex((item) => item.id === "other"),
        1,
      );
      store.reload();
      expect(remembered()[second.id]).toBeUndefined();
      expect(store.state.unread.has("other")).toBe(false);
      store.selectConversation("old");
      mock.data.conversations.splice(
        mock.data.conversations.findIndex((item) => item.id === "old"),
        1,
      );
      store.reload();
      expect(store.state.conversationId).toBe("");
      expect(remembered()[assistant.id]).toBe("");
    });

    it("只检查当前聊天的完整消息，空白可复用且保持所有设置与创建语义", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      expect(store.canReuseCurrentConversation()).toBe(false);
      store.selectConversation("old");
      expect(store.canReuseCurrentConversation()).toBe(false);
      const empty = store.newConversation({
        parameters: { ...defaultParameters(), temperature: 0.2 },
      });
      store.setPinned(empty.id, true);
      const before = JSON.stringify(store.conversation());
      vi.mocked(mock.bridge.save).mockClear();
      expect(store.canReuseCurrentConversation()).toBe(true);
      expect(store.canReuseCurrentConversation()).toBe(true);
      expect(JSON.stringify(store.conversation())).toBe(before);
      expect(mock.bridge.save).not.toHaveBeenCalled();
      expect(store.state.messages.length).toBeGreaterThan(0);
      expect(store.newConversation().id).not.toBe(empty.id);
    });

    it("空白判断先加载当前会话，读取失败或数据库异常时拒绝复用", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      // Simulate a selected record whose messages have not been loaded yet.
      store.state.conversationId = "old";
      vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
        throw new Error("消息暂不可读");
      });
      expect(() => store.canReuseCurrentConversation()).toThrow("消息暂不可读");
      expect(store.canReuseCurrentConversation()).toBe(false);
      store.state.fatalError = true;
      expect(() => store.canReuseCurrentConversation()).toThrow(
        "恢复数据库连接",
      );
      store.state.fatalError = false;
      store.send("生成中");
      expect(store.canReuseCurrentConversation()).toBe(false);
    });

    it("新建保存失败保留选择与记忆，首次发送自动创建时也记录选择", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      const previous = localStorage.getItem(LAST_CONVERSATIONS_KEY);
      vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
        throw new Error("保存失败");
      });
      expect(() => store.newConversation()).toThrow("保存失败");
      expect(store.state.conversationId).toBe("old");
      expect(localStorage.getItem(LAST_CONVERSATIONS_KEY)).toBe(previous);
      expect(store.state.conversations).toHaveLength(3);
      store.selectAssistantDraft();
      store.send("首次发送");
      expect(remembered()[assistant.id]).toBe(store.state.conversationId);
    });

    it("置顶与取消只改置顶字段，保存失败不改显示或记忆", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("new");
      const previous = localStorage.getItem(LAST_CONVERSATIONS_KEY);
      vi.spyOn(Date, "now").mockReturnValue(500);
      store.setPinned("old", true);
      expect(
        mock.data.conversations.find((item) => item.id === "old"),
      ).toMatchObject({
        pinnedAt: 500,
        updatedAt: 10,
      });
      expect(localStorage.getItem(LAST_CONVERSATIONS_KEY)).toBe(previous);
      expect(
        createChatStore(mock.bridge).state.conversations.find(
          (item) => item.id === "old",
        )!.pinnedAt,
      ).toBe(500);
      vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
        throw new Error("无法保存置顶");
      });
      expect(() => store.setPinned("old", false)).toThrow("无法保存置顶");
      expect(
        store.state.conversations.find((item) => item.id === "old")!.pinnedAt,
      ).toBe(500);
      store.setPinned("old", false);
      expect(
        mock.data.conversations.find((item) => item.id === "old"),
      ).not.toHaveProperty("pinnedAt");
      expect(
        mock.data.conversations.find((item) => item.id === "old")!.updatedAt,
      ).toBe(10);
      store.softDeleteConversations(["old"]);
      expect(() => store.setPinned("old", true)).toThrow("聊天不存在");
      store.dispose();
    });

    it("活跃聊天同步置顶和取消保留流式及未保存内容，完成时写回最新置顶", () => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("问题");
      const chatId = store.state.conversationId;
      const remote = mock.data.conversations[0]!;
      store.conversation()!.title = "本机未落库标题";
      store.state.unsaved[chatId] = {
        kind: "conversation",
        value: { ...store.conversation()! },
      };
      mock.latest().emit({ type: "delta", text: "增量" });
      remote.pinnedAt = 100;
      store.reload();
      expect(store.conversation()).toMatchObject({
        title: "本机未落库标题",
        pinnedAt: 100,
      });
      expect(store.state.messages.at(-1)!.content).toBe("增量");
      store.retrySaving();
      expect(mock.data.conversations[0]!.pinnedAt).toBe(100);
      delete mock.data.conversations[0]!.pinnedAt;
      store.reload();
      expect(store.conversation()).not.toHaveProperty("pinnedAt");
      mock.latest().emit({ type: "done", status: "completed", text: "完成" });
      expect(mock.data.conversations[0]).not.toHaveProperty("pinnedAt");
      expect(mock.data.conversations[0]!.title).toBe("本机未落库标题");
    });

    it("生成已结束但会话保存失败时，重试不覆盖远端同步的置顶", () => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("问题");
      const save = vi.mocked(mock.bridge.save);
      const persist = save.getMockImplementation()!;
      save.mockImplementationOnce(persist).mockImplementationOnce(() => {
        throw new Error("会话写入失败");
      });
      mock.latest().emit({ type: "done", status: "completed", text: "回答" });
      expect(store.state.unsaved[store.state.conversationId]?.kind).toBe(
        "conversation",
      );
      mock.data.conversations[0]!.pinnedAt = 50;
      store.reload();
      store.retrySaving();
      expect(mock.data.conversations[0]!.pinnedAt).toBe(50);
    });

    it("只有其他聊天成功完成时点亮响应式未读，打开后清除且不改原助手记忆", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      store.send("后台问题");
      const background = mock.latest();
      store.selectAssistant(second.id);
      store.send("当前问题");
      const unreadCount = computed(() => store.state.unread.size);
      expect(unreadCount.value).toBe(0);
      const previous = localStorage.getItem(LAST_CONVERSATIONS_KEY);
      background.emit({ type: "done", status: "completed", text: "完成" });
      expect(unreadCount.value).toBe(1);
      expect(store.state.unread.has("old")).toBe(true);
      expect(localStorage.getItem(LAST_CONVERSATIONS_KEY)).toBe(previous);
      mock
        .latest()
        .emit({ type: "done", status: "completed", text: "当前完成" });
      expect(unreadCount.value).toBe(1);
      store.reload();
      expect(unreadCount.value).toBe(1);
      expect(createChatStore(mock.bridge).state.unread.size).toBe(0);
      store.selectAssistant(assistant.id);
      expect(store.state.conversationId).toBe("old");
      expect(unreadCount.value).toBe(0);
    });

    it.each<GenerationEvent>([
      { type: "done", status: "incomplete", text: "截断" },
      { type: "done", status: "refused", text: "拒绝" },
      { type: "error", error: { code: "failed", message: "失败" } },
      { type: "cancelled" },
    ])("后台非成功事件不点亮未读：%o", (event) => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("后台问题");
      const request = mock.latest();
      store.newConversation();
      request.emit(event);
      request.emit({ type: "done", status: "completed", text: "旧请求迟到" });
      expect(store.state.unread.size).toBe(0);
    });

    it("软删保留未读和库中置顶，撤销不抢选择，硬删与助手级联清理", () => {
      const mock = seeded();
      const store = createChatStore(mock.bridge);
      store.selectConversation("old");
      store.state.unread.add("old");
      store.softDeleteConversations(["old"]);
      expect(store.state.conversationId).toBe("");
      expect(remembered()[assistant.id]).toBe("");
      store.reload();
      expect(store.state.unread.has("old")).toBe(true);
      mock.data.conversations.find((item) => item.id === "old")!.pinnedAt = 200;
      store.undoDelete(["old"]);
      expect(store.state.conversationId).toBe("");
      expect(store.state.unread.has("old")).toBe(true);
      expect(
        store.state.conversations.find((item) => item.id === "old")!.pinnedAt,
      ).toBe(200);
      expect(remembered()[assistant.id]).toBe("");
      store.removeConversation("old");
      expect(store.state.unread.has("old")).toBe(false);
      store.selectConversation("new");
      store.state.unread.add("new");
      store.removeAssistant(assistant.id);
      expect(store.state.unread.size).toBe(0);
      expect(remembered()[assistant.id]).toBeUndefined();
      expect(store.state.assistantId).toBe(second.id);
      store.dispose();
    });
  });
  it("删除当前助手后切到剩余助手并更新偏好记录", () => {
    const second = { ...assistant, id: "assistant-2", name: "第二助手" };
    const mock = memoryBridge({ assistants: [assistant, second] });
    const store = createChatStore(mock.bridge);
    store.selectAssistant(second.id);
    store.removeAssistant(second.id);
    expect(store.state.assistantId).toBe(assistant.id);
    expect(localStorage.getItem("qingwen:last-assistant")).toBe(assistant.id);
  });
  it("仅剩一个助手时拒绝删除，传入不存在的助手也不会误报数量限制", () => {
    const single = memoryBridge();
    const singleStore = createChatStore(single.bridge);
    expect(() => singleStore.removeAssistant(assistant.id)).toThrow(
      "请至少保留一个助手",
    );
    expect(singleStore.state.assistants).toHaveLength(1);
    expect(() => singleStore.removeAssistant("missing")).toThrow("助手不存在");
    const mock = memoryBridge({
      assistants: [assistant, { ...assistant, id: "assistant-2" }],
    });
    const store = createChatStore(mock.bridge);
    expect(() => store.removeAssistant("missing")).toThrow("助手不存在");
    expect(store.state.assistants).toHaveLength(2);
  });
  it.each([
    { type: "error", error: { code: "network", message: "断网" } },
    { type: "cancelled" },
    { type: "done", status: "incomplete", text: "截断" },
    { type: "done", status: "refused", text: "拒绝" },
  ] satisfies GenerationEvent[])("重新生成未成功时保留原回答 %o", (event) => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    mock.latest().emit({ type: "done", status: "completed", text: "原回答" });
    const original = mock.data.messages[1]!;
    store.send("", original.id);
    mock.latest().emit({ type: "delta", text: "临时内容" });
    expect(createChatStore(mock.bridge).state.messages.at(-1)).toEqual(
      original,
    );
    store.reload();
    expect(store.state.messages.at(-1)?.content).toBe("临时内容");
    mock.latest().emit(event);
    expect(store.state.messages.at(-1)).toEqual(original);
    expect(mock.data.messages).toEqual([
      expect.objectContaining({ role: "user" }),
      original,
    ]);
    expect(store.state.error).toContain("已保留原回复");
    store.send("继续");
    expect(mock.latest().input.messages[1]?.content).toBe("原回答");
  });
  it("重新生成保存失败时原记录仍在，重试成功才覆盖", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    mock.latest().emit({ type: "done", status: "completed", text: "原回答" });
    store.send("", mock.data.messages[1]!.id);
    vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
      throw new Error("写入失败");
    });
    mock.latest().emit({ type: "done", status: "completed", text: "新回答" });
    expect(mock.data.messages[1]?.content).toBe("原回答");
    store.reload();
    expect(store.state.messages[1]?.content).toBe("新回答");
    store.retrySaving();
    expect(mock.data.messages.map((item) => item.content)).toEqual([
      "问题",
      "新回答",
    ]);
  });
  it("已完成的最后一条回复可重新生成，并覆盖旧内容", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    mock.latest().emit({ type: "done", status: "completed", text: "旧回答" });
    const oldReply = store.state.messages.at(-1)!;
    store.send("", oldReply.id);
    mock.latest().emit({ type: "done", status: "completed", text: "新回答" });
    expect(
      store.state.messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(1);
    expect(store.state.messages.at(-1)).toMatchObject({
      id: oldReply.id,
      content: "新回答",
      status: "completed",
    });
    expect(
      mock.data.messages.filter((m) => m.role === "assistant"),
    ).toHaveLength(1);
  });
  it("只有首轮自动命名，手动改回「新聊天」后不再被覆盖", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题一");
    mock.latest().emit({ type: "done", status: "completed", text: "回复" });
    expect(store.conversation()!.title).toBe("问题一");
    const renamed = { ...store.conversation()!, title: "新聊天" };
    store.updateConversation(renamed);
    store.send("问题二");
    mock.latest().emit({ type: "done", status: "completed", text: "回复二" });
    expect(store.conversation()!.title).toBe("新聊天");
  });
  it("同步通知到达前，改名与发送不能复活已删除的聊天", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const id = store.newConversation().id;
    const remote = createChatStore(mock.bridge);
    remote.removeConversation(id);
    expect(() => store.renameConversation(id, "新标题")).toThrow("聊天不存在");
    const second = store.newConversation().id;
    remote.removeConversation(second);
    expect(() => store.send("问题")).toThrow("聊天不存在");
    expect(mock.data.conversations).toEqual([]);
    expect(mock.data.messages).toEqual([]);
    expect(mock.bridge.start).not.toHaveBeenCalled();
  });
  it("同步通知到达前，本机置顶、切模型和保存参数保留远端修改", () => {
    const mock = memoryBridge({
      providers: [
        {
          ...provider,
          models: [
            { id: "test-model", name: "测试模型" },
            { id: "other-model", name: "另一模型" },
          ],
        },
      ],
    });
    const store = createChatStore(mock.bridge);
    const id = store.newConversation().id;
    const remote = createChatStore(mock.bridge);
    remote.renameConversation(id, "远端标题");
    remote.setPinned(id, true);
    const remoteState = JSON.parse(JSON.stringify(mock.data.conversations[0]));
    store.updateConversation({
      ...store.conversation()!,
      modelId: "other-model",
    });
    expect(mock.data.conversations[0]).toMatchObject({
      title: "远端标题",
      pinnedAt: remoteState.pinnedAt,
      updatedAt: remoteState.updatedAt,
      modelId: "other-model",
    });
    remote.renameConversation(id, "远端再次改名");
    const snapshot = store.conversation()!;
    store.updateConversation({
      ...snapshot,
      parameters: { ...snapshot.parameters, temperature: 0.4 },
    });
    expect(mock.data.conversations[0]!.title).toBe("远端再次改名");
    expect(mock.data.conversations[0]!.parameters.temperature).toBe(0.4);
    remote.renameConversation(id, "远端三改");
    store.setPinned(id, false);
    expect(mock.data.conversations[0]!.title).toBe("远端三改");
    expect(mock.data.conversations[0]!.pinnedAt).toBeUndefined();
  });
  it("同步通知到达前，切换供应商时模型按整体更新，不拼出无效组合", () => {
    const providerB = {
      ...provider,
      id: "provider-2",
      name: "另一供应商",
      models: [{ id: "test-model", name: "测试模型" }],
    };
    const mock = memoryBridge({
      providers: [
        {
          ...provider,
          models: [
            { id: "test-model", name: "测试模型" },
            { id: "model-2", name: "模型二" },
          ],
        },
        providerB,
      ],
    });
    const store = createChatStore(mock.bridge);
    const chat = store.newConversation();
    const remote = createChatStore(mock.bridge);
    remote.updateConversation({
      ...remote.state.conversations.find((item) => item.id === chat.id)!,
      providerId: provider.id,
      modelId: "model-2",
    });
    store.updateConversation({
      ...store.conversation()!,
      providerId: providerB.id,
      modelId: "test-model",
    });
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: providerB.id,
      modelId: "test-model",
    });
    store.send("切换后发送");
    expect(mock.latest().input).toMatchObject({
      providerId: providerB.id,
      model: "test-model",
    });
  });
  it("首轮标题尚未保存时置顶保留标题和时间并完成保存", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const chatId = store.newConversation().id;
    const save = vi.mocked(mock.bridge.save);
    const persist = save.getMockImplementation()!;
    save.mockImplementationOnce(persist).mockImplementationOnce(() => {
      throw new Error("会话写入失败");
    });
    store.send("问题");
    expect(store.state.unsaved[chatId]?.kind).toBe("conversation");
    expect(store.conversation()!.title).toBe("问题");
    const failedUpdatedAt = store.conversation()!.updatedAt;
    expect(mock.data.conversations[0]!.title).toBe("新聊天");
    store.setPinned(chatId, true);
    expect(mock.data.conversations[0]).toMatchObject({
      title: "问题",
      updatedAt: failedUpdatedAt,
    });
    expect(mock.data.conversations[0]!.pinnedAt).toBeGreaterThan(0);
    expect(store.state.unsaved).toEqual({});
    expect(store.conversation()!.title).toBe("问题");
  });
  it("同步通知到达前，修改模型、参数与置顶不会复活远端已删除的聊天", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const first = store.newConversation().id;
    const remote = createChatStore(mock.bridge);
    remote.removeConversation(first);
    const firstSnapshot = JSON.parse(JSON.stringify(store.conversation()!));
    expect(() =>
      store.updateConversation({
        ...firstSnapshot,
        parameters: { ...firstSnapshot.parameters, temperature: 0.2 },
      }),
    ).toThrow("聊天不存在或已被删除");
    expect(store.conversation()).toBeUndefined();
    const second = store.newConversation().id;
    remote.removeConversation(second);
    expect(() => store.setPinned(second, true)).toThrow("聊天不存在或已被删除");
    expect(mock.data.conversations).toEqual([]);
    expect(mock.data.messages).toEqual([]);
    expect(mock.bridge.start).not.toHaveBeenCalled();
  });
  it("重命名刷新排序时间，改模型或参数不刷新", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const chat = store.newConversation();
    const original = chat.updatedAt;
    vi.spyOn(Date, "now").mockReturnValue(original + 5000);
    store.updateConversation({ ...chat, modelId: provider.models[0]!.id });
    expect(store.conversation()!.updatedAt).toBe(original);
    store.updateConversation({ ...store.conversation()!, title: "改个名字" });
    expect(store.conversation()!.updatedAt).toBe(original + 5000);
    vi.restoreAllMocks();
  });
  it.each([true, false])(
    "远端删除后迟到的回复不能复活聊天或留下孤儿消息，已重载 %s",
    (refresh) => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("问题");
      const id = store.state.conversationId;
      const request = mock.latest();
      createChatStore(mock.bridge).removeConversation(id);
      if (refresh) {
        store.reload();
        expect(mock.bridge.cancel).toHaveBeenCalledWith(
          request.input.requestId,
        );
      }
      request.emit({ type: "done", status: "completed", text: "迟到" });
      expect(store.state.active[id]).toBeUndefined();
      expect(store.state.conversations).toEqual([]);
      expect(store.state.messages).toEqual([]);
      expect(mock.data.conversations).toEqual([]);
      expect(mock.data.messages).toEqual([]);
    },
  );
  it.each([true, false])(
    "后台回复保留已同步的标题和参数，已重载 %s",
    (refresh) => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("问题");
      const remote = mock.data.conversations[0]!;
      remote.title = "远端标题";
      remote.parameters.historyLimit = 3;
      if (refresh) store.reload();
      mock.latest().emit({ type: "done", status: "completed", text: "回复" });
      expect(mock.data.conversations[0]).toMatchObject({
        title: "远端标题",
        parameters: { historyLimit: 3 },
      });
      expect(store.conversation()).toEqual(mock.data.conversations[0]);
    },
  );
  it.each([true, false])(
    "完成时读取失败保留可重试的结果，重试前远端删除 %s",
    (removed) => {
      const mock = memoryBridge();
      const store = createChatStore(mock.bridge);
      store.send("问题");
      vi.mocked(mock.bridge.load).mockImplementationOnce(() => {
        throw new Error("暂时不可读");
      });
      mock.latest().emit({ type: "done", status: "completed", text: "回复" });
      expect(mock.data.messages).toHaveLength(1);
      expect(store.state.messages[1]?.content).toBe("回复");
      expect(store.state.error).toContain("暂时不可读");
      if (removed)
        createChatStore(mock.bridge).removeConversation(
          store.state.conversationId,
        );
      else mock.data.conversations[0]!.title = "远端修改";
      store.retrySaving();
      expect(store.state.unsaved).toEqual({});
      expect(mock.data.messages.map((item) => item.content)).toEqual(
        removed ? [] : ["问题", "回复"],
      );
      expect(mock.data.conversations.map((item) => item.title)).toEqual(
        removed ? [] : ["远端修改"],
      );
    },
  );
  it("云端同步刷新不覆盖进行中的流式文本", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    mock.latest().emit({ type: "delta", text: "增量" });
    store.reload();
    expect(store.state.messages.at(-1)!.content).toBe("增量");
  });
  it("待生效模型与参数只在首次发送建会话时落库，非法参数不建会话", () => {
    const mock = memoryBridge({ conversations: [], messages: [] });
    const store = createChatStore(mock.bridge);
    expect(() =>
      store.send("你好", undefined, {
        parameters: { ...defaultParameters(), temperature: 5 },
      }),
    ).toThrow("模型温度");
    expect(mock.data.conversations).toHaveLength(0);
    expect(mock.bridge.save).not.toHaveBeenCalled();
    store.send("你好", undefined, {
      providerId: provider.id,
      modelId: "test-model",
      parameters: { ...defaultParameters(), temperature: 0.5 },
    });
    expect(mock.data.conversations).toHaveLength(1);
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: provider.id,
      modelId: "test-model",
      parameters: { temperature: 0.5 },
    });
    const chatId = mock.data.conversations[0]!.id;
    mock.latest().emit({ type: "done", status: "completed", text: "好" });
    store.send("再来", undefined, {
      providerId: provider.id,
      modelId: "test-model",
      parameters: { ...defaultParameters(), temperature: 1.5 },
    });
    expect(mock.data.conversations).toHaveLength(1);
    // 已有会话忽略待生效覆盖值：继续使用会话自己的参数
    expect(mock.latest().input.parameters.temperature).toBe(0.5);
    expect(
      store.state.messages.filter((m) => m.conversationId === chatId),
    ).toHaveLength(4);
  });
  it("newConversation 应用传入的覆盖值", () => {
    const mock = memoryBridge({
      assistants: [{ ...assistant, providerId: "", modelId: "" }],
      conversations: [],
      messages: [],
    });
    const store = createChatStore(mock.bridge);
    const created = store.newConversation({
      providerId: provider.id,
      modelId: "test-model",
      parameters: { ...defaultParameters(), stream: false },
    });
    expect(created.providerId).toBe(provider.id);
    expect(created.modelId).toBe("test-model");
    expect(created.parameters.stream).toBe(false);
    expect(mock.data.conversations).toHaveLength(1);
  });
  it("消息按会话懒加载，搜索命中标题与内容，删除未打开的会话也清空消息", () => {
    const conversation = (
      id: string,
      title: string,
      assistantId = assistant.id,
    ) => ({
      id,
      assistantId,
      title,
      systemPrompt: "提示词",
      providerId: provider.id,
      modelId: "test-model",
      parameters: defaultParameters(),
      createdAt: 1,
      updatedAt: 10,
    });
    const turn = (
      turnId: string,
      conversationId: string,
      question: string,
      answer: string,
    ) => [
      {
        id: `${turnId}-u`,
        conversationId,
        turnId,
        role: "user" as const,
        content: question,
        status: "completed" as const,
        createdAt: 1,
      },
      {
        id: `${turnId}-a`,
        conversationId,
        turnId,
        role: "assistant" as const,
        content: answer,
        status: "completed" as const,
        createdAt: 2,
      },
    ];
    const mock = memoryBridge({
      assistants: [
        assistant,
        { ...assistant, id: "assistant-2", name: "另一助手" },
      ],
      conversations: [
        conversation("c1", "旅行计划"),
        conversation("c2", "代码评审", "assistant-2"),
      ],
      messages: [
        ...turn("t1", "c1", "想去杭州看西湖", "西湖很不错"),
        ...turn("t2", "c2", "帮我看看函数", "函数没问题"),
      ],
    });
    const store = createChatStore(mock.bridge);
    expect(mock.bridge.loadMessages).not.toHaveBeenCalled();
    expect(store.state.messages).toHaveLength(0);
    store.selectConversation("c1");
    expect(mock.bridge.loadMessages).toHaveBeenCalledWith("c1");
    expect(mock.bridge.loadMessages).toHaveBeenCalledTimes(1);
    expect(store.state.messages.map((item) => item.id)).toEqual([
      "t1-u",
      "t1-a",
    ]);
    expect(store.searchConversations(assistant.id, "旅行").ids.has("c1")).toBe(
      true,
    );
    expect(
      store.searchConversations(assistant.id, "西湖").snippets.get("c1"),
    ).toContain("西湖");
    expect(store.searchConversations(assistant.id, "函数").ids.size).toBe(0);
    expect(store.searchConversations("assistant-2", "函数").ids.has("c2")).toBe(
      true,
    );
    store.removeConversation("c2");
    expect(mock.data.messages.map((item) => item.id)).toEqual(["t1-u", "t1-a"]);
    expect(mock.bridge.removeConversationMessages).toHaveBeenCalledWith("c2");
  });
  it("助手默认参数用于新聊天，校验失败拒绝保存且不影响已有聊天", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const translator = {
      ...store.state.assistants[0]!,
      parameters: {
        ...defaultParameters(),
        historyLimit: 0,
        stream: false,
      },
    };
    store.saveAssistant(translator);
    expect(mock.data.assistants[0]!.parameters).toMatchObject({
      historyLimit: 0,
      stream: false,
    });
    const first = store.newConversation();
    expect(first.parameters).toMatchObject({
      historyLimit: 0,
      stream: false,
    });
    // 修改助手默认只影响之后新建的聊天
    store.saveAssistant({
      ...translator,
      parameters: { ...defaultParameters(), historyLimit: 2 },
    });
    expect(store.conversation()!.parameters.historyLimit).toBe(0);
    const second = store.newConversation();
    expect(second.parameters.historyLimit).toBe(2);
    // 聊天内改参数不改助手默认
    store.updateConversation({
      ...second,
      parameters: { ...second.parameters, historyLimit: 5 },
    });
    expect(mock.data.assistants[0]!.parameters?.historyLimit).toBe(2);
    // 非法默认参数拒绝保存
    expect(() =>
      store.saveAssistant({
        ...translator,
        parameters: { ...defaultParameters(), temperature: 3 },
      }),
    ).toThrow("模型温度");
  });
  it("无会话发送按助手默认参数校验，非法时不创建聊天", () => {
    const mock = memoryBridge({
      assistants: [
        {
          ...assistant,
          parameters: { ...defaultParameters(), maxTokens: 8 },
        },
      ],
    });
    const store = createChatStore(mock.bridge);
    expect(() => store.send("你好")).toThrow("最大 Token 数");
    expect(mock.data.conversations).toHaveLength(0);
  });
  it("批量软删立即从列表隐藏且不动数据库，到点才真正删除", () => {
    vi.useFakeTimers();
    const mock = memoryBridge({
      conversations: [
        seedChat("c1", "会话一", 20),
        seedChat("c2", "会话二", 10),
      ],
      messages: [seedMsg("m1", "c1"), seedMsg("m2", "c2")],
    });
    const store = createChatStore(mock.bridge);
    store.selectConversation("c1");
    expect(store.softDeleteConversations(["c1", "c2"])).toEqual(["c1", "c2"]);
    expect(store.state.conversations).toHaveLength(0);
    expect(store.state.conversationId).toBe("");
    // 库里记录原样保留，撤销窗口内仍可恢复
    expect(mock.data.conversations.map((item) => item.id)).toEqual([
      "c1",
      "c2",
    ]);
    expect(mock.data.messages).toHaveLength(2);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    expect(Object.keys(store.state.pendingDelete).sort()).toEqual(["c1", "c2"]);
    expect(localStorage.getItem("qingwen:pending-delete")).toContain("c1");
    vi.advanceTimersByTime(7999);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mock.data.conversations).toHaveLength(0);
    expect(mock.data.messages).toHaveLength(0);
    expect(store.state.pendingDelete).toEqual({});
    expect(localStorage.getItem("qingwen:pending-delete")).toBeNull();
    store.dispose();
    vi.useRealTimers();
  });
  it("撤销时读取失败也必须取消硬删，重开后只清理未撤销的聊天", () => {
    vi.useFakeTimers();
    try {
      const mock = memoryBridge({
        conversations: [seedChat("c1", "保留", 20), seedChat("c2", "删除", 10)],
        messages: [seedMsg("m1", "c1"), seedMsg("m2", "c2")],
      });
      const store = createChatStore(mock.bridge);
      store.softDeleteConversations(["c1", "c2"]);
      vi.mocked(mock.bridge.load).mockImplementationOnce(() => {
        throw new Error("暂时不可读");
      });
      store.undoDelete(["c1"]);
      expect(localStorage.getItem("qingwen:pending-delete")).not.toContain(
        "c1",
      );
      vi.advanceTimersByTime(9000);
      store.dispose();
      const reopened = createChatStore(mock.bridge);
      expect(reopened.state.conversations.map((item) => item.id)).toEqual([
        "c1",
      ]);
      expect(mock.data.messages.map((item) => item.id)).toEqual(["m1"]);
      reopened.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
  it("撤销登记写入失败先停删，恢复存储后重新读取并取消重启补删", () => {
    vi.useFakeTimers();
    try {
      const mock = memoryBridge({
        conversations: [seedChat("c1", "保留", 20)],
      });
      const store = createChatStore(mock.bridge);
      store.softDeleteConversations(["c1"]);
      vi.spyOn(Storage.prototype, "removeItem").mockImplementationOnce(() => {
        throw new Error("本机存储不可用");
      });
      store.undoDelete(["c1"]);
      expect(store.state.error).toContain("请勿关闭窗口");
      vi.advanceTimersByTime(9000);
      store.reload();
      expect(store.state.fatalError).toBe(false);
      expect(createChatStore(mock.bridge).state.conversations).toHaveLength(1);
      expect(mock.bridge.remove).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
  it("撤销恢复未 purge 的会话，已 purge 的 id 被忽略", () => {
    vi.useFakeTimers();
    const mock = memoryBridge({
      conversations: [
        seedChat("c1", "会话一", 20),
        seedChat("c2", "会话二", 10),
      ],
      messages: [seedMsg("m1", "c1")],
    });
    const store = createChatStore(mock.bridge);
    store.softDeleteConversations(["c1", "c2"]);
    vi.advanceTimersByTime(8000);
    expect(store.state.pendingDelete).toEqual({});
    // 已经落库删除，撤销无能为力
    expect(store.undoDelete(["c1", "c2"])).toEqual([]);
    expect(store.state.conversations).toHaveLength(0);

    const second = memoryBridge({
      conversations: [seedChat("c3", "会话三", 30)],
      messages: [seedMsg("m3", "c3")],
    });
    const reopened = createChatStore(second.bridge);
    reopened.softDeleteConversations(["c3"]);
    expect(reopened.undoDelete(["c3", "missing"])).toEqual(["c3"]);
    expect(reopened.state.conversations.map((item) => item.id)).toEqual(["c3"]);
    expect(second.bridge.remove).not.toHaveBeenCalled();
    // 撤销后重新读回消息，列表恢复可继续对话
    expect(reopened.state.messages.map((item) => item.id)).toEqual(["m3"]);
    expect(reopened.state.pendingDelete).toEqual({});
    reopened.dispose();
    store.dispose();
    vi.useRealTimers();
  });
  it("extendPurge 延长合并批次的 purgeAt，且不会复活已 purge 的记录", () => {
    vi.useFakeTimers();
    const mock = memoryBridge({
      conversations: [
        seedChat("c1", "会话一", 20),
        seedChat("c2", "会话二", 10),
      ],
      messages: [],
    });
    const store = createChatStore(mock.bridge);
    store.softDeleteConversations(["c1"]);
    vi.advanceTimersByTime(4000);
    store.softDeleteConversations(["c2"]);
    store.extendPurge(["c1", "c2"], Date.now() + 8000);
    vi.advanceTimersByTime(4000);
    // c1 原本第 8 秒到点，现已延长到第 12 秒
    expect(mock.data.conversations.map((item) => item.id)).toEqual([
      "c1",
      "c2",
    ]);
    expect(store.undoDelete(["c1", "c2"])).toEqual(["c1", "c2"]);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    store.dispose();

    const expired = memoryBridge({
      conversations: [seedChat("c3", "会话三", 30)],
      messages: [],
    });
    const secondStore = createChatStore(expired.bridge);
    secondStore.softDeleteConversations(["c3"]);
    vi.advanceTimersByTime(8000);
    expect(expired.data.conversations).toHaveLength(0);
    secondStore.extendPurge(["c3"], Date.now() + 8000);
    expect(Object.keys(secondStore.state.pendingDelete)).toEqual([]);
    secondStore.dispose();
    vi.useRealTimers();
  });
  it("重载与重开都不会让待删除会话复活", () => {
    const mock = memoryBridge({
      conversations: [
        seedChat("c1", "会话一", 20),
        seedChat("c2", "会话二", 10),
      ],
      messages: [],
    });
    const store = createChatStore(mock.bridge);
    store.softDeleteConversations(["c1"]);
    // 云同步拉取随时会触发 reload
    store.reload();
    expect(store.state.conversations.map((item) => item.id)).toEqual(["c2"]);
    store.dispose();
    const reopened = createChatStore(mock.bridge);
    expect(reopened.state.conversations.map((item) => item.id)).toEqual(["c2"]);
    expect(Object.keys(reopened.state.pendingDelete)).toEqual(["c1"]);
    reopened.dispose();
  });
  it("purge 失败保留条目，下次重载重试", () => {
    const mock = memoryBridge({
      conversations: [seedChat("c1", "会话一", 20)],
      messages: [],
    });
    const store = createChatStore(mock.bridge);
    store.softDeleteConversations(["c1"]);
    // 把 purgeAt 推到过去，模拟到点
    store.state.pendingDelete["c1"]!.purgeAt = Date.now() - 1;
    vi.mocked(mock.bridge.removeConversationMessages).mockImplementationOnce(
      () => {
        throw new Error("数据库暂时不可用");
      },
    );
    expect(store.purgeExpired()).toEqual([]);
    expect(Object.keys(store.state.pendingDelete)).toEqual(["c1"]);
    expect(store.state.error).toContain("数据库暂时不可用");
    expect(mock.data.conversations).toHaveLength(1);
    store.dispose();
  });
  it("删除助手时立即硬删其待删除会话，不留给 purge", () => {
    const second = { ...assistant, id: "assistant-2", name: "第二助手" };
    const mock = memoryBridge({
      assistants: [assistant, second],
      conversations: [
        seedChat("c1", "会话一", 20),
        { ...seedChat("c2", "会话二", 10), assistantId: second.id },
      ],
      messages: [seedMsg("m1", "c1"), seedMsg("m2", "c2")],
    });
    const store = createChatStore(mock.bridge);
    store.softDeleteConversations(["c1"]);
    expect(mock.data.conversations).toHaveLength(2);
    store.removeAssistant(assistant.id);
    expect(mock.data.conversations.map((item) => item.id)).toEqual(["c2"]);
    expect(mock.data.messages.map((item) => item.id)).toEqual(["m2"]);
    expect(store.state.pendingDelete).toEqual({});
    expect(localStorage.getItem("qingwen:pending-delete")).toBeNull();
    store.dispose();
  });
  it("生成中的会话不进入待删除", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    store.send("问题");
    const chatId = store.state.conversationId;
    expect(store.state.active[chatId]).toBeTruthy();
    expect(store.softDeleteConversations([chatId])).toEqual([]);
    expect(store.state.conversations).toHaveLength(1);
    expect(store.state.pendingDelete).toEqual({});
    store.dispose();
  });
});
