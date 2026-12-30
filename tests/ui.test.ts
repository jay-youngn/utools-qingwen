import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ParameterPanel from "../src/components/ParameterPanel.vue";
import ProviderSettings from "../src/components/ProviderSettings.vue";
import AssistantManager from "../src/components/AssistantManager.vue";
import MessageBubble from "../src/components/MessageBubble.vue";
import ConfirmDialog from "../src/components/ConfirmDialog.vue";
import App from "../src/App.vue";
import { defaultParameters, assistantAvatar, modelValue } from "../src/domain";
import { ALL_EMOJI, recentAvatars, searchEmoji } from "../src/emoji";
import { markdownToPlainText, renderMarkdown } from "../src/markdown";
import { createChatStore } from "../src/store";
import { bridge, createPreviewBridge } from "../src/bridge";
import type { GenerationEvent } from "../src/types";
import { assistant, memoryBridge, provider } from "./helpers";

beforeEach(() => localStorage.clear());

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
  it("清空自定义数值后恢复模型默认且可提交", async () => {
    const wrapper = mount(ParameterPanel, {
      props: { parameters: defaultParameters(), protocol: "responses" },
    });
    await wrapper.get('[aria-label="自定义模型温度"]').trigger("click");
    await wrapper.get('input[aria-label="模型温度"]').setValue("0.5");
    await wrapper.get('input[aria-label="模型温度"]').setValue("");
    expect(
      wrapper.get('[aria-label="自定义模型温度"]').attributes("aria-checked"),
    ).toBe("false");
    expect(wrapper.text()).toContain("模型默认");
    expect(wrapper.get("form").element.checkValidity()).toBe(true);
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("save")![0]![0]).toMatchObject({
      temperature: null,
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
  it("供应商本机缺失密钥时显示提示，重新填写保存后消失", async () => {
    const mock = memoryBridge({
      providers: [{ ...provider, hasApiKey: true, keyMissing: true }],
    });
    const store = createChatStore(mock.bridge);
    const wrapper = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    expect(wrapper.get(".key-missing").text()).toContain(
      "本机加密存储中找不到",
    );
    await wrapper.get('input[type="password"]').setValue("sk-reentered");
    await wrapper.get("form").trigger("submit");
    expect(mock.bridge.saveProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: provider.id }),
      "sk-reentered",
    );
    expect(wrapper.find(".key-missing").exists()).toBe(false);
    wrapper.unmount();
  });
  it("缺失密钥时仅改名称保存，提示仍在且已保存标记不丢", async () => {
    const mock = memoryBridge({
      providers: [{ ...provider, hasApiKey: true, keyMissing: true }],
    });
    const store = createChatStore(mock.bridge);
    const wrapper = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    await wrapper.get('input[maxlength="80"]').setValue("改个名");
    await wrapper.get("form").trigger("submit");
    expect(mock.bridge.saveProvider).toHaveBeenCalledWith(
      expect.objectContaining({ id: provider.id, name: "改个名" }),
      undefined,
    );
    expect(wrapper.get(".key-missing").text()).toContain(
      "本机加密存储中找不到",
    );
    expect(store.state.providers[0]).toMatchObject({
      hasApiKey: true,
      keyMissing: true,
    });
    wrapper.unmount();
  });
  it("供应商测试连接展示成功与失败结果，并把表单与密钥传给存储层", async () => {
    const mock = memoryBridge();
    vi.mocked(mock.bridge.testConnection)
      .mockResolvedValueOnce({ ok: false, message: "认证失败，请检查 API Key" })
      .mockResolvedValueOnce({ ok: true, message: "连接成功" });
    const store = createChatStore(mock.bridge);
    const wrapper = mount(ProviderSettings, {
      props: { store, preview: false },
      attachTo: document.body,
    });
    const testButton = () =>
      wrapper
        .findAll("button")
        .find((button) => button.text().includes("测试连接"))!;
    await testButton().trigger("click");
    await flushPromises();
    expect(wrapper.get(".test-result").text()).toContain("认证失败");
    expect(wrapper.get(".test-result").classes()).not.toContain("ok");
    expect(mock.bridge.testConnection).toHaveBeenLastCalledWith({
      provider: expect.objectContaining({
        id: provider.id,
        baseUrl: provider.baseUrl,
      }),
      model: "test-model",
      apiKey: undefined,
    });
    await wrapper.get('input[type="password"]').setValue("sk-new");
    await testButton().trigger("click");
    await flushPromises();
    expect(mock.bridge.testConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({ apiKey: "sk-new", model: "test-model" }),
    );
    expect(wrapper.get(".test-result.ok").text()).toContain("连接成功");
    wrapper.unmount();
  });
  it("助手编辑明确提示快照语义", async () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, { props: { store } });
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
    const codeCopy = wrapper.get("[data-copy-code]");
    await codeCopy.trigger("click");
    const [code, copied] = wrapper.emitted<[string, () => void]>("copy")![0]!;
    expect(code).toBe("const x = 1\n");
    expect(codeCopy.attributes("data-copied")).toBeUndefined();
    copied();
    expect(codeCopy.attributes("data-copied")).toBe("true");
    await wrapper.get("a").trigger("click");
    expect(wrapper.emitted("openLink")![0]).toEqual(["https://example.com"]);
    await wrapper.get('[aria-label="重新生成"]').trigger("click");
    expect(wrapper.emitted("retry")).toHaveLength(1);
    wrapper.unmount();
  });
});

