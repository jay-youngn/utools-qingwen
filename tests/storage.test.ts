// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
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

describe("uTools 数据存储适配", () => {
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
  it("写入正确 revision，消息独立落库", () => {
    const { storage, docs } = database();
    storage.save("assistant", { id: "a1", name: "助手" });
    storage.save("assistant", { id: "a1", name: "新名" });
    storage.save("message", { id: "m1", content: "文本" });
    expect(docs.get("simple-ai/assistant/a1")._rev).toBe("2");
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
});

describe("preload 生命周期", () => {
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
});
