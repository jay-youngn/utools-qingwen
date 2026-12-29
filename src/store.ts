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
    unsaved: {} as Record<string, { kind: RecordKind; value: RecordValue }>,
    /** 软删后等待硬删的会话；库中记录仍在，只是从列表隐藏。 */
    pendingDelete: readPendingDelete() as PendingDeleteMap,
  });
  const purgeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function persistPending() {
    writePendingDelete(JSON.parse(JSON.stringify(state.pendingDelete)));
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
          parameters: defaultParameters(),
          createdAt: Date.now(),
        };
        bridge.save("assistant", initial);
        snapshot.assistants.push(initial);
      }
      const activeIds = new Set(Object.keys(state.active));
      const pendingIds = new Set(Object.keys(state.unsaved));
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
      state.conversations = merge(
        snapshot.conversations.filter((item) => !hiddenIds.has(item.id)),
        state.conversations.filter((item) => !hiddenIds.has(item.id)),
        (c) => activeIds.has(c.id) || pendingIds.has(c.id),
      );
      // Retained local chats and their retry snapshots must not undo a synced pin.
      const incomingChats = new Map(
        snapshot.conversations.map((item) => [item.id, item]),
      );
      for (const current of state.conversations) {
        if (!activeIds.has(current.id) && !pendingIds.has(current.id)) continue;
        const incoming = incomingChats.get(current.id);
        if (!incoming) continue;
        const unsaved = state.unsaved[current.id];
        const copies = [current];
        if (unsaved?.kind === "conversation" && "assistantId" in unsaved.value)
          copies.push(unsaved.value);
        for (const copy of copies) {
          if (incoming.pinnedAt === undefined) delete copy.pinnedAt;
          else copy.pinnedAt = incoming.pinnedAt;
        }
      }
      const stillExists = new Set(state.conversations.map((item) => item.id));
      for (const id of [...loadedConversations])
        if (!stillExists.has(id)) loadedConversations.delete(id);
      const incomingMessages: Message[] = [];
      for (const id of loadedConversations)
        incomingMessages.push(...bridge.loadMessages(id));
      state.messages = merge(
        incomingMessages,
        state.messages,
        (m) => activeIds.has(m.conversationId) || pendingIds.has(m.id),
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
    // Only a rename should reorder the list; model/parameter edits keep their position.
    const next =
      value.title !== state.conversations[index]!.title
        ? { ...value, updatedAt: Date.now() }
        : value;
    persist("conversation", next);
    state.conversations[index] = JSON.parse(JSON.stringify(next));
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
    let assistants = 0;
    let conversations = 0;
    for (const item of state.assistants) {
      if (!matches(item)) continue;
      const updated = { ...item, ...target };
      persist("assistant", updated);
      const index = state.assistants.findIndex((a) => a.id === item.id);
      state.assistants[index] = updated;
      assistants++;
    }
    for (const item of state.conversations) {
      if (!matches(item)) continue;
      const updated = { ...item, ...target };
      persist("conversation", updated);
      const index = state.conversations.findIndex((c) => c.id === item.id);
      state.conversations[index] = updated;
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
    if (
      replacement &&
      !state.providers.some(
        (p) =>
          p.id !== id &&
          p.id === replacement.providerId &&
          p.models.some((model) => model.id === replacement.modelId),
      )
    )
      throw new Error("请选择有效的替代模型");
    const target = replacement ?? { providerId: "", modelId: "" };
    const migrated = retargetReferences(
      (item) => item.providerId === id,
      target,
    );
    bridge.removeProvider(id);
    state.providers = state.providers.filter((item) => item.id !== id);
    return migrated.assistants + migrated.conversations;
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
    loadedConversations.delete(id);
    for (const message of messagesOf(id)) delete state.unsaved[message.id];
    state.messages = state.messages.filter(
      (item) => item.conversationId !== id,
    );
    invalidateMessages();
    bridge.remove("conversation", id);
    delete state.unsaved[id];
    delete state.active[id];
    state.unread.delete(id);
    state.conversations = state.conversations.filter((item) => item.id !== id);
    if (state.conversationId === id) commitSelection(state.assistantId, "");
    else forgetConversation(id);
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
    let snapshot: Snapshot;
    try {
      snapshot = bridge.load();
    } catch (error) {
      report(error);
      return [];
    }
    const restored: string[] = [];
    for (const id of restorable) {
      cancelPurgeTimer(id);
      delete state.pendingDelete[id];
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
    persistPending();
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
      // Remove the previous terminal result before retrying; a crash cannot resurrect it as the new answer.
      bridge.remove("message", oldReply.id, oldReply.conversationId);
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
    if (autoTitle && chat.title === "新聊天")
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
      const message = messagesOf(chatId).find((item) => item.id === reply.id);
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
        if (
          event.type === "done" &&
          event.status === "completed" &&
          state.conversationId !== chatId
        )
          state.unread.add(chatId);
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
