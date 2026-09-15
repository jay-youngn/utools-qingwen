import { reactive } from "vue";
import {
  contextMessages,
  createConversation,
  makeId,
  validateParameters,
  validateProvider,
} from "./domain";
import type {
  Assistant,
  Bridge,
  Conversation,
  GenerationEvent,
  Message,
  Provider,
  RecordKind,
  RecordValue,
} from "./types";

export function createChatStore(bridge: Bridge) {
  let initialized = false;
  const state = reactive({
    providers: [] as Provider[],
    assistants: [] as Assistant[],
    conversations: [] as Conversation[],
    messages: [] as Message[],
    assistantId: "",
    conversationId: "",
    error: "",
    fatalError: false,
    active: {} as Record<
      string,
      { requestId: string; messageId: string; providerId: string }
    >,
    unsaved: {} as Record<string, { kind: RecordKind; value: RecordValue }>,
  });
  function report(error: unknown) {
    state.error = error instanceof Error ? error.message : String(error);
  }
  function reload() {
    try {
      const snapshot = bridge.load();
      if (!snapshot.assistants.length) {
        const initial: Assistant = {
          id: makeId(),
          name: "通用助手",
          systemPrompt: "你是一个乐于助人的 AI 助手。",
          providerId: "",
          modelId: "",
          createdAt: Date.now(),
        };
        bridge.save("assistant", initial);
        snapshot.assistants.push(initial);
      }
      const activeIds = new Set(Object.keys(state.active));
      const pendingIds = new Set(Object.keys(state.unsaved));
      const merge = <T extends { id: string }>(
        incoming: T[],
        current: T[],
        retain: (record: T) => boolean,
      ) => [
        ...incoming.filter(
          (item) =>
            !current.some(
              (existing) => existing.id === item.id && retain(existing),
            ),
        ),
        ...current.filter(retain),
      ];
      state.providers = snapshot.providers;
      state.assistants = snapshot.assistants;
      state.conversations = merge(
        snapshot.conversations,
        state.conversations,
        (c) => activeIds.has(c.id) || pendingIds.has(c.id),
      );
      state.messages = merge(
        snapshot.messages,
        state.messages,
        (m) => activeIds.has(m.conversationId) || pendingIds.has(m.id),
      ).sort((a, b) => a.createdAt - b.createdAt);
      if (!state.assistants.some((item) => item.id === state.assistantId))
        state.assistantId = state.assistants[0]?.id || "";
      if (
        !state.conversations.some(
          (item) =>
            item.id === state.conversationId &&
            item.assistantId === state.assistantId,
        )
      )
        state.conversationId = "";
      state.fatalError = false;
      state.error = "";
      if (!initialized) {
        recoverInterrupted();
        initialized = true;
      }
    } catch (error) {
      report(error);
      state.fatalError = true;
    }
  }
  function persist(kind: RecordKind, value: RecordValue) {
    bridge.save(kind, JSON.parse(JSON.stringify(value)));
    delete state.unsaved[value.id];
  }
  function persistTerminal(kind: RecordKind, value: RecordValue) {
    try {
      persist(kind, value);
    } catch (error) {
      state.unsaved[value.id] = {
        kind,
        value: JSON.parse(JSON.stringify(value)),
      };
      report(error);
    }
  }
  function retrySaving() {
    state.error = "";
    for (const entry of Object.values(state.unsaved)) {
      try {
        persist(entry.kind, entry.value);
      } catch (error) {
        report(error);
        break;
      }
    }
  }
  function assistant() {
    return state.assistants.find((item) => item.id === state.assistantId);
  }
  function conversation() {
    return state.conversations.find((item) => item.id === state.conversationId);
  }
  function selectAssistant(id: string) {
    state.assistantId = id;
    state.conversationId =
      [...state.conversations]
        .filter((item) => item.assistantId === id)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id || "";
  }
  function newConversation() {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    const selected = assistant();
    if (!selected) throw new Error("请先创建助手");
    const created = createConversation(selected);
    persist("conversation", created);
    state.conversations.push(created);
    state.conversationId = created.id;
    return state.conversations.find((item) => item.id === created.id)!;
  }
  function updateConversation(value: Conversation) {
    const index = state.conversations.findIndex((item) => item.id === value.id);
    if (index < 0) throw new Error("聊天不存在");
    persist("conversation", value);
    state.conversations[index] = JSON.parse(JSON.stringify(value));
  }
  function saveAssistant(value: Assistant) {
    if (!value.name.trim()) throw new Error("请输入助手名称");
    if (
      value.providerId &&
      !state.providers.some(
        (p) =>
          p.id === value.providerId &&
          p.models.some((m) => m.id === value.modelId),
      )
    )
      throw new Error("请选择有效的默认模型");
    const saved = { ...value, name: value.name.trim() };
    persist("assistant", saved);
    const index = state.assistants.findIndex((item) => item.id === saved.id);
    if (index < 0) state.assistants.push(saved);
    else state.assistants[index] = saved;
  }
  function saveProvider(value: Provider, newKey?: string) {
    const cleaned = {
      ...value,
      name: value.name.trim(),
      baseUrl: value.baseUrl.trim().replace(/\/+$/, ""),
      models: value.models.map((m) => ({
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim(),
      })),
    };
    const invalid = validateProvider(cleaned);
    if (invalid) throw new Error(invalid);
    const references = [...state.assistants, ...state.conversations].filter(
      (item) => item.providerId === value.id,
    );
    if (
      references.some(
        (item) => !cleaned.models.some((model) => model.id === item.modelId),
      )
    )
      throw new Error("模型仍被助手或聊天引用，请先更换其模型");
    if (
      Object.values(state.active).some(
        (request) => request.providerId === value.id,
      )
    )
      throw new Error("此供应商仍有请求进行中，请等待完成或停止后再修改");
    const saved = bridge.saveProvider(cleaned, newKey);
    const index = state.providers.findIndex((item) => item.id === saved.id);
    if (index < 0) state.providers.push(saved);
    else state.providers[index] = saved;
  }
  function removeProvider(id: string) {
    if (
      [...state.assistants, ...state.conversations].some(
        (item) => item.providerId === id,
      )
    )
      throw new Error("供应商仍被助手或聊天引用，请先更换其模型");
    if (
      Object.values(state.active).some((request) => request.providerId === id)
    )
      throw new Error("此供应商仍有请求进行中");
    bridge.removeProvider(id);
    state.providers = state.providers.filter((item) => item.id !== id);
  }
  function stop(id: string) {
    const active = state.active[id];
    if (active) bridge.cancel(active.requestId);
  }
  function removeConversation(id: string) {
    stop(id);
    const messages = state.messages.filter(
      (item) => item.conversationId === id,
    );
    for (const message of messages) {
      bridge.remove("message", message.id);
      delete state.unsaved[message.id];
      state.messages = state.messages.filter((item) => item.id !== message.id);
    }
    bridge.remove("conversation", id);
    delete state.unsaved[id];
    state.conversations = state.conversations.filter((item) => item.id !== id);
    if (state.conversationId === id) state.conversationId = "";
  }
  function removeAssistant(id: string) {
    if (state.assistants.length === 1) throw new Error("请至少保留一个助手");
    for (const chat of state.conversations.filter(
      (item) => item.assistantId === id,
    ))
      removeConversation(chat.id);
    bridge.remove("assistant", id);
    state.assistants = state.assistants.filter((item) => item.id !== id);
    if (state.assistantId === id) selectAssistant(state.assistants[0]!.id);
  }
  function send(content: string, retryMessageId?: string) {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    let chat = conversation();
    const selected = assistant();
    const providerId = chat?.providerId ?? selected?.providerId;
    const modelId = chat?.modelId ?? selected?.modelId;
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider || !provider.models.some((model) => model.id === modelId))
      throw new Error("请先添加供应商并选择模型");
    if (!chat) chat = newConversation();
    if (state.active[chat.id]) throw new Error("当前聊天正在生成回复");
    if (
      Object.values(state.unsaved).some(
        (entry) =>
          ("conversationId" in entry.value
            ? entry.value.conversationId
            : entry.value.id) === chat!.id,
      )
    )
      throw new Error("当前聊天有未保存数据，请先重试保存");
    const invalid = validateParameters(chat.parameters, provider.protocol);
    if (invalid) throw new Error(invalid);
    if (!retryMessageId && !content.trim()) return;
    const chatId = chat.id;
    let user: Message;
    let reply: Message;
    if (retryMessageId) {
      const oldReply = state.messages.find(
        (item) =>
          item.id === retryMessageId &&
          item.conversationId === chatId &&
          item.role === "assistant",
      );
      const oldUser =
        oldReply &&
        state.messages.find(
          (item) => item.turnId === oldReply.turnId && item.role === "user",
        );
      const latest = state.messages
        .filter((item) => item.conversationId === chatId)
        .at(-1);
      if (
        !oldReply ||
        !oldUser ||
        latest?.id !== oldReply.id ||
        oldReply.status === "completed"
      )
        throw new Error("仅可重试最后一次未完成的回复");
      user = oldUser;
      reply = {
        ...oldReply,
        content: "",
        status: "generating",
        error: undefined,
        reason: undefined,
      };
      // Remove the previous terminal result before retrying; a crash cannot resurrect it as the new answer.
      bridge.remove("message", oldReply.id);
      state.messages[state.messages.indexOf(oldReply)] = reply;
    } else {
      // Preserve conversation order after a clock adjustment or an immediate reply.
      const lastMessage = state.messages
        .filter((message) => message.conversationId === chatId)
        .at(-1);
      const now = Math.max(Date.now(), (lastMessage?.createdAt ?? 0) + 1);
      user = {
        id: makeId(),
        conversationId: chatId,
        turnId: makeId(),
        role: "user",
        content: content.trim(),
        status: "completed",
        createdAt: now,
      };
      reply = {
        id: makeId(),
        conversationId: chatId,
        turnId: user.turnId,
        role: "assistant",
        content: "",
        status: "generating",
        createdAt: now + 1,
      };
      persist("message", user);
      state.messages.push(user, reply);
    }
    if (chat.title === "新聊天")
      chat.title = user.content.replace(/\s+/g, " ").slice(0, 24);
    chat.updatedAt = Date.now();
    persistTerminal("conversation", chat);
    const requestId = makeId();
    state.active[chatId] = {
      requestId,
      messageId: reply.id,
      providerId: provider.id,
    };
    function receive(event: GenerationEvent) {
      if (state.active[chatId]?.requestId !== requestId) return;
      const message = state.messages.find((item) => item.id === reply.id);
      if (!message) return;
      if (event.type === "delta") {
        message.content += event.text;
        return;
      }
      if (event.type === "done") {
        message.content = event.text;
        message.status = event.status;
        message.reason = event.reason;
      } else if (event.type === "error") {
        message.status = "error";
        message.error = event.error.message;
      } else message.status = "cancelled";
      delete state.active[chatId];
      persistTerminal("message", message);
      const currentChat = state.conversations.find(
        (item) => item.id === chatId,
      );
      if (currentChat) {
        currentChat.updatedAt = Date.now();
        persistTerminal("conversation", currentChat);
      }
    }
    try {
      bridge.start(
        {
          requestId,
          providerId: provider.id,
          model: modelId!,
          instructions: chat.systemPrompt,
          messages: contextMessages(
            state.messages,
            user,
            chat.parameters.historyLimit,
          ),
          parameters: { ...chat.parameters },
        },
        receive,
      );
    } catch (error) {
      receive({
        type: "error",
        error: {
          code: "start_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
  // An unmatched saved user message means the process ended before an assistant result was saved.
  function recoverInterrupted() {
    for (const user of [...state.messages].filter(
      (message) => message.role === "user",
    )) {
      if (
        state.messages.some(
          (message) =>
            message.turnId === user.turnId && message.role === "assistant",
        )
      )
        continue;
      const reply: Message = {
        id: makeId(),
        conversationId: user.conversationId,
        turnId: user.turnId,
        role: "assistant",
        content: "",
        status: "cancelled",
        createdAt: user.createdAt + 1,
        reason: "插件已关闭，生成中断",
      };
      state.messages.push(reply);
      persistTerminal("message", reply);
    }
    state.messages.sort((a, b) => a.createdAt - b.createdAt);
  }
  reload();
  return {
    state,
    report,
    reload,
    retrySaving,
    assistant,
    conversation,
    selectAssistant,
    newConversation,
    updateConversation,
    saveAssistant,
    saveProvider,
    removeProvider,
    removeConversation,
    removeAssistant,
    send,
    stop,
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
