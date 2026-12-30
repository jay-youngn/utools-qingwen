// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import {
  assistantAvatar,
  assistantParameters,
  defaultParameters,
} from "../src/domain";
import { createChatStore } from "../src/store";
import type { Bridge } from "../src/types";
import { assistant, memoryBridge, provider } from "./helpers";
const require = createRequire(import.meta.url);
const { createStorage } = require("../public/lib/storage.cjs");

function database() {
  const docs = new Map<string, any>(),
    secrets = new Map<string, string>();
  const utools = {
    db: {
      get: vi.fn((id: string) => docs.get(id) || null),
      allDocs: vi.fn((prefix: string) =>
        [...docs.values()].filter((doc) => doc._id.startsWith(prefix)),
      ),
      put: vi.fn((doc: any) => {
        const rev = String(Number(docs.get(doc._id)?._rev || 0) + 1);
        docs.set(doc._id, { ...JSON.parse(JSON.stringify(doc)), _rev: rev });
        return { ok: true, rev };
      }),
      remove: vi.fn((id: string) => {
        docs.delete(id);
        return { ok: true };
      }),
    },
    dbCryptoStorage: {
      getItem: vi.fn((id: string) => secrets.get(id)),
      setItem: vi.fn((id: string, value: string) => {
        secrets.set(id, value);
      }),
      removeItem: vi.fn((id: string) => {
        secrets.delete(id);
      }),
    },
  };
  return { docs, secrets, utools, storage: createStorage(utools) };
}

function flatMessage(id: string, conversationId: string, content: string) {
  return {
    _id: `qingwen/message/${id}`,
    _rev: "1",
    schemaVersion: 1,
    value: {
      id,
      conversationId,
      role: "user",
      content,
      status: "completed",
      createdAt: 1,
    },
  };
}

function preloadHost() {
  const { docs, utools } = database();
  let enter!: (action?: { code?: string; payload?: unknown }) => void;
  let pulled!: () => void;
  const copyText = vi.fn<(text: string) => boolean | void>();
  const onPluginEnter = vi.fn((callback: typeof enter) => {
    enter = callback;
  });
  const window: { aiAssistant?: Bridge } = {};
  runInNewContext(
    readFileSync(new URL("../public/preload.js", import.meta.url), "utf8"),
    {
      window,
      utools: {
        ...utools,
        copyText,
        onPluginEnter,
        onPluginOut: vi.fn(),
        onDbPull: (callback: () => void) => {
          pulled = callback;
        },
      },
      require: (path: string) =>
        path.includes("storage")
          ? { createStorage }
          : { startRequest: vi.fn() },
    },
  );
  return {
    bridge: window.aiAssistant!,
    docs,
    pulled,
    enter,
    copyText,
    onPluginEnter,
  };
}

