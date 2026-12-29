import { vi } from "vitest";
import type {
  Assistant,
  Bridge,
  EnterIntent,
  GenerationEvent,
  GenerationRequest,
  Message,
  MessageHit,
  Provider,
  Snapshot,
} from "../src/types";

export const provider: Provider = {
  id: "provider-1",
  name: "测试供应商",
  baseUrl: "http://127.0.0.1:1234/v1",
  protocol: "responses",
  models: [{ id: "test-model", name: "测试模型" }],
  tokenField: "max_completion_tokens",
  hasApiKey: false,
};
export const assistant: Assistant = {
  id: "assistant-1",
  name: "测试助手",
  systemPrompt: "原始系统提示词",
  providerId: provider.id,
  modelId: "test-model",
  createdAt: 1,
};
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

export function memoryBridge(seed: Partial<Snapshot> = {}) {
  const data = clone({
    providers: [provider],
    assistants: [assistant],
    conversations: [],
    messages: [],
    ...seed,
  }) as Snapshot & { messages: Message[] };
  const secrets = new Map<string, string>();
  const requests = new Map<
    string,
    { input: GenerationRequest; emit: (event: GenerationEvent) => void }
  >();
  const enterListeners = new Set<(intent: EnterIntent) => void>();
  const lists = {
    assistant: data.assistants,
    conversation: data.conversations,
    message: data.messages,
  };
  const bridge: Bridge = {
    mode: "utools",
    load: vi.fn(() => ({
      providers: clone(data.providers),
      assistants: clone(data.assistants),
      conversations: clone(data.conversations),
    })),
    loadMessages: vi.fn((conversationId: string) =>
      clone(
        data.messages.filter((item) => item.conversationId === conversationId),
      ),
    ),
    searchMessages: vi.fn((query: string): MessageHit[] => {
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const found = new Map<string, string>();
      for (const message of data.messages) {
        if (found.has(message.conversationId)) continue;
        const content = message.content || "";
        const index = content.toLowerCase().indexOf(needle);
        if (index < 0) continue;
        const start = Math.max(0, index - 18);
        const end = Math.min(content.length, index + needle.length + 42);
        found.set(
          message.conversationId,
          (start > 0 ? "…" : "") +
            content.slice(start, end).replace(/\s+/g, " ").trim() +
            (end < content.length ? "…" : ""),
        );
      }
      return [...found].map(([conversationId, snippet]) => ({
        conversationId,
        snippet,
      }));
    }),
    removeConversationMessages: vi.fn((conversationId: string) => {
      for (let index = data.messages.length - 1; index >= 0; index--)
        if (data.messages[index]!.conversationId === conversationId)
          data.messages.splice(index, 1);
    }),
    save: vi.fn<Bridge["save"]>((kind, value) => {
      const list = lists[kind] as { id: string }[];
      const index = list.findIndex((item) => item.id === value.id);
      if (index < 0) list.push(clone(value));
      else list[index] = clone(value);
    }),
    remove: vi.fn<Bridge["remove"]>((kind, id) => {
      const list = lists[kind];
      const i = list.findIndex((item) => item.id === id);
      if (i >= 0) list.splice(i, 1);
    }),
    saveProvider: vi.fn((value, key) => {
      if (key !== undefined) {
        if (key) secrets.set(value.id, key);
        else secrets.delete(value.id);
      }
      const hasApiKey =
        key === undefined
          ? secrets.has(value.id) || Boolean(value.hasApiKey)
          : secrets.has(value.id);
      const record = clone({ ...value, hasApiKey, keyMissing: undefined });
      if (hasApiKey && !secrets.has(value.id)) record.keyMissing = true;
      const index = data.providers.findIndex((item) => item.id === value.id);
      if (index < 0) data.providers.push(record);
      else data.providers[index] = record;
      return clone(record);
    }),
    removeProvider: vi.fn((id) => {
      const i = data.providers.findIndex((item) => item.id === id);
      if (i >= 0) data.providers.splice(i, 1);
      secrets.delete(id);
    }),
    testConnection: vi.fn(async () => ({ ok: true, message: "连接成功" })),
    start: vi.fn((input, emit) => {
      requests.set(input.requestId, { input: clone(input), emit });
    }),
    cancel: vi.fn((id) => {
      requests.get(id)?.emit({ type: "cancelled" });
    }),
    copyText: vi.fn(),
    openExternal: vi.fn(),
    onEnter: vi.fn((callback) => {
      enterListeners.add(callback);
      return () => {
        enterListeners.delete(callback);
      };
    }),
    onDataChange: vi.fn(() => () => {}),
  };
  return {
    bridge,
    data,
    secrets,
    requests,
    enter: (intent: EnterIntent) =>
      enterListeners.forEach((callback) => callback(intent)),
    latest: () => [...requests.values()].at(-1)!,
  };
}