describe("安全边界与完整配置流程", () => {
  it("侧栏顶部直接显示助手选择器，仍可打开和收起侧栏", async () => {
    const wrapper = mount(App);
    const sidebar = wrapper.get(".sidebar");
    expect(sidebar.find("img").exists()).toBe(false);
    expect(sidebar.text()).not.toContain("轻问");
    expect(sidebar.get("button").attributes("role")).toBe("combobox");
    await wrapper.get('[aria-label="打开侧栏"]').trigger("click");
    expect(sidebar.classes()).toContain("is-open");
    await sidebar.get('[aria-label="收起侧栏"]').trigger("click");
    expect(sidebar.classes()).not.toContain("is-open");
    wrapper.unmount();
  });
  it("空态只保留一行标题与助手头像，隐藏底部说明", () => {
    const wrapper = mount(App);
    expect(wrapper.get(".assistant-trigger-avatar").text()).toBe("✨");
    expect(wrapper.get(".welcome-symbol .emoji").text()).toBe("✨");
    expect(wrapper.get(".welcome h2").text()).toBe("今天想聊点什么？");
    expect(wrapper.find(".suggestions").exists()).toBe(false);
    expect(wrapper.find(".local-note").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("由你配置，与你对话");
    wrapper.unmount();
  });
  it("聊天列表三点菜单删除会话且不触发行选择", async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await wrapper.get(".new-chat").trigger("click");
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    const conversationId = wrapper.find(".conversation-row").classes();
    const menuButton = wrapper.find(".conversation-menu-button");
    await menuButton.trigger("click");
    expect(menuButton.attributes("aria-expanded")).toBe("true");
    const menuItems = wrapper.findAll('[role="menuitem"]');
    expect(menuItems.map((item) => item.text())).toEqual([
      "重命名聊天",
      "查看系统提示词",
      "置顶",
      "删除会话",
    ]);
    await menuItems[3]!.trigger("click");
    await nextTick();
    await nextTick();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "删除聊天",
    );
    const cancel = wrapper.get("[data-confirm-cancel]");
    expect(document.activeElement).toBe(cancel.element);
    await wrapper.get(".button.danger-solid").trigger("click");
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    expect(conversationId).toContain("active");
    wrapper.unmount();
  });
  it("聊天菜单在根层渲染，方向键切换菜单项，点击外侧、Tab 或 Esc 关闭并把焦点还给触发按钮", async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await wrapper.get(".new-chat").trigger("click");
    const menuButton = wrapper.get(".conversation-menu-button");
    await menuButton.trigger("click");
    expect(wrapper.find(".app-shell > .conversation-menu").exists()).toBe(true);
    expect(menuButton.attributes("aria-haspopup")).toBe("menu");
    expect(menuButton.attributes("aria-controls")).toBe("chat-menu");
    expect(wrapper.get('[role="menu"]').attributes("id")).toBe("chat-menu");
    expect(wrapper.get('[role="menu"]').attributes("aria-label")).toBe(
      "聊天操作",
    );
    const menuItems = wrapper.findAll('[role="menuitem"]');
    expect(document.activeElement).toBe(menuItems[0]!.element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
    expect(document.activeElement).toBe(menuItems[1]!.element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    expect(document.activeElement).toBe(menuItems[0]!.element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    expect(document.activeElement).toBe(menuItems[3]!.element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Home" }));
    expect(document.activeElement).toBe(menuItems[0]!.element);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    await nextTick();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await menuButton.trigger("click");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    await menuButton.trigger("click");
    expect(wrapper.find('[role="menu"]').exists()).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(document.activeElement).toBe(menuButton.element);
    wrapper.unmount();
  });
  it("顶栏更多菜单收纳重命名、系统提示词与删除聊天", async () => {
    const wrapper = mount(App, { attachTo: document.body });
    await wrapper.get(".new-chat").trigger("click");
    await wrapper.get(".header-menu-button").trigger("click");
    const items = wrapper.findAll('[role="menuitem"]');
    expect(items.map((item) => item.text())).toEqual([
      "查看系统提示词",
      "重命名聊天",
      "置顶",
      "删除聊天",
    ]);
    expect(document.activeElement).toBe(items[0]!.element);
    await items[1]!.trigger("click");
    await nextTick();
    await nextTick();
    expect(wrapper.find('[role="menu"]').exists()).toBe(false);
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "重命名聊天",
    );
    wrapper.unmount();
  });
  it("确认弹窗默认聚焦取消，Esc 关闭不执行确认", async () => {
    const wrapper = mount(ConfirmDialog, {
      props: { title: "删除聊天", message: "确认删除？" },
      attachTo: document.body,
    });
    await nextTick();
    await nextTick();
    expect(document.activeElement).toBe(
      wrapper.get("[data-confirm-cancel]").element,
    );
    await wrapper.get(".modal-backdrop").trigger("keydown", { key: "Escape" });
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(wrapper.emitted("confirm")).toBeUndefined();
    wrapper.unmount();
  });
  it("流式增量按节流刷新，终态立即输出完整文本", async () => {
    vi.useFakeTimers();
    try {
      const base = {
        id: "m2",
        conversationId: "c",
        turnId: "t",
        role: "assistant" as const,
        createdAt: 1,
      };
      const wrapper = mount(MessageBubble, {
        props: {
          assistantName: "助手",
          message: { ...base, content: "半句", status: "generating" as const },
        },
      });
      await wrapper.setProps({
        message: { ...base, content: "半句继续", status: "generating" },
      });
      expect(wrapper.get(".markdown").text()).toBe("半句");
      await vi.advanceTimersByTimeAsync(79);
      expect(wrapper.get(".markdown").text()).toBe("半句");
      await vi.advanceTimersByTimeAsync(1);
      expect(wrapper.get(".markdown").text()).toContain("半句继续");
      await wrapper.setProps({
        message: { ...base, content: "半句继续完成", status: "generating" },
      });
      await wrapper.setProps({
        message: { ...base, content: "半句继续完成。", status: "completed" },
      });
      expect(wrapper.get(".markdown").text()).toContain("半句继续完成。");
      wrapper.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
  it("无会话时选模型或改参数不创建空聊天，首次发送时带入", async () => {
    const mock = memoryBridge({ conversations: [], messages: [] });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    const wrapper = mount(App);
    const modelSelect = wrapper.get<HTMLSelectElement>(
      'select[aria-label="聊天模型"]',
    );
    await modelSelect.setValue(modelValue(provider.id, "test-model"));
    await wrapper.get('[title="设置当前聊天参数"]').trigger("click");
    await wrapper.get('[aria-label="自定义模型温度"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    expect(mock.bridge.save).not.toHaveBeenCalled();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    expect(wrapper.get(".composer-caption").text()).toContain("流式输出");
    await wrapper.get('[aria-label="输入消息"]').setValue("你好");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    expect(mock.data.conversations).toHaveLength(1);
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: provider.id,
      modelId: "test-model",
      parameters: { temperature: 1, stream: true },
    });
    expect(mock.latest().input.model).toBe("test-model");
    wrapper.unmount();
  });
  it("删除供应商与助手走自绘确认框，取消不执行删除", async () => {
    const mock = memoryBridge({
      assistants: [
        assistant,
        { ...assistant, id: "assistant-2", name: "备用助手" },
      ],
    });
    const store = createChatStore(mock.bridge);
    const providerModal = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    await providerModal
      .findAll("button")
      .find((button) => button.text().includes("删除供应商"))!
      .trigger("click");
    expect(
      providerModal.findAll('[role="dialog"]').at(-1)!.attributes("aria-label"),
    ).toBe("删除供应商");
    await providerModal.get("[data-confirm-cancel]").trigger("click");
    expect(providerModal.findAll('[role="dialog"]')).toHaveLength(1);
    expect(providerModal.get('[role="dialog"]').attributes("aria-label")).toBe(
      "模型供应商",
    );
    expect(store.state.providers).toHaveLength(1);
    providerModal.unmount();
    const editor = mount(AssistantManager, { props: { store } });
    await editor
      .findAll("button")
      .find((button) => button.text().includes("删除助手"))!
      .trigger("click");
    expect(
      editor.findAll('[role="dialog"]').at(-1)!.attributes("aria-label"),
    ).toBe("删除助手");
    await editor.get(".button.danger-solid").trigger("click");
    expect(store.state.assistants).toHaveLength(1);
    expect(store.state.assistantId).toBe("assistant-2");
    expect(editor.get<HTMLInputElement>("#assistant-name").element.value).toBe(
      "备用助手",
    );
    editor.unmount();
  });
  it("仅剩一个助手时删除按钮禁用", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, { props: { store } });
    const button = wrapper
      .findAll("button")
      .find((item) => item.text().includes("删除助手"))!;
    expect(button.attributes("disabled")).toBeDefined();
    expect(button.attributes("title")).toContain("至少保留一个助手");
    expect(wrapper.find('[role="dialog"]').attributes("aria-label")).toBe(
      "管理助手",
    );
    wrapper.unmount();
  });
  it("供应商弹窗默认选中当前聊天使用的供应商，而不是列表第一个", () => {
    const other = {
      ...provider,
      id: "provider-2",
      name: "第二个供应商",
      models: [{ id: "model-2", name: "模型二" }],
    };
    const mock = memoryBridge({ providers: [provider, other] });
    const store = createChatStore(mock.bridge);
    store.newConversation({ providerId: other.id, modelId: "model-2" });
    const wrapper = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="例如：我的模型服务"]')
        .element.value,
    ).toBe("第二个供应商");
    wrapper.unmount();
  });
  it("最后一条已完成的回复也提供重新生成", async () => {
    const mock = memoryBridge();
    const seed = createChatStore(mock.bridge);
    seed.send("问题");
    mock.latest().emit({ type: "done", status: "completed", text: "完整回复" });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    const wrapper = mount(App);
    await wrapper.get(".conversation-item").trigger("click");
    const actions = wrapper.get(".message.assistant .message-actions");
    expect(actions.text()).toBe("");
    expect(
      actions.findAll("button").map((button) => button.attributes("title")),
    ).toEqual(["复制 Markdown", "复制纯文本", "重新生成"]);
    wrapper.unmount();
  });
  it("删除被引用的供应商时可把助手与聊天改指向其他供应商的模型", async () => {
    const other = {
      ...provider,
      id: "provider-2",
      name: "新供应商",
      models: [{ id: "new-model", name: "新模型" }],
    };
    const mock = memoryBridge({ providers: [provider, other] });
    const store = createChatStore(mock.bridge);
    store.newConversation();
    const modal = mount(ProviderSettings, {
      props: { store, preview: false },
    });
    await modal
      .findAll("button")
      .find((button) => button.text().includes("删除供应商"))!
      .trigger("click");
    const dialog = modal.findAll('[role="dialog"]').at(-1)!;
    expect(dialog.text()).toContain("1 个助手和 1 个聊天");
    await dialog.get("select").setValue(modelValue(other.id, "new-model"));
    await modal.get(".button.danger-solid").trigger("click");
    expect(store.state.providers.map((item) => item.id)).toEqual([other.id]);
    expect(store.state.assistants[0]).toMatchObject({
      providerId: other.id,
      modelId: "new-model",
    });
    expect(mock.data.conversations[0]).toMatchObject({
      providerId: other.id,
      modelId: "new-model",
    });
    modal.unmount();
  });
  it("从侧栏连续新建多个助手，保存后留在面板，重载保留全部助手，下拉可切换", async () => {
    const mock = memoryBridge();
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "管理助手")!
      .trigger("click");
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "管理助手",
    );
    for (const name of ["翻译助手", "代码助手"]) {
      await wrapper
        .findAll("button")
        .find((button) => button.text() === "新建助手")!
        .trigger("click");
      await nextTick();
      expect(
        wrapper.get<HTMLInputElement>(
          'input[placeholder="例如：写作搭档、代码助手"]',
        ).element.value,
      ).toBe("");
      await wrapper
        .get('input[placeholder="例如：写作搭档、代码助手"]')
        .setValue(name);
      await wrapper.get("form").trigger("submit");
      await nextTick();
      await wrapper.get("form textarea").setValue(`${name}的提示词`);
      await wrapper.get("form").trigger("submit");
      await nextTick();
      expect(wrapper.get(".manager-item.selected").text()).toContain(name);
    }
    await wrapper.get('[role="dialog"] [aria-label="关闭"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false);
    const restored = createChatStore(mock.bridge);
    expect(new Set(restored.state.assistants.map((item) => item.id)).size).toBe(
      3,
    );
    expect(restored.state.assistants.map((item) => item.systemPrompt)).toEqual([
      assistant.systemPrompt,
      "翻译助手的提示词",
      "代码助手的提示词",
    ]);
    await wrapper.get(".assistant-trigger").trigger("click");
    expect(
      wrapper.findAll(".assistant-option-name").map((item) => item.text()),
    ).toEqual([assistant.name, "翻译助手", "代码助手"]);
    await wrapper.findAll(".assistant-option")[0]!.trigger("click");
    await nextTick();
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
    const code = renderMarkdown("```js\nconst x = 1\n```");
    expect(code).toContain("hljs-keyword");
    expect(code).toContain("hljs-number");
  });
  it("浏览器预览拒绝保存真实 Key 或发请求", async () => {
    const preview = createPreviewBridge();
    expect(() =>
      preview.saveProvider({ id: "p" } as any, "synthetic-secret"),
    ).toThrow("不保存 API Key");
    expect(() => preview.start({} as any, vi.fn())).toThrow("界面预览");
    await expect(preview.testConnection({} as any)).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("浏览器预览"),
    });
  });
  it("从空配置添加供应商、选择模型并打开聊天参数", async () => {
    const wrapper = mount(App);
    expect(wrapper.text()).toContain("今天想聊点什么？");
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
  const seedConversation = (
    id: string,
    title: string,
    updatedAt: number,
    extra: Record<string, unknown> = {},
  ) => ({
    id,
    assistantId: assistant.id,
    title,
    systemPrompt: "提示词",
    providerId: provider.id,
    modelId: "test-model",
    parameters: defaultParameters(),
    createdAt: 1,
    updatedAt,
    ...extra,
  });
  const seedMessage = (
    id: string,
    conversationId: string,
    content: string,
    role: "user" | "assistant" = "user",
    createdAt = 1,
    turnId = `turn-${id}`,
  ) => ({
    id,
    conversationId,
    turnId,
    role,
    content,
    status: "completed" as const,
    createdAt,
  });
  it("侧栏搜索按标题和消息内容过滤并展示摘要", async () => {
    const mock = memoryBridge({
      conversations: [
        seedConversation("c1", "旅行计划", 20),
        seedConversation("c2", "代码评审", 10),
      ],
      messages: [
        seedMessage("m1", "c1", "想去杭州看西湖"),
        seedMessage("m2", "c2", "帮我看看函数"),
      ],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "searchMessages").mockImplementation(
      mock.bridge.searchMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.useFakeTimers();
    const settle = async () => {
      vi.advanceTimersByTime(150);
      await nextTick();
    };
    const wrapper = mount(App);
    expect(wrapper.findAll(".conversation-row")).toHaveLength(2);
    const input = wrapper.get('input[aria-label="搜索聊天"]');
    await input.setValue("西湖");
    await settle();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    expect(wrapper.get(".conversation-title").text()).toBe("旅行计划");
    expect(wrapper.get(".conversation-snippet").text()).toContain("西湖");
    await input.setValue("代码评审");
    await settle();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    expect(wrapper.get(".conversation-title").text()).toBe("代码评审");
    expect(wrapper.find(".conversation-snippet").exists()).toBe(false);
    await input.setValue("不存在的关键词");
    await settle();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    expect(wrapper.text()).toContain("没有匹配的聊天");
    await wrapper.get('[aria-label="清除搜索"]').trigger("click");
    await nextTick();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(2);
    wrapper.unmount();
    vi.useRealTimers();
  });
  it("侧栏搜索防抖，连续输入只读取一次消息索引", async () => {
    const mock = memoryBridge({
      conversations: [seedConversation("c1", "旅行计划", 20)],
      messages: [seedMessage("m1", "c1", "想去杭州看西湖")],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "searchMessages").mockImplementation(
      mock.bridge.searchMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.useFakeTimers();
    const wrapper = mount(App);
    const input = wrapper.get('input[aria-label="搜索聊天"]');
    await input.setValue("西");
    vi.advanceTimersByTime(80);
    await input.setValue("西湖");
    vi.advanceTimersByTime(80);
    expect(mock.bridge.searchMessages).not.toHaveBeenCalled();
    vi.advanceTimersByTime(70);
    await nextTick();
    expect(mock.bridge.searchMessages).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    vi.useRealTimers();
  });
  it("长聊天默认渲染最近一页消息并可加载更早", async () => {
    const mock = memoryBridge({
      conversations: [seedConversation("c1", "长对话", 20)],
      messages: Array.from({ length: 40 }, (_, index) =>
        seedMessage(
          `m${index}`,
          "c1",
          `消息 ${index}`,
          index % 2 === 0 ? "user" : "assistant",
          index + 1,
          `turn-${Math.floor(index / 2)}`,
        ),
      ),
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App);
    await wrapper.get(".conversation-item").trigger("click");
    await nextTick();
    expect(wrapper.findAll(".message")).toHaveLength(30);
    expect(wrapper.get(".load-older").text()).toContain("10 条");
    await wrapper.get(".load-older").trigger("click");
    await nextTick();
    expect(wrapper.findAll(".message")).toHaveLength(40);
    expect(wrapper.find(".load-older").exists()).toBe(false);
    wrapper.unmount();
  });
  it("缺失回复提示不计入分页，仅最后未匹配提问可重试，远端回复到达后消失", async () => {
    const pairs = Array.from({ length: 38 }, (_, index) =>
      seedMessage(
        `m${index}`,
        "c1",
        `消息 ${index}`,
        index % 2 === 0 ? "user" : "assistant",
        index + 2,
        `turn-${Math.floor(index / 2)}`,
      ),
    );
    const last = seedMessage("last", "c1", "最新提问", "user", 50);
    const mock = memoryBridge({
      conversations: [seedConversation("c1", "长对话", 20)],
      messages: [
        seedMessage("old", "c1", "很久以前的未回复提问"),
        ...pairs,
        last,
      ],
    });
    let sync: () => void = () => {};
    vi.spyOn(bridge, "onDataChange").mockImplementation((callback) => {
      sync = callback;
      return () => {};
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    const wrapper = mount(App);
    await wrapper.get(".conversation-item").trigger("click");
    expect(wrapper.findAll(".message")).toHaveLength(30);
    expect(wrapper.get(".load-older").text()).toContain("10 条");
    expect(wrapper.text()).toContain("另一设备可能仍在生成");
    expect(wrapper.text()).toContain("可能重复请求");
    expect(wrapper.findAll(".message-status")).toHaveLength(1);
    await wrapper.get(".load-older").trigger("click");
    expect(wrapper.findAll(".message")).toHaveLength(40);
    expect(wrapper.findAll(".message-status")).toHaveLength(2);
    const retries = wrapper
      .findAll("button")
      .filter((item) => item.text() === "重试回复");
    expect(retries).toHaveLength(1);
    expect(mock.bridge.save).not.toHaveBeenCalled();
    mock.data.messages.push(
      seedMessage("reply", "c1", "远端回复", "assistant", 51, last.turnId),
    );
    await retries[0]!.trigger("click");
    expect(wrapper.text()).toContain("远端回复");
    expect(
      wrapper.findAll("button").filter((item) => item.text() === "重试回复"),
    ).toHaveLength(0);
    expect(mock.bridge.start).not.toHaveBeenCalled();
    sync();
    await nextTick();
    expect(wrapper.findAll(".message")).toHaveLength(41);
    expect(mock.data.messages).toHaveLength(41);
    wrapper.unmount();
  });
  it("缺失回复手动重试开始后隐藏提示，停止仍显示真实取消状态", async () => {
    const last = seedMessage("last", "c1", "等待回复的问题");
    const mock = memoryBridge({
      conversations: [seedConversation("c1", "会话", 1)],
      messages: [last],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    vi.spyOn(bridge, "cancel").mockImplementation(mock.bridge.cancel);
    const wrapper = mount(App);
    await wrapper.get(".conversation-item").trigger("click");
    await wrapper
      .findAll("button")
      .find((item) => item.text() === "重试回复")!
      .trigger("click");
    expect(wrapper.text()).not.toContain("尚未收到回复");
    expect(wrapper.find('[aria-label="正在生成"]').exists()).toBe(true);
    expect(mock.latest().input.messages).toEqual([
      { role: "user", content: last.content },
    ]);
    await wrapper.get('[aria-label="停止生成"]').trigger("click");
    expect(wrapper.text()).toContain("已停止生成");
    expect(wrapper.text()).not.toContain("尚未收到回复");
    expect(mock.data.messages).toHaveLength(2);
    wrapper.unmount();
  });
  it("缺失回复重试读取失败显示错误并保留提示，不发模型请求", async () => {
    const mock = memoryBridge({
      conversations: [seedConversation("c1", "会话", 1)],
      messages: [seedMessage("last", "c1", "等待回复的问题")],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    const wrapper = mount(App);
    await wrapper.get(".conversation-item").trigger("click");
    vi.mocked(mock.bridge.loadMessages).mockImplementationOnce(() => {
      throw new Error("数据库暂时无法读取");
    });
    await wrapper
      .findAll("button")
      .find((item) => item.text() === "重试回复")!
      .trigger("click");
    expect(wrapper.get(".error-banner").text()).toContain("数据库暂时无法读取");
    expect(wrapper.text()).toContain("尚未收到回复");
    expect(mock.bridge.start).not.toHaveBeenCalled();
    expect(mock.data.messages).toHaveLength(1);
    wrapper.unmount();
  });
  it("草稿持久化，重新打开后仍在，发送后清除", async () => {
    localStorage.removeItem("qingwen:drafts");
    const mock = memoryBridge({ conversations: [], messages: [] });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    const first = mount(App);
    await first.get('[aria-label="输入消息"]').setValue("尚未发送的草稿");
    first.unmount();
    expect(localStorage.getItem("qingwen:drafts")).toContain("尚未发送的草稿");
    const second = mount(App);
    const textarea = second.get<HTMLTextAreaElement>('[aria-label="输入消息"]');
    expect(textarea.element.value).toBe("尚未发送的草稿");
    await second.get('[aria-label="发送消息"]').trigger("click");
    second.unmount();
    expect(localStorage.getItem("qingwen:drafts")).toBeNull();
  });
  it("重命名期间目标被同步删除，不能把标题写到当前聊天", async () => {
    const mock = memoryBridge({
      conversations: [
        seedConversation("a", "当前", 20),
        seedConversation("b", "待改", 10),
      ],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const subscribe = vi.spyOn(bridge, "onDataChange");
    const wrapper = mount(App, { attachTo: document.body });
    await wrapper.get(".conversation-item").trigger("click");
    await wrapper
      .findAll(".conversation-row")[1]!
      .get(".conversation-menu-button")
      .trigger("click");
    await wrapper.get('[role="menuitem"]').trigger("click");
    const dialog = wrapper.get('[role="dialog"]');
    await dialog.get("input").setValue("不能写到当前聊天");
    mock.data.conversations.pop();
    subscribe.mock.calls[0]![0]();
    await dialog.get("form").trigger("submit");
    expect(mock.data.conversations[0]!.title).toBe("当前");
    expect(wrapper.get(".error-banner").text()).toContain("聊天不存在");
    wrapper.unmount();
  });
  it("侧栏会话菜单可重命名指定会话并查看其系统提示词", async () => {
    const mock = memoryBridge({
      conversations: [
        seedConversation("c1", "会话一", 20, {
          systemPrompt: "会话一的提示词",
        }),
        seedConversation("c2", "会话二", 10, {
          systemPrompt: "会话二的提示词",
        }),
      ],
      messages: [],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App, { attachTo: document.body });
    let rows = wrapper.findAll(".conversation-row");
    await rows[1]!.get(".conversation-menu-button").trigger("click");
    let items = wrapper.findAll('[role="menuitem"]');
    await items[1]!.trigger("click");
    await nextTick();
    await nextTick();
    expect(wrapper.get(".prompt-preview").text()).toBe("会话二的提示词");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "知道了")!
      .trigger("click");
    await nextTick();
    rows = wrapper.findAll(".conversation-row");
    await rows[1]!.get(".conversation-menu-button").trigger("click");
    items = wrapper.findAll('[role="menuitem"]');
    await items[0]!.trigger("click");
    await nextTick();
    await nextTick();
    const dialog = wrapper.get('[role="dialog"]');
    const input = dialog.get("input");
    expect((input.element as HTMLInputElement).value).toBe("会话二");
    await input.setValue("改名后的会话");
    await dialog.get("form").trigger("submit");
    await nextTick();
    expect(
      mock.data.conversations.find((item) => item.id === "c2")!.title,
    ).toBe("改名后的会话");
    expect(wrapper.text()).toContain("改名后的会话");
    wrapper.unmount();
  });
  it("助手编辑可设置默认参数并作为新聊天的初始参数", async () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, {
      props: { store },
    });
    expect(wrapper.text()).toContain("默认模型参数");
    expect(wrapper.text()).toContain("保留全部上下文");
    await wrapper.get(".default-parameters-toggle").trigger("click");
    expect(wrapper.get(".default-parameters-body").text()).toContain(
      "已有聊天不受影响",
    );
    await wrapper.get('input[placeholder="不限制"]').setValue("0");
    await wrapper.get('[aria-label="流式输出"]').trigger("click");
    await wrapper.get("form").trigger("submit");
    expect(mock.data.assistants[0]!.parameters).toMatchObject({
      historyLimit: 0,
      stream: false,
    });
    const chat = store.newConversation();
    expect(chat.parameters).toMatchObject({ historyLimit: 0, stream: false });
    wrapper.unmount();
  });
  it("未创建聊天时输入区采用助手默认参数，聊天内修改不改助手", async () => {
    const mock = memoryBridge({
      assistants: [
        {
          ...assistant,
          parameters: { ...defaultParameters(), historyLimit: 0 },
        },
      ],
    });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App);
    expect(wrapper.get(".composer-caption").text()).toContain("不携带历史");
    await wrapper.get('[title="设置当前聊天参数"]').trigger("click");
    await nextTick();
    expect(
      wrapper.get<HTMLInputElement>('input[placeholder="不限制"]').element
        .value,
    ).toBe("0");
    await wrapper.get('input[placeholder="不限制"]').setValue("3");
    await wrapper.get("form").trigger("submit");
    await nextTick();
    expect(wrapper.get(".composer-caption").text()).toContain("最近 3 条");
    expect(mock.data.assistants[0]!.parameters?.historyLimit).toBe(0);
    wrapper.unmount();
  });
});

describe("Emoji 头像", () => {
  it("默认头像与内置清单约束", () => {
    expect(assistantAvatar()).toBe("✨");
    expect(assistantAvatar({ avatar: "" })).toBe("✨");
    expect(assistantAvatar({ avatar: "🚀" })).toBe("🚀");
    expect(ALL_EMOJI.some((item) => item.char === "✨")).toBe(true);
    for (const item of ALL_EMOJI) {
      expect([...item.char]).toHaveLength(1);
      expect(item.char).not.toMatch(/[\uFE0F\u200D\u{1F3FB}-\u{1F3FF}]/u);
    }
    expect(searchEmoji("火箭").map((item) => item.char)).toContain("🚀");
    expect(searchEmoji("不存在的表情")).toHaveLength(0);
  });
  it("助手名称与头像内联在单容器内，分隔线无交互语义", () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, { props: { store } });
    const field = wrapper.get(".avatar-name-field");
    expect(field.findAll(":scope > *").map((node) => node.classes())).toEqual([
      ["avatar-trigger"],
      ["avatar-divider"],
      [],
    ]);
    expect(field.get(":scope > input").attributes("id")).toBe("assistant-name");
    expect(field.get("#assistant-name").attributes("maxlength")).toBe("60");
    expect(wrapper.get(".avatar-divider").attributes("aria-hidden")).toBe(
      "true",
    );
    wrapper.unmount();
  });
  it("编辑助手选择头像后写入助手并记入最近使用", async () => {
    localStorage.clear();
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, {
      props: { store },
      attachTo: document.body,
    });
    expect(wrapper.get(".avatar-trigger .emoji").text()).toBe("✨");
    await wrapper.get(".avatar-trigger").trigger("click");
    expect(wrapper.find('[aria-label="选择头像"]').exists()).toBe(true);
    await wrapper.get('input[aria-label="搜索表情"]').setValue("火箭");
    await wrapper.get('.avatar-cell[aria-label="火箭"]').trigger("click");
    expect(wrapper.find('[aria-label="选择头像"]').exists()).toBe(false);
    expect(wrapper.get(".avatar-trigger .emoji").text()).toBe("🚀");
    expect(recentAvatars()[0]).toBe("🚀");
    await wrapper.get("form").trigger("submit");
    expect(mock.data.assistants[0]!.avatar).toBe("🚀");
    wrapper.unmount();
  });
  it("清除恢复默认，Esc 只关闭选择器并归还焦点", async () => {
    localStorage.clear();
    const mock = memoryBridge({
      assistants: [{ ...assistant, avatar: "🐱" }],
    });
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, {
      props: { store },
      attachTo: document.body,
    });
    expect(wrapper.get(".avatar-trigger .emoji").text()).toBe("🐱");
    await wrapper.get(".avatar-trigger").trigger("click");
    await wrapper
      .findAll("button")
      .find((item) => item.text() === "清除")!
      .trigger("click");
    expect(wrapper.get(".avatar-trigger .emoji").text()).toBe("✨");
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "管理助手",
    );
    await wrapper.get(".avatar-trigger").trigger("click");
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await nextTick();
    expect(wrapper.find('[aria-label="选择头像"]').exists()).toBe(false);
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "管理助手",
    );
    expect(document.activeElement).toBe(wrapper.get(".avatar-trigger").element);
    wrapper.unmount();
  });
  it("空态头像跟随当前助手，自定义下拉切换并可从侧栏入口打开管理面板", async () => {
    const second = {
      ...assistant,
      id: "assistant-2",
      name: "翻译助手",
      avatar: "🚀",
    };
    const mock = memoryBridge({ assistants: [assistant, second] });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App, { attachTo: document.body });
    expect(wrapper.get(".welcome-symbol .emoji").text()).toBe("✨");
    await wrapper.get(".assistant-trigger").trigger("click");
    expect(
      wrapper.findAll(".assistant-option-name").map((item) => item.text()),
    ).toEqual(["测试助手", "翻译助手"]);
    await wrapper.findAll(".assistant-option")[1]!.trigger("click");
    await nextTick();
    expect(wrapper.get(".assistant-trigger-avatar").text()).toBe("🚀");
    expect(wrapper.get(".welcome-symbol .emoji").text()).toBe("🚀");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "管理助手")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get('[role="dialog"]').attributes("aria-label")).toBe(
      "管理助手",
    );
    expect(wrapper.get(".manager-item.selected").text()).toContain("翻译助手");
    wrapper.unmount();
  });
});

describe("供应商连接测试失效", () => {
  const changes = [
    ["根地址", 'input[type="url"]', "https://changed.example/v1"],
    ["协议", "select", "responses"],
    ["Token 字段", ".advanced-field select", "max_tokens"],
    ["模型 ID", '[aria-label="模型 ID 1"]', "changed-model"],
    ["模型名称", '[aria-label="模型名称 1"]', "新模型名称"],
    ["密钥", 'input[type="password"]', "synthetic-new-key"],
    ["清除密钥", 'input[type="checkbox"]', true],
    ["添加模型", "", ""],
    ["移除模型", '[aria-label="移除模型 2"]', ""],
    ["切换供应商", ".provider-item", ""],
  ] as const;
  const setup = () => {
    const configured = {
      ...provider,
      hasApiKey: true,
      protocol: "chat-completions" as const,
      models: [...provider.models, { id: "second-model", name: "第二模型" }],
    };
    const mock = memoryBridge({
      providers: [
        configured,
        { ...configured, id: "provider-2", name: "第二供应商" },
      ],
    });
    const wrapper = mount(ProviderSettings, {
      props: { store: createChatStore(mock.bridge), preview: false },
    });
    const button = () =>
      wrapper
        .findAll("button")
        .find((item) => /测试连接|测试中/.test(item.text()))!;
    const change = async (
      label: string,
      selector: string,
      value: string | boolean,
    ) => {
      if (label === "添加模型") {
        await wrapper
          .findAll("button")
          .find((item) => item.text().includes("添加模型"))!
          .trigger("click");
      } else if (label === "移除模型") {
        await wrapper.get(selector).trigger("click");
      } else if (label === "切换供应商") {
        await wrapper.findAll(selector)[1]!.trigger("click");
      } else {
        await wrapper.get(selector).setValue(value);
      }
    };
    return { mock, wrapper, button, change };
  };

  it.each(changes)(
    "测试中修改%s会解除等待并忽略旧返回",
    async (label, selector, value) => {
      const { mock, wrapper, button, change } = setup();
      let finish!: (result: { ok: boolean; message: string }) => void;
      vi.mocked(mock.bridge.testConnection).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      await button().trigger("click");
      expect(button().attributes("disabled")).toBeDefined();
      await change(label, selector, value);
      expect(button().attributes("disabled")).toBeUndefined();
      finish({ ok: true, message: "过期连接成功" });
      await flushPromises();
      expect(wrapper.find(".test-result").exists()).toBe(false);
      expect(mock.bridge.saveProvider).not.toHaveBeenCalled();
      if (label === "清除密钥") {
        await button().trigger("click");
        await flushPromises();
        expect(mock.bridge.testConnection).toHaveBeenLastCalledWith(
          expect.objectContaining({ apiKey: "" }),
        );
      }
      wrapper.unmount();
    },
  );

  it.each(changes)(
    "已有测试结果在修改%s后立即消失",
    async (label, selector, value) => {
      const { wrapper, button, change } = setup();
      await button().trigger("click");
      await flushPromises();
      expect(wrapper.find(".test-result.ok").exists()).toBe(true);
      await change(label, selector, value);
      expect(wrapper.find(".test-result").exists()).toBe(false);
      wrapper.unmount();
    },
  );

  it("乱序返回不会结束较新的测试或覆盖其结果", async () => {
    const { mock, wrapper, button } = setup();
    const pending: ((result: { ok: boolean; message: string }) => void)[] = [];
    vi.mocked(mock.bridge.testConnection).mockImplementation(
      () =>
        new Promise((resolve) => {
          pending.push(resolve);
        }),
    );
    await button().trigger("click");
    await wrapper
      .get('input[type="url"]')
      .setValue("https://second.example/v1");
    await button().trigger("click");
    pending[0]!({ ok: false, message: "第一轮过期失败" });
    await flushPromises();
    expect(button().attributes("disabled")).toBeDefined();
    expect(wrapper.find(".test-result").exists()).toBe(false);
    await wrapper.get('[aria-label="模型 ID 1"]').setValue("third-model");
    await button().trigger("click");
    expect(mock.bridge.testConnection).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: "third-model",
        provider: expect.objectContaining({
          baseUrl: "https://second.example/v1",
        }),
      }),
    );
    pending[2]!({ ok: true, message: "第三轮成功" });
    await flushPromises();
    expect(wrapper.get(".test-result.ok").text()).toContain("第三轮成功");
    pending[1]!({ ok: false, message: "第二轮过期失败" });
    await flushPromises();
    expect(wrapper.get(".test-result.ok").text()).toContain("第三轮成功");
    expect(button().attributes("disabled")).toBeUndefined();
    wrapper.unmount();
  });
});