describe("uTools 数据存储适配", () => {
  it("置顶时间随聊天往返保存，取消置顶移除字段，旧聊天无需迁移", () => {
    const { storage, utools, docs } = database();
    storage.save("conversation", {
      id: "c1",
      title: "旧聊天",
      updatedAt: 10,
      ignored: "不属于白名单",
    });
    const reopen = () => createStorage(utools).load().conversations[0];
    const previous = reopen();
    expect(previous.pinnedAt).toBeUndefined();
    expect(previous).not.toHaveProperty("ignored");

    storage.save("conversation", { ...previous, pinnedAt: 20 });
    expect(reopen()).toEqual({ ...previous, pinnedAt: 20 });
    expect(docs.get("qingwen/conversation/c1").value.pinnedAt).toBe(20);

    storage.save("conversation", { ...reopen(), pinnedAt: undefined });
    expect(reopen()).toEqual(previous);
    expect(docs.get("qingwen/conversation/c1").value).not.toHaveProperty(
      "pinnedAt",
    );
  });
  it("真实存储往返保留助手头像和自定义参数，修改默认值不改变既有聊天快照", () => {
    const { storage, utools } = database();
    storage.saveProvider(provider);
    storage.save("assistant", assistant);
    const openStore = () => {
      const persisted = createStorage(utools);
      const realBridge: Bridge = {
        ...memoryBridge().bridge,
        load: persisted.load,
        save: persisted.save,
        loadMessages: persisted.listMessages,
      };
      return createChatStore(realBridge);
    };
    const store = openStore();
    const previous = JSON.parse(JSON.stringify(store.newConversation()));
    const parameters = {
      temperature: 0.35,
      topP: 0.8,
      maxTokens: 256,
      historyLimit: 0,
      stream: false,
    };
    store.saveAssistant({ ...assistant, avatar: "🚀", parameters });

    const reloaded = openStore();
    const saved = reloaded.state.assistants[0]!;
    expect(saved.avatar).toBe("🚀");
    expect(assistantParameters(saved)).toEqual(parameters);
    expect(reloaded.state.conversations).toEqual([previous]);
    expect(reloaded.newConversation().parameters).toEqual(parameters);
    reloaded.saveAssistant({
      ...saved,
      avatar: "🌟",
      parameters: {
        ...parameters,
        temperature: 1,
        historyLimit: 8,
        stream: true,
      },
    });
    const final = openStore();
    expect(final.state.assistants[0]!.avatar).toBe("🌟");
    expect(
      final.state.conversations.find((item) => item.id === previous.id),
    ).toEqual(previous);
    expect(
      final.state.conversations.find((item) => item.id !== previous.id)!
        .parameters,
    ).toEqual(parameters);
  });
  it.each([
    { label: "缺少参数", parameters: undefined },
    { label: "部分参数", parameters: { historyLimit: 0, stream: false } },
  ])("真实存储兼容$label的旧助手记录", ({ parameters }) => {
    const { storage, utools } = database();
    storage.save("assistant", { ...assistant, parameters });
    const reloaded = createStorage(utools).load().assistants[0];
    expect(assistantAvatar(reloaded)).toBe("✨");
    expect(assistantParameters(reloaded)).toEqual({
      ...defaultParameters(),
      ...parameters,
    });
    storage.save("assistant", { ...reloaded, name: "编辑后的旧助手" });
    expect(
      assistantParameters(createStorage(utools).load().assistants[0]),
    ).toEqual({
      ...defaultParameters(),
      ...parameters,
    });
  });
  it("API Key 只进入加密存储，返回的供应商配置不含密钥", () => {
    const { storage, docs, secrets } = database();
    const provider = {
      id: "p1",
      name: "测试",
      apiKey: "should-not-save",
      models: [],
    };
    storage.saveProvider(provider, "synthetic-secret");
    expect(JSON.stringify([...docs.values()])).not.toContain("secret");
    expect(JSON.stringify([...docs.values()])).not.toContain("apiKey");
    expect([...secrets.values()]).toEqual(["synthetic-secret"]);
    expect(storage.load().providers[0].hasApiKey).toBe(true);
    storage.saveProvider(provider);
    expect(storage.getSecret("p1")).toBe("synthetic-secret");
    storage.saveProvider(provider, "");
    expect(storage.getSecret("p1")).toBe("");
  });
  it("跨设备同步后标记本机缺失密钥，且不写入文档", () => {
    const { storage, docs, secrets } = database();
    storage.saveProvider({ id: "p1", name: "测试" }, "device-a-key");
    secrets.clear();
    const loaded = storage.load();
    expect(loaded.providers[0]).toMatchObject({
      hasApiKey: true,
      keyMissing: true,
    });
    expect(JSON.stringify([...docs.values()])).not.toContain("keyMissing");
    storage.saveProvider(loaded.providers[0], "device-b-key");
    expect(storage.load().providers[0]).toMatchObject({ hasApiKey: true });
    expect(storage.load().providers[0].keyMissing).toBeUndefined();
  });
  it("本机缺失密钥时不填密钥保存，保留已保存标记与缺失提示", () => {
    const { storage, docs, secrets } = database();
    storage.saveProvider({ id: "p1", name: "测试" }, "device-a-key");
    secrets.clear();
    const loaded = storage.load();
    const saved = storage.saveProvider(
      { ...loaded.providers[0], name: "改个名" },
      undefined,
    );
    expect(saved).toMatchObject({ hasApiKey: true, keyMissing: true });
    expect(storage.load().providers[0]).toMatchObject({
      name: "改个名",
      hasApiKey: true,
      keyMissing: true,
    });
    expect(JSON.stringify([...docs.values()])).not.toContain("keyMissing");
    storage.saveProvider(storage.load().providers[0], "");
    expect(storage.load().providers[0]).toMatchObject({ hasApiKey: false });
    expect(storage.load().providers[0].keyMissing).toBeUndefined();
  });
  it("写入正确 revision，消息独立落库", () => {
    const { storage, docs } = database();
    storage.save("assistant", { id: "a1", name: "助手" });
    storage.save("assistant", { id: "a1", name: "新名" });
    storage.save("message", { id: "m1", content: "文本" });
    expect(docs.get("qingwen/assistant/a1")._rev).toBe("2");
    expect(docs.size).toBe(2);
    expect(storage.load().assistants[0].name).toBe("新名");
  });
  it("数据库失败不会吞错；供应商失败恢复原密钥", () => {
    const { storage, utools } = database();
    storage.saveProvider({ id: "p1", name: "测试" }, "old-key");
    vi.mocked(utools.db.put).mockReturnValueOnce({
      ok: false,
      message: "disk full",
    } as any);
    expect(() =>
      storage.saveProvider({ id: "p1", name: "新的名称" }, "new-key"),
    ).toThrow("disk full");
    expect(storage.getSecret("p1")).toBe("old-key");
  });
  it("容量限制和缺失加密 API 都显式失败", () => {
    const { storage, utools } = database();
    expect(() =>
      storage.save("message", { id: "large", content: "你".repeat(400000) }),
    ).toThrow("文档容量");
    const unsupported = createStorage({ db: utools.db });
    expect(() => unsupported.saveProvider({ id: "p1" }, "key")).toThrow(
      "不支持加密存储",
    );
    expect(utools.db.put).not.toHaveBeenCalled();
  });
  it("供应商被引用时不可删除，解除引用后密钥一并删除", () => {
    const { storage, secrets } = database();
    storage.saveProvider({ id: "p1" }, "key");
    storage.save("conversation", { id: "c1", providerId: "p1" });
    expect(() => storage.removeProvider("p1")).toThrow("引用");
    storage.remove("conversation", "c1");
    storage.removeProvider("p1");
    expect(secrets.size).toBe(0);
  });
  it("删除供应商时密钥清理失败，配置保留并可重试", () => {
    const { storage, secrets, utools } = database();
    storage.saveProvider({ id: "p1" }, "key");
    vi.mocked(utools.dbCryptoStorage.removeItem).mockImplementationOnce(() => {
      throw new Error("加密存储暂不可用");
    });
    expect(() => storage.removeProvider("p1")).toThrow("加密存储暂不可用");
    expect(storage.list("provider").map((item: any) => item.id)).toEqual([
      "p1",
    ]);
    expect(storage.getSecret("p1")).toBe("key");
    storage.removeProvider("p1");
    expect(storage.list("provider")).toEqual([]);
    expect(secrets.size).toBe(0);
  });
  it("删除供应商时配置删除失败，已删密钥会被恢复", () => {
    const { storage, secrets, utools } = database();
    storage.saveProvider({ id: "p1" }, "key");
    vi.mocked(utools.db.remove).mockReturnValueOnce({
      ok: false,
      message: "disk full",
    } as any);
    expect(() => storage.removeProvider("p1")).toThrow("disk full");
    expect(storage.list("provider").map((item: any) => item.id)).toEqual([
      "p1",
    ]);
    expect(storage.getSecret("p1")).toBe("key");
    storage.removeProvider("p1");
    expect(storage.list("provider")).toEqual([]);
    expect(secrets.size).toBe(0);
  });
  it("消息按会话分键，按需加载、搜索并整会话删除", () => {
    const { storage, docs } = database();
    storage.save("message", {
      id: "m1",
      conversationId: "c1",
      role: "user",
      content: "你好 world",
    });
    storage.save("message", {
      id: "m2",
      conversationId: "c1",
      role: "assistant",
      content: "你好 again",
    });
    storage.save("message", {
      id: "m3",
      conversationId: "c2",
      role: "user",
      content: "另一个会话",
    });
    expect(docs.has("qingwen/message/c1/m1")).toBe(true);
    expect("messages" in storage.load()).toBe(false);
    expect(
      storage
        .listMessages("c1")
        .map((item: any) => item.id)
        .sort(),
    ).toEqual(["m1", "m2"]);
    const hits = storage.searchMessages("你好");
    expect(hits).toEqual([
      { conversationId: "c1", snippet: expect.stringContaining("你好") },
    ]);
    storage.save("message", {
      id: "m1",
      conversationId: "c1",
      role: "user",
      content: "更新后的你好",
    });
    expect(
      storage.listMessages("c1").find((item: any) => item.id === "m1").content,
    ).toBe("更新后的你好");
    storage.remove("message", "m1", "c1");
    expect(storage.listMessages("c1").map((item: any) => item.id)).toEqual([
      "m2",
    ]);
    storage.removeConversationMessages("c1");
    expect(storage.listMessages("c1")).toEqual([]);
    expect(storage.listMessages("c2")).toHaveLength(1);
  });
  it("平铺消息迁移到会话目录后，普通加载不再扫描全部消息", () => {
    const { storage, docs, utools } = database();
    docs.set("qingwen/message/m1", flatMessage("m1", "c1", "旧消息"));
    docs.set("qingwen/message/m2", flatMessage("m2", "c2", "另一个旧消息"));
    expect(storage.listMessages("c1").map((item: any) => item.id)).toEqual([
      "m1",
    ]);
    expect(docs.has("qingwen/message/c1/m1")).toBe(true);
    expect(docs.has("qingwen/message/m1")).toBe(false);
    expect(utools.db.put).toHaveBeenCalledWith(
      expect.not.objectContaining({ _rev: expect.anything() }),
    );
    expect(storage.listMessages("c2").map((item: any) => item.id)).toEqual([
      "m2",
    ]);
    expect(storage.searchMessages("另一个")).toEqual([
      { conversationId: "c2", snippet: "另一个旧消息" },
    ]);
    const fullScans = () =>
      vi
        .mocked(utools.db.allDocs)
        .mock.calls.filter(([prefix]) => prefix === "qingwen/message/").length;
    const scans = fullScans();
    storage.load();
    storage.listMessages("c1");
    storage.load();
    storage.listMessages("c2");
    expect(fullScans()).toBe(scans);
    expect(utools.db.get("qingwen/meta/message-scope")).toBeTruthy();
  });
  it("标记先同步时，冷启动仍补迁晚到的平铺消息，保留已有分键版本", () => {
    const { storage, docs, utools } = database();
    storage.load();
    const late = flatMessage("m1", "c1", "晚到消息");
    const stale = flatMessage("m2", "c1", "过期内容");
    storage.save("message", { ...stale.value, content: "当前内容" });
    const current = docs.get("qingwen/message/c1/m2");
    docs.set(late._id, late);
    docs.set(stale._id, stale);

    const reopened = createStorage(utools);
    reopened.load();
    expect(docs.has(late._id)).toBe(false);
    expect(docs.has(stale._id)).toBe(false);
    expect(docs.get("qingwen/message/c1/m2")).toBe(current);
    expect(reopened.listMessages("c1")).toEqual(
      expect.arrayContaining([late.value, current.value]),
    );
    expect(reopened.searchMessages("过期")).toEqual([]);
    expect(reopened.searchMessages("晚到")).toEqual([
      { conversationId: "c1", snippet: "晚到消息" },
    ]);
  });
  it("补迁写入失败时仍可读、可搜，保留原件直到重试成功", () => {
    const { storage, docs, utools } = database();
    storage.load();
    const late = flatMessage("m1", "c1", "晚到消息");
    const other = flatMessage("m2", "c2", "另一聊天");
    docs.set(late._id, late);
    docs.set(other._id, other);
    const reopened = createStorage(utools);
    utools.db.put.mockReturnValueOnce({ ok: false, rev: "" });
    expect(reopened.listMessages("c1")).toEqual([late.value]);
    expect(docs.get("qingwen/message/c2/m2").value).toEqual(other.value);
    expect(reopened.listMessages("c2")).toEqual([other.value]);
    expect(docs.get(late._id)).toBe(late);
    expect(docs.has("qingwen/message/c1/m1")).toBe(false);
    expect(reopened.searchMessages("晚到")).toHaveLength(1);
    expect(reopened.listMessages("c1")).toEqual([late.value]);
    expect(docs.has(late._id)).toBe(false);
    expect(docs.get("qingwen/message/c1/m1").value).toEqual(late.value);
  });
  it("清理旧副本失败时，读取和搜索只使用分键内容，删除失败不复活旧版", () => {
    const { storage, docs, utools } = database();
    const stale = flatMessage("m1", "c1", "旧副本");
    const current = { ...stale.value, content: "新内容" };
    storage.save("message", current);
    docs.set(stale._id, stale);
    utools.db.remove.mockImplementation((key) => ({
      ok: key !== stale._id && docs.delete(key),
    }));
    expect(storage.listMessages("c1")).toEqual([current]);
    expect(storage.searchMessages("旧副本")).toEqual([]);
    expect(storage.searchMessages("新内容")).toHaveLength(1);
    expect(() => storage.remove("message", "m1", "c1")).toThrow("删除失败");
    expect(() => storage.removeConversationMessages("c1")).toThrow("删除失败");
    expect(docs.get("qingwen/message/c1/m1").value).toEqual(current);
    utools.db.remove.mockReset();
    storage.remove("message", "m1", "c1");
    expect(storage.listMessages("c1")).toEqual([]);
    expect(storage.searchMessages("旧副本")).toEqual([]);
  });
  it("补迁持续失败时，整聊天删除同时清理两种键且不影响其他聊天", () => {
    const { storage, docs, utools } = database();
    storage.load();
    const late = flatMessage("m1", "c1", "晚到消息");
    const other = flatMessage("m3", "c2", "其他聊天");
    docs.set(late._id, late);
    docs.set(other._id, other);
    storage.save("message", { ...late.value, id: "m2" });
    const reopened = createStorage(utools);
    utools.db.put.mockReturnValue({ ok: false, rev: "" });
    reopened.removeConversationMessages("c1");
    expect(docs.has(late._id)).toBe(false);
    expect(docs.has("qingwen/message/c1/m2")).toBe(false);
    expect(reopened.searchMessages("晚到")).toEqual([]);
    expect(reopened.listMessages("c2")).toEqual([other.value]);
  });
});

