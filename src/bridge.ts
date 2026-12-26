import type { Bridge, Message, Snapshot } from "./types";

export function createPreviewBridge(): Bridge {
  const data: Snapshot & { messages: Message[] } = {
    providers: [],
    assistants: [],
    conversations: [],
    messages: [],
  };
  const collections = {
    assistant: data.assistants,
    conversation: data.conversations,
    message: data.messages,
  };
  const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  return {
    mode: "preview",
    load: () => ({
      providers: clone(data.providers),
      assistants: clone(data.assistants),
      conversations: clone(data.conversations),
    }),
    loadMessages: (conversationId) =>
      clone(
        data.messages.filter((item) => item.conversationId === conversationId),
      ),
    searchMessages(query) {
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
    },
    removeConversationMessages(conversationId) {
      for (let index = data.messages.length - 1; index >= 0; index--)
        if (data.messages[index]!.conversationId === conversationId)
          data.messages.splice(index, 1);
    },
    save(kind, value) {
      const list = collections[kind] as { id: string }[];
      const index = list.findIndex((item) => item.id === value.id);
      if (index < 0) list.push(clone(value));
      else list[index] = clone(value);
    },
    remove(kind, id) {
      const list = collections[kind];
      const i = list.findIndex((item) => item.id === id);
      if (i >= 0) list.splice(i, 1);
    },
    saveProvider(provider, newKey) {
      if (newKey)
        throw new Error("浏览器预览不保存 API Key，请在 uTools 内配置真实密钥");
      const saved = { ...clone(provider), hasApiKey: false };
      const index = data.providers.findIndex((item) => item.id === provider.id);
      if (index < 0) data.providers.push(saved);
      else data.providers[index] = saved;
      return clone(saved);
    },
    removeProvider(id) {
      const i = data.providers.findIndex((item) => item.id === id);
      if (i >= 0) data.providers.splice(i, 1);
    },
    testConnection: () =>
      Promise.resolve({
        ok: false,
        message: "浏览器预览不发送真实请求，请在 uTools 内测试连接",
      }),
    start() {
      throw new Error("浏览器仅用于界面预览，请在 uTools 中连接模型并发送请求");
    },
    cancel() {},
    copyText: (text) => navigator.clipboard.writeText(text),
    openExternal: (url) => {
      if (/^(https?:|mailto:)/i.test(url))
        window.open(url, "_blank", "noopener,noreferrer");
    },
    onEnter: () => () => {},
    onDataChange: () => () => {},
  };
}

export const bridge = window.aiAssistant || createPreviewBridge();