describe("自定义助手下拉与管理面板", () => {
  it("下拉支持键盘切换、模型副行与关闭行为，当前项不重复触发", async () => {
    const second = {
      ...assistant,
      id: "assistant-2",
      name: "翻译助手",
      avatar: "🚀",
      providerId: "",
      modelId: "",
    };
    const mock = memoryBridge({ assistants: [assistant, second] });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const wrapper = mount(App, { attachTo: document.body });
    const trigger = wrapper.get(".assistant-trigger");
    expect(trigger.attributes("role")).toBe("combobox");
    expect(trigger.attributes("aria-controls")).toBe("assistant-listbox");
    expect(trigger.attributes("aria-expanded")).toBe("false");
    await trigger.trigger("click");
    expect(trigger.attributes("aria-expanded")).toBe("true");
    expect(wrapper.get('[role="listbox"]').attributes("id")).toBe(
      "assistant-listbox",
    );
    const options = wrapper.findAll('[role="option"]');
    expect(options[0]!.attributes("aria-selected")).toBe("true");
    expect(options[0]!.find(".assistant-option-summary").text()).toBe(
      "测试模型",
    );
    expect(options[1]!.find(".assistant-option-summary").exists()).toBe(false);
    expect(trigger.attributes("aria-activedescendant")).toBe(
      "assistant-option-0",
    );
    await trigger.trigger("keydown", { key: "ArrowDown" });
    expect(trigger.attributes("aria-activedescendant")).toBe(
      "assistant-option-1",
    );
    await trigger.trigger("keydown", { key: "Enter" });
    await nextTick();
    expect(wrapper.get(".assistant-badge").text()).toBe("翻译助手");
    expect(trigger.attributes("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger.element);
    await trigger.trigger("click");
    await wrapper.findAll(".assistant-option")[1]!.trigger("click");
    await nextTick();
    expect(wrapper.get(".assistant-badge").text()).toBe("翻译助手");
    await trigger.trigger("click");
    await trigger.trigger("keydown", { key: "Escape" });
    await nextTick();
    expect(trigger.attributes("aria-expanded")).toBe("false");
    await trigger.trigger("click");
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    await nextTick();
    expect(trigger.attributes("aria-expanded")).toBe("false");
    wrapper.unmount();
  });
  it("管理面板切换与关闭前确认未保存修改，取消保留、确认丢弃", async () => {
    const second = { ...assistant, id: "assistant-2", name: "翻译助手" };
    const mock = memoryBridge({ assistants: [assistant, second] });
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, {
      props: { store },
      attachTo: document.body,
    });
    expect(wrapper.get(".manager-list").attributes("role")).toBe("group");
    const managerItems = wrapper.findAll(".manager-item");
    expect(managerItems[0]!.attributes("role")).toBeUndefined();
    expect(managerItems[0]!.attributes("aria-current")).toBe("true");
    expect(managerItems[1]!.attributes("aria-current")).toBeUndefined();
    await wrapper.get("#assistant-name").setValue("改过的名字");
    await wrapper.findAll(".manager-item")[1]!.trigger("click");
    let dialog = wrapper.findAll('[role="dialog"]').at(-1)!;
    expect(dialog.attributes("aria-label")).toBe("放弃未保存的修改？");
    await dialog.get("[data-confirm-cancel]").trigger("click");
    expect(wrapper.get<HTMLInputElement>("#assistant-name").element.value).toBe(
      "改过的名字",
    );
    await wrapper.findAll(".manager-item")[1]!.trigger("click");
    dialog = wrapper.findAll('[role="dialog"]').at(-1)!;
    await dialog.get(".button.danger-solid").trigger("click");
    await nextTick();
    expect(wrapper.get<HTMLInputElement>("#assistant-name").element.value).toBe(
      "翻译助手",
    );
    expect(wrapper.emitted("close")).toBeUndefined();
    await wrapper.get("#assistant-name").setValue("又改了");
    await wrapper.get('[role="dialog"] [aria-label="关闭"]').trigger("click");
    dialog = wrapper.findAll('[role="dialog"]').at(-1)!;
    expect(dialog.attributes("aria-label")).toBe("放弃未保存的修改？");
    await dialog.get(".button.danger-solid").trigger("click");
    await nextTick();
    expect(wrapper.emitted("close")).toHaveLength(1);
    wrapper.unmount();
  });
  it("新建助手可取消回到原助手，保存后成为当前并加入列表", async () => {
    const mock = memoryBridge({
      assistants: [
        assistant,
        { ...assistant, id: "assistant-2", name: "翻译助手" },
      ],
    });
    const store = createChatStore(mock.bridge);
    store.selectAssistant("assistant-2");
    const wrapper = mount(AssistantManager, {
      props: { store },
      attachTo: document.body,
    });
    expect(wrapper.get(".manager-item.selected").text()).toContain("翻译助手");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "新建助手")!
      .trigger("click");
    expect(wrapper.get<HTMLInputElement>("#assistant-name").element.value).toBe(
      "",
    );
    expect(wrapper.find(".manager-item.selected").exists()).toBe(false);
    await wrapper.get("#assistant-name").setValue("临时助手");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "取消")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get<HTMLInputElement>("#assistant-name").element.value).toBe(
      "翻译助手",
    );
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "新建助手")!
      .trigger("click");
    await wrapper.get("#assistant-name").setValue("代码助手");
    await wrapper.get("form").trigger("submit");
    await nextTick();
    expect(store.state.assistants.map((item) => item.name)).toEqual([
      "测试助手",
      "翻译助手",
      "代码助手",
    ]);
    expect(store.state.assistantId).toBe(store.state.assistants[2]!.id);
    expect(wrapper.get(".manager-item.selected").text()).toContain("代码助手");
    wrapper.unmount();
  });
  it("重新打开插件恢复上次切换的助手", async () => {
    const second = {
      ...assistant,
      id: "assistant-2",
      name: "翻译助手",
      avatar: "🚀",
    };
    const mock = memoryBridge({ assistants: [assistant, second] });
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    const first = mount(App);
    await first.get(".assistant-trigger").trigger("click");
    await first.findAll(".assistant-option")[1]!.trigger("click");
    await nextTick();
    first.unmount();
    const reopened = mount(App);
    expect(reopened.get(".assistant-trigger-name").text()).toBe("翻译助手");
    expect(reopened.get(".assistant-trigger-avatar").text()).toBe("🚀");
    reopened.unmount();
  });
  it("头像选择器声明为模态对话框，分类用切换按钮，Tab 焦点留在内部", async () => {
    const mock = memoryBridge();
    const store = createChatStore(mock.bridge);
    const wrapper = mount(AssistantManager, {
      props: { store },
      attachTo: document.body,
    });
    await wrapper.get(".avatar-trigger").trigger("click");
    await nextTick();
    const picker = wrapper.get('[aria-label="选择头像"]');
    expect(picker.attributes("role")).toBe("dialog");
    expect(picker.attributes("aria-modal")).toBe("true");
    expect(picker.get(".avatar-tabs").attributes("role")).toBe("group");
    const tabs = picker.findAll(".avatar-tab");
    expect(tabs[0]!.attributes("role")).toBeUndefined();
    expect(tabs[0]!.attributes("aria-pressed")).toBe("true");
    expect(tabs[1]!.attributes("aria-pressed")).toBe("false");
    const focusables = [
      ...picker.element.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled])",
      ),
    ];
    const first = focusables[0]!;
    const last = focusables.at(-1)!;
    last.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    expect(document.activeElement).toBe(first);
    first.focus();
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }),
    );
    expect(document.activeElement).toBe(last);
    wrapper.unmount();
  });
});

