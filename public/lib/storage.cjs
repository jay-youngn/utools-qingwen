"use strict";

const PREFIX = "qingwen/";
// Marks that legacy flat message docs were re-keyed under their conversation.
const MESSAGE_SCOPE_MARKER = `${PREFIX}meta/message-scope`;
const ID_PATTERN = /^[a-zA-Z0-9_-]+$/;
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
    "avatar",
    "parameters",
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
    "pinnedAt",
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
  let migrated = false;
  function validId(value) {
    return typeof value === "string" && ID_PATTERN.test(value);
  }
  function documentId(kind, id, scope) {
    if (!FIELDS[kind] || !validId(id)) throw new Error("数据标识无效");
    if (scope === undefined) return `${PREFIX}${kind}/${id}`;
    if (!validId(scope)) throw new Error("数据标识无效");
    return `${PREFIX}${kind}/${scope}/${id}`;
  }
  function messageScope(record) {
    const scope = record.conversationId;
    return validId(scope) ? scope : undefined;
  }
  function readDocs(docs, kind) {
    return docs.map((doc) => {
      if (doc.schemaVersion !== 1 || !doc.value?.id)
        throw new Error("存在不支持的数据版本，请勿覆盖原数据");
      return doc.value;
    });
  }
  // Older builds stored messages under <prefix>message/<id>, which makes
  // per-conversation loading impossible. Re-key them once under
  // <prefix>message/<conversationId>/<id>, then record a marker.
  function ensureMigrated() {
    if (migrated) return;
    if (utools.db.get(MESSAGE_SCOPE_MARKER)) {
      migrated = true;
      return;
    }
    for (const doc of utools.db.allDocs(`${PREFIX}message/`)) {
      const value = doc.value;
      if (!value || typeof value.id !== "string" || !validId(value.id))
        continue;
      const scope = messageScope(value);
      if (!scope) continue;
      const target = `${PREFIX}message/${scope}/${value.id}`;
      if (doc._id === target) continue;
      const existing = utools.db.get(target);
      if (!existing) {
        const { _rev, ...copy } = doc;
        const result = utools.db.put({ ...copy, _id: target });
        if (!result?.ok)
          throw new Error(`迁移失败：${result?.message || "数据库不可用"}`);
      }
      const removal = utools.db.remove(doc._id);
      if (!removal?.ok)
        throw new Error(`迁移失败：${removal?.message || "数据库不可用"}`);
    }
    const marker = utools.db.put({
      _id: MESSAGE_SCOPE_MARKER,
      schemaVersion: 1,
      value: { migratedAt: Date.now() },
    });
    if (!marker?.ok)
      throw new Error(`迁移失败：${marker?.message || "数据库不可用"}`);
    migrated = true;
  }
  function tryMigrate() {
    try {
      ensureMigrated();
      return true;
    } catch (_) {
      // Keep working in fallback mode; migration retries on the next call.
      return false;
    }
  }
  function save(kind, record) {
    const scope = kind === "message" ? messageScope(record) : undefined;
    const id = documentId(kind, record.id, scope);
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
    if (scope) {
      // Drop a legacy flat copy so the message is not read twice.
      const legacyId = `${PREFIX}${kind}/${record.id}`;
      if (utools.db.get(legacyId)) utools.db.remove(legacyId);
    }
    return value;
  }
  function removeKey(key) {
    if (!utools.db.get(key)) return;
    const result = utools.db.remove(key);
    if (!result?.ok)
      throw new Error(`删除失败：${result?.message || "数据库不可用"}`);
  }
  function remove(kind, id, conversationId) {
    if (kind === "message") {
      if (conversationId !== undefined)
        removeKey(documentId(kind, id, conversationId));
      removeKey(documentId(kind, id));
      return;
    }
    removeKey(documentId(kind, id));
  }
  function list(kind) {
    return readDocs(utools.db.allDocs(`${PREFIX}${kind}/`));
  }
  function listMessages(conversationId) {
    if (!validId(conversationId)) throw new Error("数据标识无效");
    if (tryMigrate())
      return readDocs(utools.db.allDocs(`${PREFIX}message/${conversationId}/`));
    const unique = new Map();
    for (const message of readDocs(utools.db.allDocs(`${PREFIX}message/`)))
      if (message.conversationId === conversationId)
        unique.set(message.id, message);
    return [...unique.values()];
  }
  function removeConversationMessages(conversationId) {
    if (!validId(conversationId)) throw new Error("数据标识无效");
    if (tryMigrate()) {
      for (const doc of utools.db.allDocs(
        `${PREFIX}message/${conversationId}/`,
      )) {
        const result = utools.db.remove(doc._id);
        if (!result?.ok)
          throw new Error(`删除失败：${result?.message || "数据库不可用"}`);
      }
      return;
    }
    for (const doc of utools.db.allDocs(`${PREFIX}message/`)) {
      const scoped = doc._id.startsWith(`${PREFIX}message/${conversationId}/`);
      if (!scoped && doc.value?.conversationId !== conversationId) continue;
      const result = utools.db.remove(doc._id);
      if (!result?.ok)
        throw new Error(`删除失败：${result?.message || "数据库不可用"}`);
    }
  }
  function snippet(text, index, needleLength) {
    const start = Math.max(0, index - 18);
    const end = Math.min(text.length, index + needleLength + 42);
    return (
      (start > 0 ? "…" : "") +
      text.slice(start, end).replace(/\s+/g, " ").trim() +
      (end < text.length ? "…" : "")
    );
  }
  function searchMessages(query) {
    const needle = String(query || "")
      .trim()
      .toLowerCase();
    if (!needle) return [];
    const found = new Map();
    for (const message of list("message")) {
      if (found.has(message.conversationId)) continue;
      const content =
        typeof message.content === "string" ? message.content : "";
      const index = content.toLowerCase().indexOf(needle);
      if (index < 0) continue;
      found.set(message.conversationId, snippet(content, index, needle.length));
    }
    return [...found].map(([conversationId, text]) => ({
      conversationId,
      snippet: text,
    }));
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
  function keyMissing(provider) {
    if (!provider.hasApiKey) return false;
    try {
      return !getSecret(provider.id);
    } catch (_) {
      // An unavailable crypto store also means no usable key on this device.
      return true;
    }
  }
  function saveProvider(provider, newKey) {
    documentId("provider", provider.id);
    const previousKey = getSecret(provider.id);
    const key = newKey === undefined ? previousKey : newKey.trim();
    const store = secretStore();
    if (key) store.setItem(`${PREFIX}key/${provider.id}`, key);
    else store.removeItem(`${PREFIX}key/${provider.id}`);
    try {
      // Editing other fields on a device that lacks the synced key must not
      // drop the "has key" mark; only an explicit key change updates it.
      const hasApiKey =
        newKey === undefined
          ? Boolean(previousKey) || Boolean(provider.hasApiKey)
          : Boolean(key);
      const saved = save("provider", { ...provider, hasApiKey });
      return keyMissing(saved) ? { ...saved, keyMissing: true } : saved;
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
    listMessages,
    searchMessages,
    removeConversationMessages,
    getSecret,
    saveProvider,
    removeProvider,
    getProvider: (id) => utools.db.get(documentId("provider", id))?.value,
    // Messages are loaded per conversation; the overview stays small at startup.
    load: () => {
      tryMigrate();
      return {
        providers: list("provider").map((provider) =>
          keyMissing(provider) ? { ...provider, keyMissing: true } : provider,
        ),
        assistants: list("assistant"),
        conversations: list("conversation"),
      };
    },
  };
}

module.exports = { createStorage };
