"use strict";

const { createStorage } = require("./lib/storage.cjs");
const { startRequest, probeConnection } = require("./lib/transport.cjs");
const storage = createStorage(utools);
const requests = new Map();
const enterListeners = new Set();
const dataListeners = new Set();
let pendingEnterIntent = null;

// Keep this file and lib/ unbundled. See README: uTools preload constraints.
window.aiAssistant = {
  mode: "utools",
  load: storage.load,
  loadMessages: storage.listMessages,
  searchMessages: storage.searchMessages,
  removeConversationMessages: storage.removeConversationMessages,
  save: (kind, record) => {
    if (kind === "provider") throw new Error("供应商必须通过专用接口保存");
    storage.save(kind, record);
  },
  remove: (kind, id, conversationId) => {
    if (kind === "provider") throw new Error("供应商必须通过专用接口删除");
    storage.remove(kind, id, conversationId);
  },
  saveProvider: storage.saveProvider,
  removeProvider: storage.removeProvider,
  testConnection(input) {
    return new Promise((resolve) => {
      try {
        const provider = input?.provider;
        const model = typeof input?.model === "string" ? input.model : "";
        if (!provider || typeof provider !== "object")
          throw new Error("供应商配置无效");
        let apiKey = input.apiKey;
        if (apiKey === undefined) apiKey = storage.getSecret(provider.id);
        if (typeof apiKey !== "string") throw new Error("API Key 格式无效");
        resolve(probeConnection(provider, apiKey, model));
      } catch (error) {
        resolve({
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    });
  },
  start(input, callback) {
    if (requests.has(input.requestId)) throw new Error("请求已在进行中");
    const provider = storage.getProvider(input.providerId);
    if (!provider) throw new Error("供应商不存在，请重新配置");
    const key = storage.getSecret(provider.id);
    const handle = startRequest(provider, key, input, (event) => {
      if (event.type !== "delta") requests.delete(input.requestId);
      callback(event);
    });
    requests.set(input.requestId, handle);
  },
  cancel: (requestId) => requests.get(requestId)?.cancel(),
  copyText(text) {
    if (utools.copyText(text) === false) throw new Error("复制失败，请重试");
  },
  openExternal(url) {
    if (!/^(https?:|mailto:)/i.test(url)) throw new Error("不支持此链接类型");
    if (typeof utools.shellOpenExternal === "function") {
      try {
        const result = utools.shellOpenExternal(url);
        if (result && typeof result.catch === "function")
          result.catch(() => {});
        return;
      } catch (_) {
        /* Fall through to Electron's shell when uTools rejects the call. */
      }
    }
    try {
      require("electron")
        .shell.openExternal(url)
        .catch(() => {});
    } catch (_) {
      /* Neither uTools nor Electron shell is available in this host. */
    }
  },
  onEnter(callback) {
    enterListeners.add(callback);
    if (pendingEnterIntent) {
      const intent = pendingEnterIntent;
      pendingEnterIntent = null;
      callback(intent);
    }
    return () => enterListeners.delete(callback);
  },
  onDataChange(callback) {
    dataListeners.add(callback);
    return () => dataListeners.delete(callback);
  },
};

utools.onPluginEnter((action) => {
  const intent = action?.code === "qingwen-new-chat" ? "new-chat" : "focus";
  if (enterListeners.size) {
    enterListeners.forEach((callback) => callback(intent));
  } else if (pendingEnterIntent !== "new-chat") {
    pendingEnterIntent = intent;
  }
});
utools.onPluginOut((isKill) => {
  // Hiding is not shutdown: active responses continue in their original conversations.
  if (isKill) for (const handle of [...requests.values()]) handle.cancel();
});
if (utools.onDbPull)
  utools.onDbPull(() => {
    storage.onDbPull();
    dataListeners.forEach((callback) => callback());
  });