describe("preload 生命周期", () => {
  it("每次同步先复核晚到消息再通知订阅者，退订后也可直接删除", () => {
    const { bridge, docs, pulled } = preloadHost();
    bridge.load();
    const receive = vi.fn(() => bridge.loadMessages("c1"));
    const unsubscribe = bridge.onDataChange(receive);
    const first = flatMessage("m1", "c1", "第一批");
    docs.set(first._id, first);
    pulled();
    expect(receive).toHaveReturnedWith([first.value]);
    unsubscribe();

    const second = flatMessage("m2", "c1", "第二批");
    docs.set(second._id, second);
    pulled();
    bridge.removeConversationMessages("c1");
    expect(receive).toHaveBeenCalledOnce();
    expect(bridge.searchMessages("批")).toEqual([]);
    expect(bridge.loadMessages("c1")).toEqual([]);
  });
  it("只注册一次宿主监听，按 feature code 分发热启动意图且支持退订", () => {
    const { bridge, enter, onPluginEnter } = preloadHost();
    const first = vi.fn();
    const second = vi.fn();
    const unsubscribe = bridge.onEnter(first);
    const unsubscribeSecond = bridge.onEnter(second);
    expect(onPluginEnter).toHaveBeenCalledOnce();
    const manifest = JSON.parse(
      readFileSync(new URL("../public/plugin.json", import.meta.url), "utf8"),
    );
    const primary = manifest.features.find(
      (feature: { code: string }) => feature.code === "qingwen",
    );
    expect(primary.cmds).toEqual(["轻问", "AI 聊天", "模型对话", "AI 对话"]);
    for (const payload of primary.cmds) enter({ code: primary.code, payload });
    enter({ code: "qingwen", payload: "轻问 新聊天" });
    enter();
    enter({});
    enter({ code: "unknown" });
    expect(first.mock.calls.map(([intent]) => intent)).toEqual(
      Array(8).fill("focus"),
    );

    enter({ code: "qingwen-new-chat", payload: "其他内容" });
    expect(first).toHaveBeenLastCalledWith("new-chat");
    expect(second).toHaveBeenLastCalledWith("new-chat");
    unsubscribe();
    enter({ code: "qingwen-new-chat" });
    expect(first).toHaveBeenCalledTimes(9);
    expect(second).toHaveBeenCalledTimes(10);
    unsubscribeSecond();
    const remounted = vi.fn();
    bridge.onEnter(remounted);
    expect(remounted).not.toHaveBeenCalled();
  });
  it("冷启动新建合并一次，普通聚焦不覆盖，派发前消费且重新挂载不重播", () => {
    const { bridge, enter } = preloadHost();
    enter({ code: "qingwen-new-chat" });
    enter({ code: "qingwen-new-chat" });
    enter({ code: "qingwen" });
    enter();
    const nested = vi.fn();
    let unsubscribeNested!: () => void;
    const receive = vi.fn(() => {
      unsubscribeNested = bridge.onEnter(nested);
    });
    const unsubscribe = bridge.onEnter(receive);
    expect(receive).toHaveBeenCalledExactlyOnceWith("new-chat");
    expect(nested).not.toHaveBeenCalled();
    unsubscribe();
    unsubscribeNested();
    const remounted = vi.fn();
    const unsubscribeRemounted = bridge.onEnter(remounted);
    expect(remounted).not.toHaveBeenCalled();
    unsubscribeRemounted();
    enter({ code: "qingwen" });
    const focus = vi.fn();
    bridge.onEnter(focus);
    expect(focus).toHaveBeenCalledExactlyOnceWith("focus");
  });
  it("测试桥显式派发两种进入意图并支持退订", () => {
    const mock = memoryBridge();
    const receive = vi.fn();
    const unsubscribe = mock.bridge.onEnter(receive);
    mock.enter("focus");
    mock.enter("new-chat");
    expect(receive.mock.calls).toEqual([["focus"], ["new-chat"]]);
    unsubscribe();
    mock.enter("new-chat");
    expect(receive).toHaveBeenCalledTimes(2);
  });
  it("复制只有显式 false 才报错，成功不泄露宿主布尔返回值", () => {
    const { bridge, copyText } = preloadHost();
    copyText.mockReturnValueOnce(false);
    expect(() => bridge.copyText("复制失败")).toThrow("复制失败");
    copyText.mockReturnValueOnce(true);
    expect(bridge.copyText("复制成功")).toBeUndefined();
    expect(bridge.copyText("兼容无返回值")).toBeUndefined();
    copyText.mockImplementationOnce(() => {
      throw new Error("clipboard unavailable");
    });
    expect(() => bridge.copyText("宿主错误")).toThrow("clipboard unavailable");
    expect(copyText).toHaveBeenNthCalledWith(1, "复制失败");
    expect(copyText).toHaveBeenNthCalledWith(2, "复制成功");
  });
  it("隐藏继续生成、结束运行取消、进入和同步事件可取消订阅", () => {
    const mock = database();
    let enter: () => void, out: (kill: boolean) => void, pulled: () => void;
    const native = {
      ...mock.utools,
      copyText: vi.fn(),
      onPluginEnter: (fn: () => void) => {
        enter = fn;
      },
      onPluginOut: (fn: (kill: boolean) => void) => {
        out = fn;
      },
      onDbPull: (fn: () => void) => {
        pulled = fn;
      },
    };
    mock.storage.saveProvider({ id: "p1" }, "");
    const cancel = vi.fn();
    const electronOpen = vi.fn(async () => {});
    const nativeOpen = vi.fn(async () => {});
    const window: any = {};
    runInNewContext(
      readFileSync(new URL("../public/preload.js", import.meta.url), "utf8"),
      {
        utools: { ...native, shellOpenExternal: nativeOpen },
        window,
        require: (path: string) =>
          path === "electron"
            ? { shell: { openExternal: electronOpen } }
            : path.includes("storage")
              ? { createStorage }
              : { startRequest: vi.fn(() => ({ cancel })) },
      },
    );
    const focus = vi.fn(),
      refresh = vi.fn();
    const unsubscribe = window.aiAssistant.onEnter(focus);
    window.aiAssistant.onDataChange(refresh);
    enter!();
    pulled!();
    unsubscribe();
    enter!();
    expect(focus).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    window.aiAssistant.start(
      { providerId: "p1", requestId: "request1" },
      vi.fn(),
    );
    out!(false);
    expect(cancel).not.toHaveBeenCalled();
    out!(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(() =>
      window.aiAssistant.openExternal("javascript:alert(1)"),
    ).toThrow("链接类型");
    window.aiAssistant.openExternal("https://example.com");
    expect(nativeOpen).toHaveBeenCalledWith("https://example.com");
    expect(electronOpen).not.toHaveBeenCalled();
    expect(typeof window.aiAssistant.openExternal).toBe("function");
  });
  it("连接测试复用已保存密钥、支持显式新密钥并返回失败结果", async () => {
    const mock = database();
    const provider = {
      id: "p1",
      name: "测试",
      baseUrl: "http://127.0.0.1:1/v1",
      protocol: "responses",
      models: [{ id: "m1" }],
    };
    mock.storage.saveProvider(provider, "saved-key");
    const probe = vi.fn(async () => ({ ok: true, message: "连接成功" }));
    const window: any = {};
    runInNewContext(
      readFileSync(new URL("../public/preload.js", import.meta.url), "utf8"),
      {
        utools: {
          ...mock.utools,
          onPluginEnter: () => {},
          onPluginOut: () => {},
        },
        window,
        require: (path: string) =>
          path.includes("storage")
            ? { createStorage }
            : {
                startRequest: vi.fn(() => ({ cancel: vi.fn() })),
                probeConnection: probe,
              },
      },
    );
    expect(
      await window.aiAssistant.testConnection({ provider, model: "m1" }),
    ).toEqual({ ok: true, message: "连接成功" });
    expect(probe).toHaveBeenLastCalledWith(provider, "saved-key", "m1");
    await window.aiAssistant.testConnection({
      provider,
      model: "m1",
      apiKey: "typed-key",
    });
    expect(probe).toHaveBeenLastCalledWith(provider, "typed-key", "m1");
    await window.aiAssistant.testConnection({
      provider,
      model: "m1",
      apiKey: "",
    });
    expect(probe).toHaveBeenLastCalledWith(provider, "", "m1");
    expect(
      await window.aiAssistant.testConnection({ provider: null, model: "m1" }),
    ).toMatchObject({ ok: false });
  });
  it("缺少 shellOpenExternal 时回退到 electron.shell", () => {
    const opened: string[] = [];
    const window: any = {};
    runInNewContext(
      readFileSync(new URL("../public/preload.js", import.meta.url), "utf8"),
      {
        utools: {
          onPluginEnter: () => {},
          onPluginOut: () => {},
        },
        window,
        require: (path: string) =>
          path === "electron"
            ? {
                shell: {
                  openExternal: (url: string) => {
                    opened.push(url);
                    return Promise.resolve();
                  },
                },
              }
            : path.includes("storage")
              ? { createStorage }
              : { startRequest: vi.fn(() => ({ cancel: vi.fn() })) },
      },
    );
    window.aiAssistant.openExternal("mailto:a@example.com");
    expect(opened).toEqual(["mailto:a@example.com"]);
  });
  it("electron 模块不可用时 openExternal 回退不抛异常", () => {
    const window: any = {};
    runInNewContext(
      readFileSync(new URL("../public/preload.js", import.meta.url), "utf8"),
      {
        utools: {
          onPluginEnter: () => {},
          onPluginOut: () => {},
        },
        window,
        require: (path: string) => {
          if (path === "electron") throw new Error("module not found");
          return path.includes("storage")
            ? { createStorage }
            : { startRequest: vi.fn(() => ({ cancel: vi.fn() })) };
        },
      },
    );
    expect(() =>
      window.aiAssistant.openExternal("https://example.com"),
    ).not.toThrow();
  });
});
