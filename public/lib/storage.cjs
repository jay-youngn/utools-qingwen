"use strict";

const PREFIX = "qingwen/";
const MESSAGE_PREFIX = `${PREFIX}message/`;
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
  let pendingFlatKeys;
  let markerRecorded = false;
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
  function flatMessageTarget(doc) {
    const value = doc?.value;
    if (
      doc?.schemaVersion !== 1 ||
      !validId(value?.id) ||
      doc._id !== `${MESSAGE_PREFIX}${value.id}` ||
      !validId(value.conversationId)
    )
      return;
    return documentId("message", value.id, value.conversationId);
  }
  // The marker can sync before the flat docs. Scan once per startup/pull,
  // keeping only unresolved keys so retries don't rescan every conversation.
  function scanMessages() {
    const docs = utools.db.allDocs(MESSAGE_PREFIX);
    pendingFlatKeys = new Map();
    for (const doc of docs)
      if (flatMessageTarget(doc))
        pendingFlatKeys.set(doc._id, doc.value.conversationId);
    return docs;
  }
  function migrateFlatKey(key) {
    try {
      const doc = utools.db.get(key);
      const target = flatMessageTarget(doc);
      if (!target) {
        pendingFlatKeys.delete(key);
        return;
      }
      if (!utools.db.get(target)) {
        const { _rev, ...copy } = doc;
        if (!utools.db.put({ ...copy, _id: target })?.ok) return;
      }
      removeDoc(doc);
    } catch (_) {
      // Leave this key pending without blocking other conversations.
    }
  }
  function tryMigrate(conversationId) {
    try {
      const initialScan = !pendingFlatKeys;
      if (initialScan) scanMessages();
      for (const [key, scope] of pendingFlatKeys)
        if (initialScan || !conversationId || conversationId === scope)
          migrateFlatKey(key);
      if (pendingFlatKeys.size || markerRecorded) return;
      markerRecorded = Boolean(
        utools.db.get(MESSAGE_SCOPE_MARKER) ||
        utools.db.put({
          _id: MESSAGE_SCOPE_MARKER,
          schemaVersion: 1,
          value: { migratedAt: Date.now() },
        })?.ok,
      );
    } catch (_) {
      // A failed scan or marker write can retry without blocking the overview.
    }
  }
  function onDbPull() {
    pendingFlatKeys = undefined;
    tryMigrate();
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
      try {
        removeFlatCopy(record.id, id);
      } catch (_) {
        // The scoped save succeeded; cleanup can retry independently.
      }
    }
    return value;
  }
  function removeDoc(doc) {
    if (!doc) return;
    const result = utools.db.remove(doc._id);
    if (!result?.ok)
      throw new Error(`删除失败：${result?.message || "数据库不可用"}`);
    pendingFlatKeys?.delete(doc._id);
  }
  function removeFlatCopy(id, target) {
    const doc = utools.db.get(documentId("message", id));
    if (flatMessageTarget(doc) !== target) return;
    pendingFlatKeys?.set(doc._id, doc.value.conversationId);
    removeDoc(doc);
  }
  function remove(kind, id, conversationId) {
    const scope = kind === "message" ? conversationId : undefined;
    const key = documentId(kind, id, scope);
    if (scope) removeFlatCopy(id, key);
    removeDoc(utools.db.get(key));
  }
  function readMessages(docs) {
    if (!pendingFlatKeys.size) return readDocs(docs);
    const unique = new Map();
    for (const doc of docs) {
      const target = flatMessageTarget(doc);
      if (target && unique.has(target)) continue;
      unique.set(target || doc._id, doc);
    }
    return readDocs([...unique.values()]);
  }
  function list(kind) {
    if (kind === "message") return readMessages(scanMessages());
    return readDocs(utools.db.allDocs(`${PREFIX}${kind}/`));
  }
  function conversationDocs(conversationId) {
    if (!validId(conversationId)) throw new Error("数据标识无效");
    tryMigrate(conversationId);
    if (!pendingFlatKeys) scanMessages();
    const scoped = utools.db.allDocs(`${MESSAGE_PREFIX}${conversationId}/`);
    if (!pendingFlatKeys.size) return scoped;
    // Delete flat copies first so a failed removal can't revive stale content.
    const flat = [];
    for (const [key, scope] of pendingFlatKeys) {
      if (scope !== conversationId) continue;
      const doc = utools.db.get(key);
      if (doc?.value?.conversationId === conversationId) flat.push(doc);
    }
    return flat.concat(scoped);
  }
  function listMessages(conversationId) {
    return readMessages(conversationDocs(conversationId));
  }
  function removeConversationMessages(conversationId) {
    for (const doc of conversationDocs(conversationId)) removeDoc(doc);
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
    const store = secretStore();
    const key = `${PREFIX}key/${id}`;
    const previousKey = store.getItem(key);
    // Remove the secret first so a crypto-store failure leaves the provider
    // visible for retry; restore it if the provider document removal fails.
    store.removeItem(key);
    try {
      remove("provider", id);
    } catch (error) {
      try {
        if (previousKey) store.setItem(key, previousKey);
        else store.removeItem(key);
      } catch (restoreError) {
        throw new Error(
          `删除供应商失败，且密钥未能恢复：${error?.message || error}；${restoreError?.message || restoreError}`,
        );
      }
      throw error;
    }
  }
  return {
    onDbPull,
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
