"use strict";

const PREFIX = "simple-ai/";
const FIELDS = {
  provider: [
    "id",
    "name",
    "baseUrl",
    "protocol",
    "models",
    "tokenField",
    "hasApiKey",
  ],
  assistant: [
    "id",
    "name",
    "systemPrompt",
    "providerId",
    "modelId",
    "createdAt",
  ],
  conversation: [
    "id",
    "assistantId",
    "title",
    "systemPrompt",
    "providerId",
    "modelId",
    "parameters",
    "createdAt",
    "updatedAt",
  ],
  message: [
    "id",
    "conversationId",
    "turnId",
    "role",
    "content",
    "status",
    "createdAt",
    "error",
    "reason",
  ],
};

function createStorage(utools) {
  function documentId(kind, id) {
    if (!FIELDS[kind] || typeof id !== "string" || !/^[a-zA-Z0-9_-]+$/.test(id))
      throw new Error("数据标识无效");
    return `${PREFIX}${kind}/${id}`;
  }
  function save(kind, record) {
    const id = documentId(kind, record.id);
    const value = {};
    for (const key of FIELDS[kind])
      if (record[key] !== undefined) value[key] = record[key];
    const doc = {
      _id: id,
      schemaVersion: 1,
      value: JSON.parse(JSON.stringify(value)),
    };
    const previous = utools.db.get(id);
    if (previous) doc._rev = previous._rev;
    if (Buffer.byteLength(JSON.stringify(doc), "utf8") > 950000)
      throw new Error(
        "单条数据超过 uTools 文档容量，尚未保存；请复制内容备份并减少输出长度",
      );
    const result = utools.db.put(doc);
    if (!result?.ok)
      throw new Error(`保存失败：${result?.message || "数据库不可用"}`);
    return value;
  }
  function remove(kind, id) {
    const key = documentId(kind, id);
    if (!utools.db.get(key)) return;
    const result = utools.db.remove(key);
    if (!result?.ok)
      throw new Error(`删除失败：${result?.message || "数据库不可用"}`);
  }
  function list(kind) {
    return utools.db.allDocs(`${PREFIX}${kind}/`).map((doc) => {
      if (doc.schemaVersion !== 1 || !doc.value?.id)
        throw new Error("存在不支持的数据版本，请勿覆盖原数据");
      return doc.value;
    });
  }
  function secretStore() {
    const storage = utools.dbCryptoStorage;
    if (!storage?.getItem || !storage?.setItem || !storage?.removeItem)
      throw new Error(
        "此 uTools 版本不支持加密存储，请升级 uTools；API Key 未保存",
      );
    return storage;
  }
  function getSecret(id) {
    return secretStore().getItem(`${PREFIX}key/${id}`) || "";
  }
  function saveProvider(provider, newKey) {
    documentId("provider", provider.id);
    const previousKey = getSecret(provider.id);
    const key = newKey === undefined ? previousKey : newKey.trim();
    const store = secretStore();
    if (key) store.setItem(`${PREFIX}key/${provider.id}`, key);
    else store.removeItem(`${PREFIX}key/${provider.id}`);
    try {
      return save("provider", { ...provider, hasApiKey: Boolean(key) });
    } catch (error) {
      if (previousKey)
        store.setItem(`${PREFIX}key/${provider.id}`, previousKey);
      else store.removeItem(`${PREFIX}key/${provider.id}`);
      throw error;
    }
  }
  function removeProvider(id) {
    const used = [...list("assistant"), ...list("conversation")].some(
      (record) => record.providerId === id,
    );
    if (used) throw new Error("供应商仍被助手或聊天引用，请先更换其模型");
    remove("provider", id);
    secretStore().removeItem(`${PREFIX}key/${id}`);
  }
  return {
    save,
    remove,
    list,
    getSecret,
    saveProvider,
    removeProvider,
    getProvider: (id) => utools.db.get(documentId("provider", id))?.value,
    load: () => ({
      providers: list("provider"),
      assistants: list("assistant"),
      conversations: list("conversation"),
      messages: list("message"),
    }),
  };
}

module.exports = { createStorage };
