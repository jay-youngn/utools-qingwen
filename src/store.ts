import { reactive } from "vue";
import {
  readLastAssistantId,
  readLastConversationByAssistant,
  writeLastAssistantId,
  writeLastConversationByAssistant,
} from "./preferences";
import {
  PURGE_DELAY,
  readPendingDelete,
  writePendingDelete,
} from "./pendingDelete";
import type { PendingDeleteMap } from "./pendingDelete";
import {
  assistantParameters,
  contextMessages,
  createConversation,
  defaultParameters,
  makeId,
  validateParameters,
  validateProvider,
} from "./domain";
import type {
  Assistant,
  Bridge,
  ConnectionTestResult,
  Conversation,
  ConversationOverrides,
  GenerationEvent,
  Message,
  MessageHit,
  ModelTarget,
  Provider,
  RecordKind,
  RecordValue,
  Snapshot,
} from "./types";

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => sameValue(left[key], right[key]));
}

export function createChatStore(bridge: Bridge) {
  let initialized = false;
  let lastConversations = readLastConversationByAssistant();
  // Only conversations the user actually opened (plus active ones) keep their messages in memory.
  const loadedConversations = new Set<string>();
  let messageIndex: Map<string, Message[]> | null = null;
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
    unread: new Set<string>(),
    unsaved: {} as Record<
      string,
      { kind: RecordKind; value: RecordValue; baseTitle?: string }
    >,
    /** 软删后等待硬删的会话；库中记录仍在，只是从列表隐藏。 */
    pendingDelete: readPendingDelete() as PendingDeleteMap,
  });
  const purgeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let undoNotPersisted = false;
  function persistPending() {
    const saved = writePendingDelete(
      JSON.parse(JSON.stringify(state.pendingDelete)),
    );
    if (saved) undoNotPersisted = false;
    return saved;
  }
  function cancelPurgeTimer(id: string) {
    const timer = purgeTimers.get(id);
    if (timer) clearTimeout(timer);
    purgeTimers.delete(id);
  }
  function schedulePurge(id: string, purgeAt: number) {
    cancelPurgeTimer(id);
    purgeTimers.set(
      id,
      setTimeout(
        () => {
          purgeTimers.delete(id);
          purgeExpired();
        },
        Math.max(0, purgeAt - Date.now()),
      ),
    );
  }
  function report(error: unknown) {
    state.error = error instanceof Error ? error.message : String(error);
  }
  function invalidateMessages() {
    messageIndex = null;
  }
  function messagesOf(conversationId: string): Message[] {
    if (!messageIndex) {
      const map = new Map<string, Message[]>();
      for (const message of state.messages) {
        let list = map.get(message.conversationId);
        if (!list) map.set(message.conversationId, (list = []));
        list.push(message);
      }
      messageIndex = map;
    }
    return messageIndex.get(conversationId) ?? [];
  }
  function unansweredMessages(conversationId: string) {
    if (state.active[conversationId]) return [];
    const list = state.messages.filter(
      (message) => message.conversationId === conversationId,
    );
    const answered = new Set(
      list
        .filter((message) => message.role === "assistant")
        .map((message) => message.turnId),
    );
    // A synced question may still be generating elsewhere; never persist a guessed terminal result.
    return list.filter(
      (message) => message.role === "user" && !answered.has(message.turnId),
    );
  }
  function ensureLoaded(conversationId: string) {
    if (!conversationId || loadedConversations.has(conversationId)) return;
    loadedConversations.add(conversationId);
    let incoming: Message[];
    try {
      incoming = bridge.loadMessages(conversationId);
    } catch (error) {
      loadedConversations.delete(conversationId);
      throw error;
    }
    const existing = state.messages.filter(
      (message) => message.conversationId === conversationId,
    );
    const existingIds = new Set(existing.map((message) => message.id));
    const merged = [
      ...incoming.filter((message) => !existingIds.has(message.id)),
      ...existing,
    ].sort((a, b) => a.createdAt - b.createdAt);
    state.messages = [
      ...state.messages.filter(
        (message) => message.conversationId !== conversationId,
      ),
      ...merged,
    ].sort((a, b) => a.createdAt - b.createdAt);
    invalidateMessages();
  }
  function rememberConversation(assistantId: string, conversationId: string) {
    lastConversations = {
      ...lastConversations,
      [assistantId]: conversationId,
    };
    writeLastConversationByAssistant(lastConversations);
  }
  function forgetConversation(id: string) {
    for (const [assistantId, selected] of Object.entries(lastConversations)) {
      if (selected !== id) continue;
      delete lastConversations[assistantId];
      writeLastConversationByAssistant(lastConversations);
    }
  }
  function commitSelection(
    assistantId: string,
    conversationId: string,
    remember = true,
  ) {
    state.assistantId = assistantId;
    state.conversationId = conversationId;
    writeLastAssistantId(assistantId);
    if (remember) rememberConversation(assistantId, conversationId);
    state.unread.delete(conversationId);
  }
  function select(assistantId: string, conversationId: string) {
    if (!state.assistants.some((item) => item.id === assistantId))
      throw new Error("助手不存在或已被删除");
    if (conversationId) {
      if (
        !state.conversations.some(
          (item) =>
            item.id === conversationId && item.assistantId === assistantId,
        ) ||
        state.pendingDelete[conversationId]
      )
        throw new Error("聊天不存在");
      ensureLoaded(conversationId);
    }
    commitSelection(assistantId, conversationId);
  }
  // Generation can change the timestamp and first-turn title, never model settings or pins.
  function mergePendingChat(incoming: Conversation) {
    const pending = state.unsaved[incoming.id];
    if (pending?.kind !== "conversation" || !("title" in pending.value))
      return incoming;
    const merged = {
      ...incoming,
      title:
        pending.baseTitle === undefined || pending.baseTitle === incoming.title
          ? pending.value.title
          : incoming.title,
      updatedAt: Math.max(incoming.updatedAt, pending.value.updatedAt),
    };
    pending.value = merged;
    return merged;
  }
  function discardConversation(id: string) {
    // cancel() may synchronously emit a terminal event.
    const request = state.active[id];
    delete state.active[id];
    if (request) bridge.cancel(request.requestId);
    loadedConversations.delete(id);
    for (const { value } of Object.values(state.unsaved))
      if ("conversationId" in value && value.conversationId === id)
        delete state.unsaved[value.id];
    delete state.unsaved[id];
    state.messages = state.messages.filter(
      (item) => item.conversationId !== id,
    );
    invalidateMessages();
    state.unread.delete(id);
    state.conversations = state.conversations.filter((item) => item.id !== id);
    if (state.conversationId === id) commitSelection(state.assistantId, "");
    else forgetConversation(id);
  }
  function reload() {
    try {
      if (undoNotPersisted && !persistPending())
        throw new Error(
          "撤销记录尚未保存，请勿关闭窗口，恢复本机存储后重新读取",
        );
      const snapshot = bridge.load();
      if (!snapshot.assistants.length) {
        const initial: Assistant = {
          id: makeId(),
          name: "通用助手",
          systemPrompt: "你是一个乐于助人的 AI 助手。",
          providerId: "",
          modelId: "",
          parameters: defaultParameters(),
          createdAt: Date.now(),
        };
        bridge.save("assistant", initial);
        snapshot.assistants.push(initial);
      }
      const incomingChats = new Map(
        snapshot.conversations.map((item) => [item.id, item]),
      );
      for (const id of Object.keys(state.active))
        if (!incomingChats.has(id)) discardConversation(id);
      for (const { kind, value } of Object.values(state.unsaved)) {
        const id = "conversationId" in value ? value.conversationId : value.id;
        if (kind !== "assistant" && !incomingChats.has(id))
          delete state.unsaved[value.id];
      }
      // Soft-deleted chats stay in the database until purge; never let a reload resurrect them.
      const hiddenIds = new Set(Object.keys(state.pendingDelete));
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
      state.conversations = snapshot.conversations
        .filter((item) => !hiddenIds.has(item.id))
        .map(mergePendingChat);
      const stillExists = new Set(state.conversations.map((item) => item.id));
      for (const id of [...loadedConversations])
        if (!stillExists.has(id)) loadedConversations.delete(id);
      const incomingMessages: Message[] = [];
      for (const id of loadedConversations)
        incomingMessages.push(...bridge.loadMessages(id));
      state.messages = merge(
        incomingMessages,
        state.messages,
        (m) =>
          state.active[m.conversationId]?.messageId === m.id ||
          !!state.unsaved[m.id],
      ).sort((a, b) => a.createdAt - b.createdAt);
      invalidateMessages();
      const currentAssistantExists = state.assistants.some(
        (item) => item.id === state.assistantId,
      );
      if (!initialized || !currentAssistantExists) {
        const saved = readLastAssistantId();
        const restored = state.assistants.some((item) => item.id === saved)
          ? saved
          : state.assistants[0]?.id || "";
        const remembered = lastConversations[restored];
        const target = state.conversations.find(
          (item) => item.id === remembered && item.assistantId === restored,
        );
        if (target) ensureLoaded(target.id);
        commitSelection(
          restored,
          target?.id || "",
          Boolean(target) || remembered === "",
        );
      } else if (
        state.conversationId &&
        !state.conversations.some(
          (item) =>
            item.id === state.conversationId &&
            item.assistantId === state.assistantId,
        )
      ) {
        commitSelection(state.assistantId, "");
      }
      const known = new Map(incomingChats);
      for (const chat of state.conversations) known.set(chat.id, chat);
      const retained = Object.entries(lastConversations).filter(
        ([assistantId, id]) =>
          state.assistants.some((item) => item.id === assistantId) &&
          (!id || known.get(id)?.assistantId === assistantId),
      );
      if (retained.length !== Object.keys(lastConversations).length) {
        lastConversations = Object.fromEntries(retained);
        writeLastConversationByAssistant(lastConversations);
      }
      for (const id of state.unread)
        if (!known.has(id)) state.unread.delete(id);
      state.fatalError = false;
      state.error = "";
      if (!initialized) initialized = true;
      // Pending entries survive restarts: re-arm their timers and hard-delete the expired ones.
      purgeExpired();
    } catch (error) {
      report(error);
      state.fatalError = true;
    }
  }
  function persist(kind: RecordKind, value: RecordValue) {
    bridge.save(kind, JSON.parse(JSON.stringify(value)));
    delete state.unsaved[value.id];
  }
  function keepUnsaved(
    kind: RecordKind,
    value: RecordValue,
    baseTitle?: string,
  ) {
    state.unsaved[value.id] = {
      kind,
      value: JSON.parse(JSON.stringify(value)),
      baseTitle,
    };
  }
  function persistTerminal(
    kind: RecordKind,
    value: RecordValue,
    baseTitle?: string,
  ) {
    try {
      persist(kind, value);
    } catch (error) {
      keepUnsaved(kind, value, baseTitle);
      report(error);
    }
  }
  function latestChat(id: string) {
    const incoming = bridge.load().conversations.find((item) => item.id === id);
    if (!incoming) {
      discardConversation(id);
      return;
    }
    const current = mergePendingChat(incoming);
    const index = state.conversations.findIndex((item) => item.id === id);
    if (index !== -1) state.conversations[index] = current;
    return current;
  }
  function retrySaving() {
    if (!state.fatalError) state.error = "";
    for (const key of Object.keys(state.unsaved)) {
      const entry = state.unsaved[key];
      if (!entry) continue;
      try {
        const id =
          "conversationId" in entry.value
            ? entry.value.conversationId
            : entry.value.id;
        if (entry.kind !== "assistant" && !latestChat(id)) continue;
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
    if (!state.assistants.some((item) => item.id === id)) return;
    const remembered = lastConversations[id];
    const target = state.conversations.find(
      (item) => item.id === remembered && item.assistantId === id,
    );
    const latest = [...state.conversations]
      .filter((item) => item.assistantId === id)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))[0];
    select(id, remembered === "" ? "" : target?.id || latest?.id || "");
  }
  function selectConversation(id: string) {
    const target = state.conversations.find((item) => item.id === id);
    if (!target) throw new Error("聊天不存在");
    select(target.assistantId, id);
  }
  function selectAssistantDraft() {
    select(state.assistantId, "");
  }
  function canReuseCurrentConversation() {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    const current = conversation();
    if (
      !current ||
      current.assistantId !== state.assistantId ||
      state.pendingDelete[current.id]
    )
      return false;
    ensureLoaded(current.id);
    return !state.active[current.id] && messagesOf(current.id).length === 0;
  }
  function newConversation(overrides?: ConversationOverrides) {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    const selected = assistant();
    if (!selected) throw new Error("请先创建助手");
    const base = createConversation(selected);
    const created: Conversation = {
      ...base,
      providerId: overrides?.providerId ?? base.providerId,
      modelId: overrides?.modelId ?? base.modelId,
      parameters: overrides?.parameters
        ? { ...overrides.parameters }
        : base.parameters,
    };
    persist("conversation", created);
    state.conversations.push(created);
    loadedConversations.add(created.id);
    // A brand new conversation has no messages yet, so there is nothing to load.
    commitSelection(created.assistantId, created.id);
    return state.conversations.find((item) => item.id === created.id)!;
  }
  function updateConversation(value: Conversation) {
    const index = state.conversations.findIndex((item) => item.id === value.id);
    if (index < 0) throw new Error("聊天不存在");
    const baseline = state.conversations[index]!;
    // Read the latest synced record and apply only the fields this action
    // actually changed, so untouched remote edits and deletions are respected.
    const latest = bridge
      .load()
      .conversations.find((item) => item.id === value.id);
    if (!latest) {
      discardConversation(value.id);
      throw new Error("聊天不存在或已被删除，未保存");
    }
    const merged = mergePendingChat(latest);
    const next: Conversation = { ...merged };
    let changed = false;
    let renamed = false;
    if (!sameValue(value.assistantId, baseline.assistantId)) {
      next.assistantId = value.assistantId;
      changed = true;
    }
    if (!sameValue(value.title, baseline.title)) {
      next.title = value.title;
      renamed = true;
      changed = true;
    }
    if (!sameValue(value.systemPrompt, baseline.systemPrompt)) {
      next.systemPrompt = value.systemPrompt;
      changed = true;
    }
    // Provider and model must move together: merging them separately can pair
    // a local provider with a remotely changed model that provider lacks.
    if (
      !sameValue(value.providerId, baseline.providerId) ||
      !sameValue(value.modelId, baseline.modelId)
    ) {
      next.providerId = value.providerId;
      next.modelId = value.modelId;
      changed = true;
    }
    if (!sameValue(value.parameters, baseline.parameters)) {
      next.parameters = JSON.parse(JSON.stringify(value.parameters));
      changed = true;
    }
    if (!sameValue(value.pinnedAt, baseline.pinnedAt)) {
      if (value.pinnedAt === undefined) delete next.pinnedAt;
      else next.pinnedAt = value.pinnedAt;
      changed = true;
    }
    // Only a rename should reorder the list; model/parameter edits keep their position.
    if (renamed) next.updatedAt = Date.now();
    if (changed) persist("conversation", next);
    state.conversations[index] = JSON.parse(JSON.stringify(next));
  }
  function renameConversation(id: string, title: string) {
    const current =
      state.conversations.some((item) => item.id === id) && latestChat(id);
    if (!current) throw new Error("聊天不存在或已被删除，未保存新标题");
    updateConversation({ ...current, title });
  }
  function setPinned(id: string, pinned: boolean) {
    const current = state.conversations.find((item) => item.id === id);
    if (!current || state.pendingDelete[id]) throw new Error("聊天不存在");
    const next = { ...current };
    if (pinned) next.pinnedAt = Math.max(1, Date.now());
    else delete next.pinnedAt;
    updateConversation(next);
  }
  function saveAssistant(value: Assistant) {
    if (!value.name.trim()) throw new Error("请输入助手名称");
    const provider = state.providers.find((p) => p.id === value.providerId);
    if (
      value.providerId &&
      (!provider || !provider.models.some((m) => m.id === value.modelId))
    )
      throw new Error("请选择有效的默认模型");
    const parameters = assistantParameters(value);
    const invalid = validateParameters(
      parameters,
      provider?.protocol ?? "responses",
    );
    if (invalid) throw new Error(invalid);
    const saved = { ...value, name: value.name.trim(), parameters };
    persist("assistant", saved);
    const index = state.assistants.findIndex((item) => item.id === saved.id);
    if (index < 0) state.assistants.push(saved);
    else state.assistants[index] = saved;
  }
  function retargetReferences(
    matches: (item: { providerId: string; modelId: string }) => boolean,
    target: ModelTarget,
  ) {
    // Read persisted records so chats hidden by a pending soft delete are
    // remapped too; only the model fields change, preserving other synced edits.
    const snapshot = bridge.load();
    let assistants = 0;
    let conversations = 0;
    for (const item of snapshot.assistants) {
      if (!matches(item)) continue;
      const updated = { ...item, ...target };
      persist("assistant", updated);
      const index = state.assistants.findIndex((a) => a.id === item.id);
      if (index !== -1) state.assistants[index] = updated;
      assistants++;
    }
    for (const item of snapshot.conversations) {
      if (!matches(item)) continue;
      const updated = { ...item, ...target };
      persist("conversation", updated);
      const index = state.conversations.findIndex((c) => c.id === item.id);
      if (index !== -1) state.conversations[index] = updated;
      conversations++;
    }
    return { assistants, conversations };
  }
  function saveProvider(value: Provider, newKey?: string) {
    const cleaned = {
      ...value,
      keyMissing: undefined,
      name: value.name.trim(),
      baseUrl: value.baseUrl.trim().replace(/\/+$/, ""),
      models: value.models.map((m) => ({
        id: m.id.trim(),
        name: m.name.trim() || m.id.trim(),
      })),
    };
    const invalid = validateProvider(cleaned);
    if (invalid) throw new Error(invalid);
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
    const validModels = new Set(saved.models.map((model) => model.id));
    const fallback = saved.models[0]!.id;
    const remapped = retargetReferences(
      (item) => item.providerId === saved.id && !validModels.has(item.modelId),
      { providerId: saved.id, modelId: fallback },
    );
    return {
      provider: saved,
      remapped: remapped.assistants + remapped.conversations,
    };
  }
  function removeProvider(id: string, replacement?: ModelTarget) {
    if (
      Object.values(state.active).some((request) => request.providerId === id)
    )
      throw new Error("此供应商仍有请求进行中");
    const snapshot = bridge.load();
    if (
      replacement &&
      !snapshot.providers.some(
        (p) =>
          p.id !== id &&
          p.id === replacement.providerId &&
          p.models.some((model) => model.id === replacement.modelId),
      )
    )
      throw new Error("请选择有效的替代模型");
    if (
      snapshot.conversations.some(
        (chat) => chat.providerId === id && state.pendingDelete[chat.id],
      )
    )
      throw new Error(
        "待删除的聊天仍在使用此供应商，请先撤销删除或等待清理完成",
      );
    const target = replacement ?? { providerId: "", modelId: "" };
    const references = [
      ...snapshot.assistants.filter((item) => item.providerId === id),
      ...snapshot.conversations.filter((item) => item.providerId === id),
    ];
    const changed: (Assistant | Conversation)[] = [];
    try {
      for (const item of references) {
        bridge.save("assistantId" in item ? "conversation" : "assistant", {
          ...item,
          ...target,
        });
        changed.push(item);
      }
      bridge.removeProvider(id);
    } catch (error) {
      // The database has no multi-document transaction. Undo only our own model changes.
      try {
        const latest = bridge.load();
        if (latest.providers.some((item) => item.id === id)) {
          for (const original of changed.reverse()) {
            const chat = "assistantId" in original;
            const current = (
              chat ? latest.conversations : latest.assistants
            ).find((item) => item.id === original.id);
            if (
              current?.providerId === target.providerId &&
              current.modelId === target.modelId
            )
              bridge.save(chat ? "conversation" : "assistant", {
                ...current,
                providerId: id,
                modelId: original.modelId,
              });
          }
        }
      } catch (restoreError) {
        reload();
        throw new Error(
          `删除供应商失败，部分引用可能未恢复，请检查助手和聊天的模型：${String(restoreError)}`,
        );
      }
      reload();
      throw error;
    }
    for (const item of [...state.assistants, ...state.conversations])
      if (item.providerId === id) Object.assign(item, target);
    state.providers = state.providers.filter((item) => item.id !== id);
    return changed.length;
  }
  async function testConnection(
    provider: Provider,
    apiKey: string | undefined,
    model: string,
  ): Promise<ConnectionTestResult> {
    const cleaned: Provider = {
      ...provider,
      name: provider.name.trim() || "未命名供应商",
      baseUrl: provider.baseUrl.trim().replace(/\/+$/, ""),
      models: provider.models
        .map((item) => ({
          id: item.id.trim(),
          name: item.name.trim() || item.id.trim(),
        }))
        .filter((item) => item.id),
    };
    const target = model.trim();
    if (!target || !cleaned.models.some((item) => item.id === target))
      return { ok: false, message: "请先填写至少一个模型 ID 再测试连接" };
    if (!cleaned.baseUrl)
      return { ok: false, message: "请先填写 API 根地址再测试连接" };
    try {
      return await bridge.testConnection({
        provider: cleaned,
        model: target,
        apiKey,
      });
    } catch (error) {
      return {
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
  function stop(id: string) {
    const active = state.active[id];
    if (active) bridge.cancel(active.requestId);
  }
  function removeConversation(id: string) {
    stop(id);
    bridge.removeConversationMessages(id);
    bridge.remove("conversation", id);
    discardConversation(id);
  }
  function removeAssistant(id: string) {
    if (!state.assistants.some((item) => item.id === id))
      throw new Error("助手不存在或已被删除");
    if (state.assistants.length <= 1) throw new Error("请至少保留一个助手");
    for (const chat of state.conversations.filter(
      (item) => item.assistantId === id,
    ))
      removeConversation(chat.id);
    // Soft-deleted chats are no longer in state.conversations; delete them now
    // instead of leaving them waiting for a purge that would outlive the assistant.
    for (const [pendingId, entry] of Object.entries(state.pendingDelete)) {
      if (entry.assistantId !== id) continue;
      cancelPurgeTimer(pendingId);
      removeConversation(pendingId);
      delete state.pendingDelete[pendingId];
    }
    persistPending();
    bridge.remove("assistant", id);
    state.assistants = state.assistants.filter((item) => item.id !== id);
    delete lastConversations[id];
    writeLastConversationByAssistant(lastConversations);
    if (state.assistantId === id) selectAssistant(state.assistants[0]!.id);
  }
  /** Hide chats immediately and schedule the real delete; the database stays untouched. */
  function softDeleteConversations(ids: string[]) {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    const targets = state.conversations.filter(
      (item) => ids.includes(item.id) && !state.active[item.id],
    );
    if (!targets.length) return [];
    const purgeAt = Date.now() + PURGE_DELAY;
    for (const item of targets) {
      state.pendingDelete[item.id] = {
        assistantId: item.assistantId,
        purgeAt,
      };
      schedulePurge(item.id, purgeAt);
    }
    const hidden = new Set(targets.map((item) => item.id));
    state.conversations = state.conversations.filter(
      (item) => !hidden.has(item.id),
    );
    if (hidden.has(state.conversationId))
      commitSelection(state.assistantId, "");
    persistPending();
    return [...hidden];
  }
  /** Extend purge deadlines when consecutive deletes merge into one undo window. */
  function extendPurge(ids: string[], purgeAt: number) {
    let changed = false;
    for (const id of ids) {
      const entry = state.pendingDelete[id];
      if (!entry || entry.purgeAt >= purgeAt) continue;
      state.pendingDelete[id] = { ...entry, purgeAt };
      schedulePurge(id, purgeAt);
      changed = true;
    }
    if (changed) persistPending();
  }
  /** Restore chats that have not been purged yet; already-purged ids are ignored. */
  function undoDelete(ids: string[]) {
    const restorable = ids.filter((id) => state.pendingDelete[id]);
    if (!restorable.length) return [];
    for (const id of restorable) {
      cancelPurgeTimer(id);
      delete state.pendingDelete[id];
    }
    undoNotPersisted = !persistPending();
    let snapshot: Snapshot;
    try {
      if (undoNotPersisted)
        throw new Error(
          "撤销记录尚未保存，请勿关闭窗口，恢复本机存储后重新读取",
        );
      snapshot = bridge.load();
    } catch (error) {
      state.fatalError = true;
      report(error);
      return [];
    }
    const restored: string[] = [];
    for (const id of restorable) {
      const record = snapshot.conversations.find((item) => item.id === id);
      // Deleted on another device meanwhile: nothing left to restore.
      if (!record) {
        state.unread.delete(id);
        forgetConversation(id);
        continue;
      }
      if (!state.conversations.some((item) => item.id === id))
        state.conversations.push(record);
      // A reload while pending dropped its messages from memory; read them back.
      try {
        ensureLoaded(id);
      } catch (error) {
        report(error);
      }
      restored.push(id);
    }
    return restored;
  }
  /** Hard-delete every entry whose purgeAt has passed; failures keep the entry for a retry. */
  function purgeExpired() {
    const now = Date.now();
    const purged: string[] = [];
    for (const [id, entry] of Object.entries(state.pendingDelete)) {
      if (entry.purgeAt > now) {
        schedulePurge(id, entry.purgeAt);
        continue;
      }
      cancelPurgeTimer(id);
      try {
        removeConversation(id);
      } catch (error) {
        report(error);
        continue;
      }
      delete state.pendingDelete[id];
      purged.push(id);
    }
    if (purged.length) persistPending();
    return purged;
  }
  function dispose() {
    for (const id of [...purgeTimers.keys()]) cancelPurgeTimer(id);
  }
  function searchConversations(assistantId: string, query: string) {
    const needle = query.trim().toLowerCase();
    const ids = new Set<string>();
    const snippets = new Map<string, string>();
    if (!needle) return { ids, snippets };
    const own = new Set<string>();
    for (const item of state.conversations) {
      if (item.assistantId !== assistantId) continue;
      own.add(item.id);
      if (item.title.toLowerCase().includes(needle)) ids.add(item.id);
    }
    let hits: MessageHit[] = [];
    try {
      hits = bridge.searchMessages(needle);
    } catch (error) {
      report(error);
    }
    for (const hit of hits) {
      if (!own.has(hit.conversationId)) continue;
      ids.add(hit.conversationId);
      if (hit.snippet && !snippets.has(hit.conversationId))
        snippets.set(hit.conversationId, hit.snippet);
    }
    return { ids, snippets };
  }
  function send(
    content: string,
    retryMessageId?: string,
    pending?: ConversationOverrides,
  ) {
    if (state.fatalError) throw new Error("请先恢复数据库连接");
    let chat = conversation();
    if (chat) ensureLoaded(chat.id);
    let unanswered: Message | undefined;
    if (chat) {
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
      chat = latestChat(chat.id);
      if (!chat) throw new Error("聊天不存在或已被删除，未发送消息");
      if (retryMessageId) {
        const history = messagesOf(chat.id);
        const candidate = history.find(
          (item) => item.id === retryMessageId && item.role === "user",
        );
        if (candidate) {
          if (
            history.at(-1)?.id !== candidate.id ||
            !unansweredMessages(chat.id).some(
              (item) => item.id === candidate.id,
            )
          )
            throw new Error("仅可重试最后一条尚未收到回复的提问");
          // Recheck local synced storage immediately before a manual retry.
          const incoming = bridge.loadMessages(chat.id);
          state.messages = [
            ...state.messages.filter(
              (item) => item.conversationId !== chat!.id,
            ),
            ...incoming,
          ].sort((a, b) => a.createdAt - b.createdAt);
          invalidateMessages();
          if (
            incoming.some(
              (item) =>
                item.turnId === candidate.turnId && item.role === "assistant",
            )
          )
            return;
          unanswered = unansweredMessages(chat.id).find(
            (item) =>
              item.id === candidate.id && item.turnId === candidate.turnId,
          );
          if (!unanswered || messagesOf(chat.id).at(-1)?.id !== unanswered.id)
            throw new Error("提问已变化，请查看最新聊天记录后重试");
        }
      }
    }
    const selected = assistant();
    // Pending model/parameters only apply when this send creates the conversation.
    const pendingModel =
      !chat && pending?.providerId && pending?.modelId
        ? { providerId: pending.providerId, modelId: pending.modelId }
        : undefined;
    const providerId =
      chat?.providerId ?? pendingModel?.providerId ?? selected?.providerId;
    const modelId = chat?.modelId ?? pendingModel?.modelId ?? selected?.modelId;
    const provider = state.providers.find((item) => item.id === providerId);
    if (!provider || !provider.models.some((model) => model.id === modelId))
      throw new Error("请先添加供应商并选择模型");
    if (provider.keyMissing)
      throw new Error("本机缺少此供应商的 API Key，请到「模型供应商」重新填写");
    const pendingParameters = chat ? undefined : pending?.parameters;
    const invalid = validateParameters(
      chat?.parameters ?? pendingParameters ?? assistantParameters(selected),
      provider.protocol,
    );
    if (invalid) throw new Error(invalid);
    if (!chat)
      chat = newConversation(
        pendingModel || pendingParameters
          ? { ...pendingModel, parameters: pendingParameters }
          : undefined,
      );
    if (!retryMessageId && !content.trim()) return;
    const chatId = chat.id;
    let user: Message;
    let reply: Message;
    let previousReply: Message | undefined;
    let autoTitle = false;
    if (unanswered) {
      user = unanswered;
      reply = {
        id: makeId(),
        conversationId: chatId,
        turnId: user.turnId,
        role: "assistant",
        content: "",
        status: "generating",
        createdAt: Math.max(Date.now(), user.createdAt + 1),
      };
      state.messages.push(reply);
      invalidateMessages();
    } else if (retryMessageId) {
      const history = messagesOf(chatId);
      const oldReply = history.find(
        (item) =>
          item.id === retryMessageId &&
          item.conversationId === chatId &&
          item.role === "assistant",
      );
      const oldUser =
        oldReply &&
        history.find(
          (item) => item.turnId === oldReply.turnId && item.role === "user",
        );
      const latest = history.at(-1);
      if (!oldReply || !oldUser || latest?.id !== oldReply.id)
        throw new Error("仅可重新生成最后一条回复");
      user = oldUser;
      reply = {
        ...oldReply,
        content: "",
        status: "generating",
        error: undefined,
        reason: undefined,
      };
      // The same document is replaced only after a complete response arrives.
      previousReply = oldReply;
      const position = state.messages.findIndex(
        (item) => item.id === oldReply.id,
      );
      if (position >= 0) state.messages[position] = reply;
      invalidateMessages();
    } else {
      const history = messagesOf(chatId);
      // Preserve conversation order after a clock adjustment or an immediate reply.
      const lastMessage = history.at(-1);
      // Only the first turn names the chat; a title the user renamed back stays put.
      autoTitle = !history.some((message) => message.role === "user");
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
      invalidateMessages();
    }
    const baseTitle = chat.title;
    if (autoTitle && chat.title === "新聊天")
      chat.title = user.content.replace(/\s+/g, " ").slice(0, 24);
    chat.updatedAt = Date.now();
    persistTerminal("conversation", chat, baseTitle);
    const requestId = makeId();
    state.active[chatId] = {
      requestId,
      messageId: reply.id,
      providerId: provider.id,
    };
    function receive(event: GenerationEvent) {
      if (state.active[chatId]?.requestId !== requestId) return;
      const message = messagesOf(chatId).find((item) => item.id === reply.id);
      if (!message) return;
      if (event.type === "delta") {
        message.content += event.text;
        return;
      }
      delete state.active[chatId];
      if (
        previousReply &&
        !(event.type === "done" && event.status === "completed")
      ) {
        state.messages[state.messages.indexOf(message)] = previousReply;
        invalidateMessages();
        const reason =
          event.type === "error"
            ? event.error.message
            : event.type === "cancelled"
              ? "已停止"
              : event.status === "refused"
                ? "模型拒绝回复"
                : "回复被截断";
        report(`重新生成未完成（${reason}），已保留原回复`);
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
      let currentChat: Conversation | undefined;
      try {
        currentChat = latestChat(chatId);
      } catch (error) {
        keepUnsaved("message", message);
        report(error);
        return;
      }
      if (!currentChat) return;
      persistTerminal("message", message);
      if (
        event.type === "done" &&
        event.status === "completed" &&
        state.conversationId !== chatId
      )
        state.unread.add(chatId);
      currentChat.updatedAt = Math.max(currentChat.updatedAt, Date.now());
      persistTerminal(
        "conversation",
        currentChat,
        state.unsaved[chatId]?.baseTitle ?? currentChat.title,
      );
    }
    try {
      bridge.start(
        {
          requestId,
          providerId: provider.id,
          model: modelId!,
          instructions: chat.systemPrompt,
          messages: contextMessages(
            messagesOf(chatId),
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
  reload();
  return {
    state,
    report,
    reload,
    retrySaving,
    assistant,
    conversation,
    unansweredMessages,
    selectAssistant,
    selectConversation,
    selectAssistantDraft,
    canReuseCurrentConversation,
    newConversation,
    updateConversation,
    renameConversation,
    setPinned,
    saveAssistant,
    saveProvider,
    removeProvider,
    testConnection,
    searchConversations,
    removeConversation,
    removeAssistant,
    softDeleteConversations,
    extendPurge,
    undoDelete,
    purgeExpired,
    dispose,
    send,
    stop,
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;
