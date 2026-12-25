"use strict";

const { createStorage } = require("./lib/storage.cjs");
const { startRequest } = require("./lib/transport.cjs");
const storage = createStorage(utools);
const requests = new Map();
const enterListeners = new Set();
const dataListeners = new Set();

// Keep this file and lib/ unbundled. See README: uTools preload constraints.
window.aiAssistant = {
  mode: "utools",
  load: storage.load,
  save: (kind, record) => {
    if (kind === "provider") throw new Error("供应商必须通过专用接口保存");
    storage.save(kind, record);
  },
  remove: (kind, id) => {
    if (kind === "provider") throw new Error("供应商必须通过专用接口删除");
    storage.remove(kind, id);
  },
  saveProvider: storage.saveProvider,
  removeProvider: storage.removeProvider,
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
  copyText: (text) => utools.copyText(text),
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
    require("electron")
      .shell.openExternal(url)
      .catch(() => {});
  },
  onEnter(callback) {
    enterListeners.add(callback);
    return () => enterListeners.delete(callback);
  },
  onDataChange(callback) {
    dataListeners.add(callback);
    return () => dataListeners.delete(callback);
  },
};

utools.onPluginEnter(() => enterListeners.forEach((callback) => callback()));
utools.onPluginOut((isKill) => {
  // Hiding is not shutdown: active responses continue in their original conversations.
  if (isKill) for (const handle of [...requests.values()]) handle.cancel();
});
if (utools.onDbPull)
  utools.onDbPull(() => dataListeners.forEach((callback) => callback()));