describe("聊天交互与列表管理", () => {
  const chat = (id: string, title: string, updatedAt: number) => ({
    id,
    assistantId: assistant.id,
    title,
    systemPrompt: "提示词",
    providerId: provider.id,
    modelId: "test-model",
    parameters: defaultParameters(),
    createdAt: 1,
    updatedAt,
  });
  const message = (id: string, conversationId: string, content: string) => ({
    id,
    conversationId,
    turnId: `turn-${id}`,
    role: "user" as const,
    content,
    status: "completed" as const,
    createdAt: 1,
  });
  function mountApp(
    seed: Parameters<typeof memoryBridge>[0] = {},
    attach = false,
  ) {
    const mock = memoryBridge(seed);
    vi.spyOn(bridge, "load").mockImplementation(mock.bridge.load);
    vi.spyOn(bridge, "loadMessages").mockImplementation(
      mock.bridge.loadMessages,
    );
    vi.spyOn(bridge, "searchMessages").mockImplementation(
      mock.bridge.searchMessages,
    );
    vi.spyOn(bridge, "save").mockImplementation(mock.bridge.save);
    vi.spyOn(bridge, "remove").mockImplementation(mock.bridge.remove);
    vi.spyOn(bridge, "removeConversationMessages").mockImplementation(
      mock.bridge.removeConversationMessages,
    );
    vi.spyOn(bridge, "start").mockImplementation(mock.bridge.start);
    vi.spyOn(bridge, "onEnter").mockImplementation(mock.bridge.onEnter);
    vi.spyOn(bridge, "copyText").mockImplementation(mock.bridge.copyText);
    const wrapper = mount(App, attach ? { attachTo: document.body } : {});
    return { wrapper, mock };
  }
  const enterSelect = async (wrapper: ReturnType<typeof mount>) => {
    await wrapper
      .get('.list-heading button[aria-label="批量操作"]')
      .trigger("click");
    await nextTick();
  };

  it("新建按钮和快捷唤起复用空聊天，分别保留助手与聊天草稿", async () => {
    const { wrapper, mock } = mountApp({}, true);
    const input = wrapper.get<HTMLTextAreaElement>('[aria-label="输入消息"]');
    await input.setValue("助手草稿");
    mock.enter("focus");
    expect(mock.data.conversations).toHaveLength(0);
    mock.enter("new-chat");
    await nextTick();
    expect(input.element.value).toBe("");
    expect(document.activeElement).toBe(input.element);
    await wrapper.get(".new-chat").trigger("click");
    mock.enter("new-chat");
    expect(mock.data.conversations).toHaveLength(1);
    await input.setValue("原聊天草稿");
    mock.enter("new-chat");
    await nextTick();
    expect(mock.data.conversations).toHaveLength(2);
    expect(input.element.value).toBe("");
    expect(wrapper.findAll(".draft-label")).toHaveLength(1);
    await wrapper.get(".draft-label").trigger("click");
    expect(input.element.value).toBe("原聊天草稿");
    await wrapper.get(".assistant-draft").trigger("click");
    expect(input.element.value).toBe("助手草稿");
    expect(mock.bridge.start).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("首次发送建好聊天后写消息失败，原文保留在当前输入框", async () => {
    const { wrapper, mock } = mountApp();
    const save = vi.mocked(mock.bridge.save);
    const persist = save.getMockImplementation()!;
    save.mockImplementationOnce(persist).mockImplementationOnce(() => {
      throw new Error("消息写入失败");
    });
    const input = wrapper.get<HTMLTextAreaElement>("textarea");
    await input.setValue("不能丢失的提问");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    expect(input.element.value).toBe("不能丢失的提问");
    expect(wrapper.find(".assistant-draft").exists()).toBe(false);
    expect(wrapper.find(".conversation-row.active .draft-label").exists()).toBe(
      true,
    );
    expect(mock.bridge.start).not.toHaveBeenCalled();
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    expect(mock.data.conversations).toHaveLength(1);
    expect(mock.latest().input.messages.at(-1)?.content).toBe("不能丢失的提问");
    wrapper.unmount();
  });

  it("快捷新建保留弹窗输入，关闭后执行；写入失败不切走原草稿", async () => {
    const { wrapper, mock } = mountApp();
    await wrapper.get(".new-chat").trigger("click");
    const input = wrapper.get<HTMLTextAreaElement>('[aria-label="输入消息"]');
    await input.setValue("继续编辑");
    await wrapper.get(".header-menu-button").trigger("click");
    await wrapper.findAll('[role="menuitem"]')[1]!.trigger("click");
    const name = wrapper.get<HTMLInputElement>('[role="dialog"] input');
    await name.setValue("改名中");
    mock.enter("new-chat");
    mock.enter("new-chat");
    await nextTick();
    expect(name.element.value).toBe("改名中");
    expect(mock.data.conversations).toHaveLength(1);
    await wrapper.get('[aria-label="关闭"]').trigger("click");
    await nextTick();
    expect(mock.data.conversations).toHaveLength(2);
    await wrapper.get(".draft-label").trigger("click");
    vi.mocked(mock.bridge.save).mockImplementationOnce(() => {
      throw new Error("存储失败");
    });
    mock.enter("new-chat");
    await nextTick();
    expect(wrapper.text()).toContain("存储失败");
    expect(input.element.value).toBe("继续编辑");
    expect(mock.data.conversations).toHaveLength(2);
    wrapper.unmount();
  });

  it("侧栏和顶部菜单共用置顶，后台生成完成后打开即清除圆点", async () => {
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "最近", 20), chat("c2", "较早", 10)],
    });
    await wrapper.findAll(".conversation-menu-button")[1]!.trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.text() === "置顶")!
      .trigger("click");
    expect(wrapper.get(".conversation-title").text()).toBe("较早");
    await wrapper.get(".conversation-item").trigger("click");
    await wrapper.get(".header-menu-button").trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.text() === "取消置顶")!
      .trigger("click");
    expect(wrapper.get(".conversation-title").text()).toBe("最近");
    await wrapper.get("textarea").setValue("一个问题");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    mock.enter("new-chat");
    await nextTick();
    expect(wrapper.find(".activity-dot").exists()).toBe(true);
    mock.latest().emit({ type: "done", text: "完成", status: "completed" });
    await nextTick();
    await wrapper.get(".unread-dot").trigger("click");
    expect(wrapper.find(".unread-dot").exists()).toBe(false);
    expect(wrapper.get(".markdown").text()).toBe("完成");
    wrapper.unmount();
  });

  it("↑ 仅在空输入且非组合输入时召回，重新编辑确认后只回填不改历史", async () => {
    const { wrapper, mock } = mountApp(
      {
        conversations: [chat("c", "对话", 10)],
        messages: [
          message("a", "c", "第一条\n多行"),
          message("b", "c", "第二条"),
        ],
      },
      true,
    );
    await wrapper.get(".conversation-item").trigger("click");
    const input = wrapper.get<HTMLTextAreaElement>("textarea");
    await input.trigger("keydown", { key: "ArrowUp", isComposing: true });
    await input.trigger("keydown", { key: "ArrowUp", shiftKey: true });
    expect(input.element.value).toBe("");
    await input.trigger("keydown", { key: "ArrowUp" });
    expect(input.element.value).toBe("第二条");
    await input.setValue("保留草稿");
    await input.trigger("keydown", { key: "ArrowUp" });
    const edit = wrapper
      .findAll(".message.user button")
      .find((button) => button.attributes("aria-label") === "重新编辑")!;
    await edit.trigger("click");
    await wrapper.get("[data-confirm-cancel]").trigger("click");
    expect(input.element.value).toBe("保留草稿");
    await edit.trigger("click");
    await wrapper.get(".button.danger-solid").trigger("click");
    await nextTick();
    expect(input.element.value).toBe("第一条\n多行");
    expect(wrapper.get(".composer").classes()).toContain("editing");
    expect(input.element.selectionStart).toBe(input.element.value.length);
    expect(document.activeElement).toBe(input.element);
    expect(mock.bridge.start).not.toHaveBeenCalled();
    expect(mock.data.messages).toHaveLength(2);
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    expect(mock.data.messages.map((m) => m.content)).toEqual([
      "第一条\n多行",
      "第二条",
      "第一条\n多行",
    ]);
    wrapper.unmount();
  });

  it("上翻时增量不抢滚动位置，回到最新后恢复跟随", async () => {
    const { wrapper, mock } = mountApp();
    await wrapper.get("textarea").setValue("问题");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    await nextTick();
    const area = wrapper.get<HTMLElement>(".chat-scroll");
    Object.defineProperties(area.element, {
      scrollHeight: { value: 900, configurable: true },
      clientHeight: { value: 200 },
    });
    area.element.scrollTop = 80;
    await area.trigger("scroll");
    mock.latest().emit({ type: "delta", text: "部分" });
    await flushPromises();
    expect(area.element.scrollTop).toBe(80);
    await wrapper.get('[aria-label="回到最新消息"]').trigger("click");
    expect(area.element.scrollTop).toBe(900);
    Object.defineProperty(area.element, "scrollHeight", { value: 1000 });
    mock.latest().emit({ type: "done", text: "完整回复", status: "completed" });
    await flushPromises();
    expect(area.element.scrollTop).toBe(1000);
    expect(wrapper.find(".back-to-latest").exists()).toBe(false);
    wrapper.unmount();
  });

  it("纯文本复制保留段落、嵌套列表、表格、链接文字和代码缩进", () => {
    const source =
      "# 标题\n\n**粗体** [说明](https://example.com) ![图示](https://example.com/a)\n\n3. `x`\n   - y\n\n```js\n  const x = 1;\n```\n\n|A|B|\n|---|---|\n|1|2|";
    expect(markdownToPlainText(source)).toBe(
      "标题\n\n粗体 说明 图示\n\n3. x\n  • y\n\n  const x = 1;\n\nA\tB\n1\t2",
    );
  });

  it("用户消息只显示复制与编辑图标，复制原文并可独立显示成功状态", async () => {
    const { wrapper, mock } = mountApp({
      conversations: [chat("c", "对话", 10)],
      messages: [
        message("a", "c", "原始**提问**"),
        { ...message("b", "c", "回复"), role: "assistant" as const },
      ],
    });
    await wrapper.get(".conversation-item").trigger("click");
    const actions = wrapper.get(".message.user .message-actions");
    expect(actions.text()).toBe("");
    expect(
      actions.findAll("button").map((button) => button.attributes("title")),
    ).toEqual(["复制消息", "重新编辑"]);
    const copy = wrapper.get('[aria-label="复制消息"]');
    vi.mocked(mock.bridge.copyText).mockRejectedValueOnce(
      new Error("剪贴板不可用"),
    );
    await copy.trigger("click");
    await flushPromises();
    expect(copy.find(".copy-success").exists()).toBe(false);
    expect(actions.classes()).not.toContain("active");
    await copy.trigger("click");
    await flushPromises();
    expect(mock.bridge.copyText).toHaveBeenLastCalledWith("原始**提问**");
    expect(copy.find(".copy-success").exists()).toBe(true);
    expect(actions.classes()).toContain("active");
    wrapper.unmount();
  });

  it("保留 Markdown 复制，纯文本失败不显示已复制", async () => {
    const { wrapper, mock } = mountApp();
    await wrapper.get("textarea").setValue("问题");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    mock.latest().emit({ type: "done", text: "**回答**", status: "completed" });
    await nextTick();
    const plain = wrapper.get('[aria-label="复制纯文本"]');
    vi.mocked(mock.bridge.copyText).mockRejectedValueOnce(
      new Error("剪贴板不可用"),
    );
    await plain.trigger("click");
    await flushPromises();
    expect(plain.find(".copy-success").exists()).toBe(false);
    expect(wrapper.text()).toContain("剪贴板不可用");
    await plain.trigger("click");
    await flushPromises();
    expect(mock.bridge.copyText).toHaveBeenLastCalledWith("回答");
    expect(plain.find(".copy-success").exists()).toBe(true);
    expect(wrapper.find('[aria-label="复制回复"] .copy-success').exists()).toBe(
      false,
    );
    await wrapper.get('[aria-label="复制回复"]').trigger("click");
    expect(mock.bridge.copyText).toHaveBeenLastCalledWith("**回答**");
    wrapper.unmount();
  });

  it("管理入口进入选择态，复选框计数、全选与取消全选", async () => {
    const { wrapper } = mountApp({
      conversations: [
        chat("c1", "旅行计划", 30),
        chat("c2", "代码评审", 20),
        chat("c3", "周报", 10),
      ],
      messages: [],
    });
    expect(wrapper.get(".list-heading").text()).toContain("最近聊天");
    expect(wrapper.find(".conversation-menu-button").exists()).toBe(true);
    await enterSelect(wrapper);
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 0 项");
    // 选择态隐藏单条菜单，避免与多选冲突
    expect(wrapper.find(".conversation-menu-button").exists()).toBe(false);
    expect(wrapper.find(".sidebar-bottom").exists()).toBe(false);
    expect(wrapper.find(".batch-bar").exists()).toBe(true);
    expect(
      wrapper.get<HTMLButtonElement>(".batch-delete").element.disabled,
    ).toBe(true);
    expect(wrapper.get(".batch-delete").text()).toContain("删除 0 个");

    const rows = wrapper.findAll(".conversation-row");
    await rows[0]!.get(".conversation-item").trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 1 项");
    expect(rows[0]!.classes()).toContain("is-checked");
    expect(wrapper.get(".batch-delete").text()).toContain("删除 1 个");
    // 选择态点击行不再切换会话
    expect(wrapper.find(".conversation-row.active").exists()).toBe(false);

    await wrapper
      .findAll(".list-heading button")
      .find((button) => button.text() === "全选")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 3 项");
    await wrapper
      .findAll(".list-heading button")
      .find((button) => button.text() === "取消全选")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 0 项");

    await wrapper.get(".batch-cancel").trigger("click");
    await nextTick();
    expect(wrapper.find(".batch-bar").exists()).toBe(false);
    expect(wrapper.get(".list-heading").text()).toContain("最近聊天");
    wrapper.unmount();
  });

  it("Esc 退出选择态并清空已选", async () => {
    const { wrapper } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [],
    });
    await enterSelect(wrapper);
    await wrapper.findAll(".conversation-item")[0]!.trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 1 项");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(wrapper.find(".batch-bar").exists()).toBe(false);
    await enterSelect(wrapper);
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 0 项");
    wrapper.unmount();
  });

  it("生成中的会话禁选，其余可选", async () => {
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [],
    });
    await wrapper.findAll(".conversation-item")[0]!.trigger("click");
    await nextTick();
    await wrapper.get('[aria-label="输入消息"]').setValue("问题");
    await wrapper.get('[aria-label="发送消息"]').trigger("click");
    await nextTick();
    expect(mock.bridge.start).toHaveBeenCalled();
    await enterSelect(wrapper);
    const rows = wrapper.findAll(".conversation-row");
    const generating = rows.find((row) => row.text() === "旅行计划")!;
    expect(generating.classes()).toContain("is-disabled");
    expect(generating.get(".select-checkbox").classes()).toContain("disabled");
    await generating.get(".conversation-item").trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 0 项");
    // 全选跳过生成中的会话
    await wrapper
      .findAll(".list-heading button")
      .find((button) => button.text() === "全选")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 1 项");
    expect(wrapper.get(".batch-delete").text()).toContain("删除 1 个");
    wrapper.unmount();
  });

  it("确认弹窗列出待删除标题，确认后立即隐藏并提供撤销", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp(
      {
        conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
        messages: [message("m1", "c1", "想去杭州看西湖")],
      },
      true,
    );
    await enterSelect(wrapper);
    const rows = wrapper.findAll(".conversation-row");
    await rows[0]!.get(".conversation-item").trigger("click");
    await rows[1]!.get(".conversation-item").trigger("click");
    await nextTick();
    await wrapper.get(".batch-delete").trigger("click");
    await nextTick();
    const dialog = wrapper.get('[role="dialog"]');
    expect(dialog.attributes("aria-label")).toBe("删除聊天");
    expect(dialog.text()).toContain("删除选中的 2 个聊天及所有消息？");
    expect(
      wrapper.findAll(".confirm-items li").map((item) => item.text()),
    ).toEqual(["旅行计划", "代码评审"]);
    await wrapper.get(".button.danger-solid").trigger("click");
    await nextTick();

    // 立即软删：列表清空、退出选择态、库记录原样保留
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    expect(wrapper.find(".batch-bar").exists()).toBe(false);
    expect(mock.data.conversations).toHaveLength(2);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    expect(wrapper.get(".undo-toast").text()).toContain("已删除 2 个聊天");
    expect(wrapper.find(".undo-ring-progress").exists()).toBe(true);
    expect(wrapper.find(".undo-ring-track").exists()).toBe(true);

    // Toast 5 秒后消失，撤销入口随之关闭
    vi.advanceTimersByTime(4999);
    await nextTick();
    expect(wrapper.find(".undo-toast").exists()).toBe(true);
    vi.advanceTimersByTime(1);
    await nextTick();
    expect(wrapper.find(".undo-toast").exists()).toBe(false);
    // purge 8 秒才落库
    vi.advanceTimersByTime(2999);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(mock.data.conversations).toHaveLength(0);
    expect(mock.data.messages).toHaveLength(0);
    wrapper.unmount();
    vi.useRealTimers();
  });

  it("Toast 存活期内撤销恢复会话且不触发删除", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [message("m1", "c1", "想去杭州看西湖")],
    });
    await enterSelect(wrapper);
    await wrapper.findAll(".conversation-item")[0]!.trigger("click");
    await nextTick();
    await wrapper.get(".batch-delete").trigger("click");
    await nextTick();
    await wrapper.get(".button.danger-solid").trigger("click");
    await nextTick();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    await wrapper.get(".undo-action").trigger("click");
    await nextTick();
    expect(wrapper.find(".undo-toast").exists()).toBe(false);
    expect(
      wrapper.findAll(".conversation-title").map((item) => item.text()),
    ).toEqual(["旅行计划", "代码评审"]);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    expect(mock.data.conversations).toHaveLength(2);
    vi.advanceTimersByTime(10000);
    expect(mock.data.conversations).toHaveLength(2);
    // 撤销只恢复列表，不自动切回被删会话
    expect(wrapper.get(".chat-heading h1").text()).toBe("新聊天");
    wrapper.unmount();
    vi.useRealTimers();
  });

  it("撤销时数据库暂不可读，重新读取能找回聊天和草稿", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "其他聊天", 20)],
    });
    try {
      await wrapper.get(".conversation-item").trigger("click");
      await wrapper.get('[aria-label="输入消息"]').setValue("草稿");
      await enterSelect(wrapper);
      await wrapper.get(".conversation-item").trigger("click");
      await wrapper.get(".batch-delete").trigger("click");
      await wrapper.get(".button.danger-solid").trigger("click");
      vi.mocked(mock.bridge.load).mockImplementationOnce(() => {
        throw new Error("暂时不可读");
      });
      await wrapper.get(".undo-action").trigger("click");
      vi.advanceTimersByTime(9000);
      expect(mock.data.conversations).toHaveLength(2);
      await wrapper.get(".conversation-item").trigger("click");
      await wrapper.get(".error-banner button").trigger("click");
      await wrapper.get(".conversation-item").trigger("click");
      expect(
        wrapper.get<HTMLTextAreaElement>('[aria-label="输入消息"]').element
          .value,
      ).toBe("草稿");
    } finally {
      wrapper.unmount();
      vi.useRealTimers();
    }
  });
  it("软删保留草稿，purge 后才清理", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30)],
      messages: [],
    });
    await wrapper.findAll(".conversation-item")[0]!.trigger("click");
    await nextTick();
    await wrapper.get('[aria-label="输入消息"]').setValue("未发送的草稿");
    vi.advanceTimersByTime(250);
    await nextTick();
    await enterSelect(wrapper);
    await wrapper.findAll(".conversation-item")[0]!.trigger("click");
    await nextTick();
    await wrapper.get(".batch-delete").trigger("click");
    await nextTick();
    await wrapper.get(".button.danger-solid").trigger("click");
    await nextTick();
    // 软删不清理草稿
    expect(localStorage.getItem("qingwen:drafts")).toContain("未发送的草稿");
    vi.advanceTimersByTime(8000);
    await nextTick();
    expect(mock.data.conversations).toHaveLength(0);
    // 草稿写盘有 250ms 防抖
    vi.advanceTimersByTime(250);
    await nextTick();
    expect(localStorage.getItem("qingwen:drafts")).toBeNull();
    wrapper.unmount();
    vi.useRealTimers();
  });

  it("单条菜单删除仍是立即硬删，不走待删除", async () => {
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30)],
      messages: [message("m1", "c1", "想去杭州看西湖")],
    });
    await wrapper.get(".conversation-menu-button").trigger("click");
    await wrapper
      .findAll('[role="menuitem"]')
      .find((item) => item.text().includes("删除会话"))!
      .trigger("click");
    await nextTick();
    await nextTick();
    await wrapper.get(".button.danger-solid").trigger("click");
    await nextTick();
    expect(mock.data.conversations).toHaveLength(0);
    expect(wrapper.find(".undo-toast").exists()).toBe(false);
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    wrapper.unmount();
  });

  it("选择态下搜索只覆盖可见会话", async () => {
    vi.useFakeTimers();
    const { wrapper } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [message("m1", "c1", "想去杭州看西湖")],
    });
    await enterSelect(wrapper);
    await wrapper.get('input[aria-label="搜索聊天"]').setValue("西湖");
    vi.advanceTimersByTime(150);
    await nextTick();
    expect(wrapper.findAll(".conversation-row")).toHaveLength(1);
    await wrapper
      .findAll(".list-heading button")
      .find((button) => button.text() === "全选")!
      .trigger("click");
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 1 项");
    await wrapper.get('[aria-label="清除搜索"]').trigger("click");
    vi.advanceTimersByTime(150);
    await nextTick();
    expect(wrapper.get(".list-heading-count").text()).toBe("已选 1 项");
    wrapper.unmount();
    vi.useRealTimers();
  });
  it("连续两批删除合并到同一个撤销 Toast", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [],
    });
    const deleteOne = async (index: number) => {
      await enterSelect(wrapper);
      await wrapper.findAll(".conversation-item")[index]!.trigger("click");
      await nextTick();
      await wrapper.get(".batch-delete").trigger("click");
      await nextTick();
      await wrapper.get(".button.danger-solid").trigger("click");
      await nextTick();
    };
    await deleteOne(0);
    expect(wrapper.get(".undo-toast").text()).toContain("已删除 1 个聊天");
    await deleteOne(0);
    expect(wrapper.get(".undo-toast").text()).toContain("已删除 2 个聊天");
    expect(wrapper.findAll(".conversation-row")).toHaveLength(0);
    await wrapper.get(".undo-action").trigger("click");
    await nextTick();
    expect(
      wrapper.findAll(".conversation-title").map((item) => item.text()),
    ).toEqual(["旅行计划", "代码评审"]);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    wrapper.unmount();
    vi.useRealTimers();
  });
  it("连续两批删除合并后，第一批在原 purge 时间点仍可撤销", async () => {
    vi.useFakeTimers();
    const { wrapper, mock } = mountApp({
      conversations: [chat("c1", "旅行计划", 30), chat("c2", "代码评审", 20)],
      messages: [],
    });
    const deleteOne = async (index: number) => {
      await enterSelect(wrapper);
      await wrapper.findAll(".conversation-item")[index]!.trigger("click");
      await nextTick();
      await wrapper.get(".batch-delete").trigger("click");
      await nextTick();
      await wrapper.get(".button.danger-solid").trigger("click");
      await nextTick();
    };
    await deleteOne(0);
    // 第 4 秒第二批删除：合并 Toast 活到第 9 秒，超过第一批原本的第 8 秒硬删时间
    vi.advanceTimersByTime(4000);
    await deleteOne(0);
    expect(wrapper.get(".undo-toast").text()).toContain("已删除 2 个聊天");
    vi.advanceTimersByTime(4000);
    expect(mock.data.conversations).toHaveLength(2);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    expect(wrapper.find(".undo-toast").exists()).toBe(true);
    await wrapper.get(".undo-action").trigger("click");
    await nextTick();
    expect(
      wrapper.findAll(".conversation-title").map((item) => item.text()),
    ).toEqual(["旅行计划", "代码评审"]);
    expect(mock.bridge.remove).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10000);
    expect(mock.data.conversations).toHaveLength(2);
    wrapper.unmount();
    vi.useRealTimers();
  });
});
