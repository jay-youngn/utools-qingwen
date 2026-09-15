import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ParameterPanel from "../src/components/ParameterPanel.vue";
import ProviderSettings from "../src/components/ProviderSettings.vue";
import AssistantEditor from "../src/components/AssistantEditor.vue";
import MessageBubble from "../src/components/MessageBubble.vue";
import App from "../src/App.vue";
import { defaultParameters } from "../src/domain";
import { renderMarkdown } from "../src/markdown";
import { createChatStore } from "../src/store";
import { bridge, createPreviewBridge } from "../src/bridge";
import type { GenerationEvent } from "../src/types";
import { assistant, memoryBridge } from "./helpers";

describe("设置与消息界面", () => {
  it("自定义温度允许范围内任意小数，不受步长限制", async () => {
    const wrapper = mount(ParameterPanel, {
      props: { parameters: defaultParameters(), protocol: "responses" },
    });
    await wrapper.get('[aria-label="自定义模型温度"]').trigger("click");
    const input = wrapper.get<HTMLInputElement>('input[aria-label="模型温度"]');
    await input.setValue("0.123");
    expect(input.element.checkValidity()).toBe(true);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")![0]![0]).toMatchObject({
      temperature: 0.123,
    });
    wrapper.unmount();
  });
  it("默认参数开关、0 条上下文和恢复默认", async () => {
    const wrapper = mount(ParameterPanel, {
      props: { parameters: defaultParameters(), protocol: "responses" },
    });
    expect(
      wrapper.get('[aria-label="自定义模型温度"]').attributes("aria-checked"),
    ).toBe("false");
    await wrapper.get('[aria-label="自定义模型温度"]').trigger("click");
    await wrapper.get('input[aria-label="模型温度"]').setValue("0");
    await wrapper.get('input[placeholder="不限制"]').setValue("0");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")![0]![0]).toMatchObject({
      temperature: 0,
      historyLimit: 0,
      stream: true,
    });
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("恢复默认"))!
      .trigger("click");
    expect(
      wrapper.get('[aria-label="自定义模型温度"]').attributes("aria-checked"),
    ).toBe("false");
    wrapper.unmount();
  });
  it("最大 Token 低于 Responses 下限时不提交", async () => {
    const wrapper = mount(ParameterPanel, {
      props: { parameters: defaultParameters(), protocol: "responses" },
    });
    await wrapper.get('[aria-label="自定义最大 Token 数"]').trigger("click");
    await wrapper.get('input[aria-label="最大 Token 数"]').setValue("1");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.find('[role="alert"]').text()).toContain("16");
    expect(wrapper.emitted("save")).toBeUndefined();
    wrapper.unmount();
  });
  it("供应商密钥默认遮罩；留空编辑不覆盖已有密钥", async () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    expect(wrapper.find('input[type="password"]').exists()).toBe(true);
    await wrapper.get("form").trigger("submit");
    expect(mock.bridge.saveProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: "provider-1" }),
      undefined,
    );
    expect(wrapper.text()).toContain("已保存");
    wrapper.unmount();
  });
  it("助手编辑明确提示快照语义", async () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantEditor, { props: { store, assistant } });
    expect(wrapper.text()).toContain("仅对之后新建的聊天生效");
    await wrapper.get("textarea").setValue("你是一名编辑");
    await wrapper.get("form").trigger("submit");
    expect(store.state.assistants[0]!.systemPrompt).toBe("你是一名编辑");
    wrapper.unmount();
  });
  it("代码块复制、外部链接和失败重试通过显式事件处理", async () => {
    const wrapper = mount(MessageBubble, {
      props: {
        assistantName: "助手",
        retryable: true,
        message: {
          id: "m",
          conversationId: "c",
          turnId: "t",
          role: "assistant",
          content: "```js\nconst x = 1\n```\n\n[文档](https://example.com)",
          status: "error",
          createdAt: 1,
          error: "网络中断",
        },
      },
    });
    await wrapper.get("[data-copy-code]").trigger("click");
    expect(wrapper.emitted("copy")![0]).toEqual(["const x = 1\n"]);
    await wrapper.get("a").trigger("click");
    expect(wrapper.emitted("openLink")![0]).toEqual(["https://example.com"]);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "重试")!
      .trigger("click");
    expect(wrapper.emitted("retry")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("安全边界与完整配置流程", () => {
  it("助手选择器移除头像并隐藏底部说明", () => {
    const wrapper = mount(App);
    expect(wrapper.find(".assistant-avatar").exists()).toBe(false);
    expect(wrapper.find(".local-note").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("由你配置，与你对话");
    wrapper.unmount();
  });
  it("聊天列表三点菜单删除会话且不触发行选择", async () => {
    const wrapper = mount(App);
    await wrapper.get(".new-chat").trigger("click");
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    const conversationId = wrapper.find(".conversation-row").classes();
    const menuButton = wrapper.find(".conversation-menu-button");
    await menuButton.trigger("click");
    expect(menuButton.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[role="menuitem"]').text()).toContain("删除会话");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await wrapper.get('[role="menuitem"]').trigger("click");
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(conversationId).toContain("active");
    wrapper.unmount();
  });
  it("从侧栏连续创建多个助手，编辑后再次新建不会覆盖原助手，重载保留全部助手", async () => {
    const mock = memoryBridge();
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App);
    for (const name of ["翻译助手", "代码助手"]) {
      await wrapper
        .findAll("button")
        .find((button) => button.text() === "创建助手")!
        .trigger("click");
      expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
        "新建助手",
      );
      expect(
        wrapper.get<HTMLInputElement>(
          'input[placeholder="例如：写作搭档、代码助手"]',
        ).element.value,
      ).toBe("");
      await wrapper
        .get('input[placeholder="例如：写作搭档、代码助手"]')
        .setValue(name);
      await wrapper.get("form").trigger("submit");
      expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
      await wrapper.get('[aria-label="编辑当前助手"]').trigger("click");
      await wrapper.get('[role="dialog"] textarea').setValue(`${name}的提示词`);
      await wrapper.get("form").trigger("submit");
    }
    expect(
      wrapper
        .get('[aria-label="选择助手"]')
        .findAll("option")
        .map((option) => option.text()),
    ).toEqual([assistant.name, "翻译助手", "代码助手"]);
    const restored = createChatStore(mock.bridge);
    expect(new Set(restored.state.assistants.map((item) => item.id)).size).toBe(
      3,
    );
    expect(restored.state.assistants.map((item) => item.systemPrompt)).toEqual([
      assistant.systemPrompt,
      "翻译助手的提示词",
      "代码助手的提示词",
    ]);
    await wrapper.get('[aria-label="选择助手"]').setValue(assistant.id);
    expect(wrapper.get(".assistant-badge").text()).toBe(assistant.name);
    wrapper.unmount();
  });
  it.each<GenerationEvent>([
    { type: "done", status: "completed", text: "完整回复" },
    { type: "done", status: "incomplete", text: "部分回复" },
    { type: "done", status: "refused", text: "无法回答" },
    {
      type: "error",
      error: { code: "unexpected_eof", message: "连接提前结束" },
    },
    { type: "cancelled" },
  ])(
    "收到终态 $type/$status 后清除消息动画、侧栏活动标记和停止按钮",
    async (event) => {
      const mock = memoryBridge();
      vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
      vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
      vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
      const wrapper = mount(App);
      await wrapper.get('[aria-label="输入消息"]').setValue("测试");
      await wrapper.get('[aria-label="发送消息"]').trigger("click");
      mock.latest().emit({ type: "delta", text: "部分回复" });
      await nextTick();
      expect(wrapper.find('[aria-label="正在生成"]').exists()).toBe(true);
      expect(wrapper.find('[aria-label="停止生成"]').exists()).toBe(true);
      mock.latest().emit(event);
      await nextTick();
      expect(wrapper.find('[aria-label="正在生成"]').exists()).toBe(false);
      expect(wrapper.find(".activity-dot").exists()).toBe(false);
      expect(wrapper.find('[aria-label="停止生成"]').exists()).toBe(false);
      expect(wrapper.find('[aria-label="复制回复"]').exists()).toBe(true);
      wrapper.unmount();
    },
  );
  it("Markdown 不执行 HTML、不加载图片、不产生危险链接", () => {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(
      "<script>alert(1)</script>\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert%281%29)\n\n[x](file:///etc/passwd)\n\n![图片](https://example.com/track.png)\n\n[正常](https://example.com)",
    );
    expect(root.querySelector("script,img,iframe,svg")).toBeNull();
    expect(
      [...root.querySelectorAll("a")].map((a) => a.getAttribute("href")),
    ).toEqual(["https://example.com"]);
    root.innerHTML = renderMarkdown(
      "前缀 ![图片说明](https://example.com/image.png)",
    );
    expect(root.textContent?.trim()).toBe("前缀 图片说明");
  });
  it("浏览器预览拒绝保存真实 Key 或发请求", () => {
    const preview = createPreviewBridge();
    expect(() =>
      preview.saveProvider({ id: "p" } as any, "synthetic-secret"),
    ).toThrow("不保存 API Key");
    expect(() => preview.start({} as any, vi.fn())).toThrow("界面预览");
  });
  it("从空配置添加供应商、选择模型并打开聊天参数", async () => {
    const wrapper = mount(App);
    expect(wrapper.text()).toContain("今天，想聊些什么？");
    await wrapper
      .findAll("button")
      .find((button) => button.text().includes("添加供应商"))!
      .trigger("click");
    await wrapper
      .get('input[placeholder="例如：我的模型服务"]')
      .setValue("本地服务");
    await wrapper.get('input[type="url"]').setValue("http://localhost:1234/v1");
    await wrapper.get('input[aria-label="模型 ID 1"]').setValue("custom-model");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.text()).toContain("已保存");
    expect(wrapper.get(".count-pill").text()).toBe("1");
    await wrapper.get('[aria-label="关闭"]').trigger("click");
    const option = wrapper
      .get('select[aria-label="聊天模型"]')
      .findAll("option")
      .find((item) => item.text() === "custom-model")!;
    await wrapper
      .get('select[aria-label="聊天模型"]')
      .setValue(option.element.value);
    await wrapper.get('[title="设置当前聊天参数"]').trigger("click");
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "聊天参数",
    );
    wrapper.unmount();
  });
});
