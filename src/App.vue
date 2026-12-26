<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch,
} from "vue";
import {
  ArrowUp,
  Plus,
  MessageSquare,
  SlidersHorizontal,
  Settings2,
  Sparkles,
  ChevronDown,
  Pencil,
  Trash2,
  PanelLeftClose,
  Menu,
  FileText,
  Lightbulb,
  Code2,
  ArrowUpRight,
  X,
  Square,
  Server,
  Check,
  Ellipsis,
  EllipsisVertical,
  Search,
} from "lucide-vue-next";
import { bridge } from "./bridge";
import { createChatStore } from "./store";
import { assistantParameters, modelValue, parseModelValue } from "./domain";
import type { Assistant, ConversationOverrides, Parameters } from "./types";
import ModalShell from "./components/ModalShell.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import ProviderSettings from "./components/ProviderSettings.vue";
import AssistantEditor from "./components/AssistantEditor.vue";
import ParameterPanel from "./components/ParameterPanel.vue";
import MessageBubble from "./components/MessageBubble.vue";

const store = createChatStore(bridge);
const { state } = store;
const selectedAssistant = computed(() => store.assistant());
const chat = computed(() => store.conversation());
const searchQuery = ref("");
const chatMatches = computed(() =>
  searchQuery.value.trim()
    ? store.searchConversations(state.assistantId, searchQuery.value)
    : null,
);
const chats = computed(() => {
  const list = state.conversations
    .filter((item) => item.assistantId === state.assistantId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
  const matches = chatMatches.value;
  return matches ? list.filter((item) => matches.ids.has(item.id)) : list;
});
function snippetFor(conversationId: string) {
  return chatMatches.value?.snippets.get(conversationId) || "";
}
const messages = computed(() =>
  state.messages.filter((item) => item.conversationId === state.conversationId),
);
const MESSAGE_PAGE_SIZE = 30;
const visibleCount = ref(MESSAGE_PAGE_SIZE);
const visibleMessages = computed(() => {
  const list = messages.value;
  return list.length > visibleCount.value
    ? list.slice(-visibleCount.value)
    : list;
});
const hiddenMessageCount = computed(
  () => messages.value.length - visibleMessages.value.length,
);
// Model / parameter choices made before a conversation exists stay in memory and are
// written to storage only when a conversation is actually created (send or 新建聊天).
const pending = reactive<Record<string, ConversationOverrides>>({});
const pendingEntry = computed(() => pending[state.assistantId]);
const providerId = computed(
  () =>
    chat.value?.providerId ??
    pendingEntry.value?.providerId ??
    selectedAssistant.value?.providerId ??
    "",
);
const modelId = computed(
  () =>
    chat.value?.modelId ??
    pendingEntry.value?.modelId ??
    selectedAssistant.value?.modelId ??
    "",
);
const provider = computed(() =>
  state.providers.find((item) => item.id === providerId.value),
);
const effectiveParameters = computed<Parameters>(
  () =>
    chat.value?.parameters ??
    pendingEntry.value?.parameters ??
    assistantParameters(selectedAssistant.value),
);
const running = computed(() => state.active[state.conversationId]);
const modal = ref<
  "providers" | "assistant" | "parameters" | "prompt" | "rename" | ""
>("");
const editingAssistant = ref<Assistant>();
const rename = ref("");
type MenuState = { kind: "conversation"; id: string } | { kind: "header" };
const menu = ref<MenuState | null>(null);
const menuAnchor = ref({ top: 0, left: 0 });
const menuEl = ref<HTMLElement>();
let menuTrigger: HTMLElement | null = null;
const conversationMenuId = computed(() =>
  menu.value?.kind === "conversation" ? menu.value.id : "",
);
const headerMenuOpen = computed(() => menu.value?.kind === "header");
const confirmState = ref<{
  title: string;
  message: string;
  confirmLabel: string;
  run: () => void;
} | null>(null);
const sidebarOpen = ref(false);
const input = ref<HTMLTextAreaElement>();
const scrollArea = ref<HTMLElement>();
const followScroll = ref(true);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout>;
const DRAFTS_KEY = "ai-assistant:drafts";
function loadDrafts() {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed))
      if (typeof value === "string" && value) result[key] = value;
    return result;
  } catch {
    return {};
  }
}
const drafts = reactive<Record<string, string>>(loadDrafts());
function saveDrafts() {
  clearTimeout(draftSaveTimer);
  try {
    const entries = Object.entries(drafts).filter(([, value]) => value);
    if (entries.length)
      localStorage.setItem(
        DRAFTS_KEY,
        JSON.stringify(Object.fromEntries(entries)),
      );
    else localStorage.removeItem(DRAFTS_KEY);
  } catch {
    /* Storage unavailable or full: drafts remain in memory for this session. */
  }
}
let draftSaveTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleDraftSave() {
  clearTimeout(draftSaveTimer);
  draftSaveTimer = setTimeout(saveDrafts, 250);
}
watch(drafts, scheduleDraftSave, { deep: true });
const draftOwners = computed(
  () =>
    new Set([
      ...state.conversations.map((item) => item.id),
      ...state.assistants.map((item) => `assistant-${item.id}`),
    ]),
);
watch(draftOwners, (owners) => {
  for (const key of Object.keys(drafts))
    if (!owners.has(key)) delete drafts[key];
});
const draftKey = computed(
  () => state.conversationId || `assistant-${state.assistantId}`,
);
const draft = computed({
  get: () => drafts[draftKey.value] || "",
  set: (value) => {
    drafts[draftKey.value] = value;
  },
});
const modelSelection = computed(() =>
  providerId.value && modelId.value
    ? modelValue(providerId.value, modelId.value)
    : "",
);
const suggestions = [
  {
    title: "理清思路",
    text: "把复杂问题拆成下一步",
    icon: Lightbulb,
    prompt:
      "我想请你帮我梳理一个问题。请先问我几个关键问题，再给出清晰的行动建议。",
  },
  {
    title: "写点东西",
    text: "为文字找到更好的表达",
    icon: FileText,
    prompt: "请帮我润色一段文字，让表达更简洁、自然。我接下来会提供原文。",
  },
  {
    title: "看懂代码",
    text: "从原理到实现，一起探索",
    icon: Code2,
    prompt:
      "请帮助我理解一段代码，解释它的作用、关键逻辑和可能的改进点。我接下来会贴出代码。",
  },
];
function act(action: () => void) {
  try {
    state.error = "";
    action();
  } catch (error) {
    store.report(error);
  }
}
function takePending() {
  const entry = pending[state.assistantId];
  if (!entry) return undefined;
  delete pending[state.assistantId];
  return { ...entry, parameters: entry.parameters && { ...entry.parameters } };
}
function newChat() {
  act(() => {
    store.newConversation(takePending());
    sidebarOpen.value = false;
    nextTick(() => input.value?.focus());
  });
}
function editAssistant(assistant?: Assistant) {
  editingAssistant.value = assistant;
  modal.value = "assistant";
}
function selectChat(id: string) {
  act(() => store.selectConversation(id));
  closeMenu();
  sidebarOpen.value = false;
}
function askConfirm(next: {
  title: string;
  message: string;
  confirmLabel?: string;
  run: () => void;
}) {
  closeMenu();
  confirmState.value = { confirmLabel: "确认删除", ...next };
}
function runConfirm() {
  const action = confirmState.value?.run;
  confirmState.value = null;
  if (action) act(action);
}
function removeConversation(id: string) {
  const conversation = state.conversations.find((item) => item.id === id);
  if (!conversation) return;
  askConfirm({
    title: "删除聊天",
    message: `删除聊天“${conversation.title}”及所有消息？此操作无法撤销。`,
    run: () => {
      store.removeConversation(id);
      delete drafts[id];
    },
  });
}
async function loadOlder() {
  const el = scrollArea.value;
  const previousHeight = el?.scrollHeight ?? 0;
  const previousTop = el?.scrollTop ?? 0;
  visibleCount.value += MESSAGE_PAGE_SIZE;
  await nextTick();
  if (el) el.scrollTop = previousTop + (el.scrollHeight - previousHeight);
}
function setModel(event: Event) {
  const [newProvider, newModel] = parseModelValue(
    (event.target as HTMLSelectElement).value,
  );
  act(() => {
    if (chat.value) {
      store.updateConversation({
        ...chat.value,
        providerId: newProvider,
        modelId: newModel,
      });
      return;
    }
    const entry = (pending[state.assistantId] ??= {});
    entry.providerId = newProvider;
    entry.modelId = newModel;
  });
}
function openParameters() {
  act(() => {
    modal.value = "parameters";
  });
}
function saveParameters(parameters: Parameters) {
  act(() => {
    if (chat.value) store.updateConversation({ ...chat.value, parameters });
    else (pending[state.assistantId] ??= {}).parameters = parameters;
    modal.value = "";
  });
}
function send() {
  const key = draftKey.value;
  act(() => {
    const overrides = chat.value ? undefined : takePending();
    try {
      store.send(draft.value, undefined, overrides);
    } catch (error) {
      // Validation failed before anything was created: keep pending choices.
      if (overrides && !chat.value) {
        pending[state.assistantId] = overrides;
      }
      throw error;
    }
    drafts[key] = "";
    followScroll.value = true;
    nextTick(() => input.value?.focus());
  });
}
function keydown(event: KeyboardEvent) {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (draft.value.trim() && !running.value) send();
  }
}
function removeChat() {
  const current = chat.value;
  if (!current) return;
  askConfirm({
    title: "删除聊天",
    message: `删除聊天“${current.title}”及所有消息？此操作无法撤销。`,
    run: () => {
      store.removeConversation(current.id);
      delete drafts[current.id];
    },
  });
}
const renameTargetId = ref("");
const promptTargetId = ref("");
function startRename(conversationId?: string) {
  const target =
    (conversationId &&
      state.conversations.find((item) => item.id === conversationId)) ||
    chat.value;
  if (!target) return;
  closeMenu();
  renameTargetId.value = target.id;
  rename.value = target.title;
  modal.value = "rename";
}
function openPrompt(conversationId?: string) {
  closeMenu();
  promptTargetId.value = conversationId || chat.value?.id || "";
  modal.value = "prompt";
}
function saveRename() {
  act(() => {
    const target =
      state.conversations.find((item) => item.id === renameTargetId.value) ||
      chat.value;
    if (target && rename.value.trim())
      store.updateConversation({ ...target, title: rename.value.trim() });
    modal.value = "";
  });
}
const promptConversation = computed(() =>
  state.conversations.find(
    (item) => item.id === (promptTargetId.value || state.conversationId),
  ),
);
async function copy(text: string) {
  try {
    await bridge.copyText(text);
    toast.value = "已复制到剪贴板";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.value = "";
    }, 1800);
  } catch (error) {
    store.report(error);
  }
}
function onScroll() {
  const el = scrollArea.value;
  if (el)
    followScroll.value = el.scrollHeight - el.scrollTop - el.clientHeight < 100;
}
watch(
  () => [
    messages.value.length,
    messages.value.at(-1)?.content,
    messages.value.at(-1)?.status,
  ],
  async () => {
    await nextTick();
    if (followScroll.value && scrollArea.value)
      scrollArea.value.scrollTop = scrollArea.value.scrollHeight;
  },
);
watch(
  () => state.conversationId,
  async () => {
    followScroll.value = true;
    visibleCount.value = MESSAGE_PAGE_SIZE;
    await nextTick();
    if (scrollArea.value)
      scrollArea.value.scrollTop = scrollArea.value.scrollHeight;
  },
);
watch(
  () => state.assistantId,
  () => {
    searchQuery.value = "";
  },
);
watch(draft, async () => {
  await nextTick();
  if (input.value) {
    input.value.style.height = "auto";
    input.value.style.height = `${Math.min(input.value.scrollHeight, 160)}px`;
  }
});
const MENU_SIZES = {
  conversation: { width: 156, height: 116 },
  header: { width: 168, height: 116 },
};
function toggleMenu(event: MouseEvent, next: MenuState) {
  const current = menu.value;
  const same =
    current &&
    current.kind === next.kind &&
    (next.kind === "header" ||
      (current.kind === "conversation" && current.id === next.id));
  if (same) {
    closeMenu();
    return;
  }
  const trigger = event.currentTarget as HTMLElement;
  const rect = trigger.getBoundingClientRect();
  const size = MENU_SIZES[next.kind];
  const below = rect.bottom + 4;
  const top =
    below + size.height > window.innerHeight
      ? Math.max(8, rect.top - size.height - 4)
      : below;
  menuAnchor.value = {
    top,
    left: Math.max(
      8,
      Math.min(rect.right - size.width, window.innerWidth - size.width - 8),
    ),
  };
  menu.value = next;
  menuTrigger = trigger;
  nextTick(() => {
    menuEl.value?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  });
}
function toggleConversationMenu(event: MouseEvent, id: string) {
  toggleMenu(event, { kind: "conversation", id });
}
function toggleHeaderMenu(event: MouseEvent) {
  toggleMenu(event, { kind: "header" });
}
function closeMenu(restoreFocus = false) {
  if (!menu.value) return;
  menu.value = null;
  if (restoreFocus) menuTrigger?.focus();
  menuTrigger = null;
}
function onMenuPointerDown(event: Event) {
  if (!menu.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (menuEl.value?.contains(target) || menuTrigger?.contains(target)) return;
  closeMenu();
}
function onMenuKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && menu.value) {
    event.preventDefault();
    closeMenu(true);
  }
}
function onMenuDismiss() {
  closeMenu();
}
let unsubscribeEnter: (() => void) | undefined,
  unsubscribeData: (() => void) | undefined;
onMounted(() => {
  unsubscribeEnter = bridge.onEnter(() => input.value?.focus());
  unsubscribeData = bridge.onDataChange(store.reload);
  document.addEventListener("pointerdown", onMenuPointerDown, true);
  window.addEventListener("keydown", onMenuKeydown);
  window.addEventListener("scroll", onMenuDismiss, true);
  window.addEventListener("resize", onMenuDismiss);
  input.value?.focus();
});
onBeforeUnmount(() => {
  unsubscribeEnter?.();
  unsubscribeData?.();
  document.removeEventListener("pointerdown", onMenuPointerDown, true);
  window.removeEventListener("keydown", onMenuKeydown);
  window.removeEventListener("scroll", onMenuDismiss, true);
  window.removeEventListener("resize", onMenuDismiss);
  clearTimeout(toastTimer);
  saveDrafts();
});
</script>

<template>
  <div class="app-shell">
    <div
      v-if="sidebarOpen"
      class="sidebar-scrim"
      @click="sidebarOpen = false"
    />
    <aside class="sidebar" :class="{ 'is-open': sidebarOpen }">
      <div class="brand">
        <img src="/logo.png" alt="" /><span>AI 助手</span
        ><button
          class="icon-button mobile-only"
          aria-label="收起侧栏"
          @click="sidebarOpen = false"
        >
          <PanelLeftClose :size="17" />
        </button>
      </div>
      <div class="assistant-selector">
        <div class="assistant-select">
          <select
            aria-label="选择助手"
            :value="state.assistantId"
            @change="
              act(() =>
                store.selectAssistant(
                  ($event.target as HTMLSelectElement).value,
                ),
              )
            "
          >
            <option
              v-for="assistant in state.assistants"
              :key="assistant.id"
              :value="assistant.id"
            >
              {{ assistant.name }}
            </option>
          </select>
          <ChevronDown :size="12" />
        </div>
        <button
          class="icon-button assistant-edit"
          aria-label="编辑当前助手"
          title="编辑助手"
          @click="editAssistant(selectedAssistant)"
        >
          <Settings2 :size="15" />
        </button>
      </div>
      <button class="new-chat" :disabled="state.fatalError" @click="newChat">
        <Plus :size="15" />新建聊天
      </button>
      <div class="chat-search">
        <Search :size="14" aria-hidden="true" />
        <input
          v-model="searchQuery"
          type="search"
          placeholder="搜索聊天"
          aria-label="搜索聊天"
          spellcheck="false"
          @keydown.escape="searchQuery = ''"
        />
        <button
          v-if="searchQuery"
          type="button"
          class="icon-button search-clear"
          aria-label="清除搜索"
          @click="searchQuery = ''"
        >
          <X :size="12" />
        </button>
      </div>
      <div class="list-heading"><span>最近聊天</span></div>
      <nav class="conversation-list" aria-label="聊天列表">
        <div
          v-for="conversation in chats"
          :key="conversation.id"
          class="conversation-row"
          :class="{ active: conversation.id === state.conversationId }"
        >
          <button
            class="conversation-item"
            :class="{
              active: conversation.id === state.conversationId,
              'with-snippet': snippetFor(conversation.id),
            }"
            @click="selectChat(conversation.id)"
          >
            <span class="conversation-text">
              <span class="conversation-title">{{ conversation.title }}</span>
              <span
                v-if="snippetFor(conversation.id)"
                class="conversation-snippet"
                >{{ snippetFor(conversation.id) }}</span
              >
            </span>
            <i v-if="state.active[conversation.id]" class="activity-dot" />
          </button>
          <button
            class="conversation-menu-button"
            :aria-label="`打开聊天操作：${conversation.title}`"
            aria-haspopup="menu"
            :aria-expanded="conversationMenuId === conversation.id"
            title="聊天操作"
            @click.stop="toggleConversationMenu($event, conversation.id)"
          >
            <EllipsisVertical :size="14" />
          </button>
        </div>
        <div v-if="!chats.length" class="empty-history">
          <Search v-if="searchQuery.trim()" :size="22" :stroke-width="1.2" />
          <MessageSquare v-else :size="22" :stroke-width="1.2" />
          <p>
            {{ searchQuery.trim() ? "没有匹配的聊天" : "还没有聊天记录" }}
          </p>
        </div>
      </nav>
      <div class="sidebar-bottom">
        <button class="sidebar-action" @click="editAssistant()">
          <Plus :size="15" />创建助手</button
        ><button class="sidebar-action" @click="modal = 'providers'">
          <Server :size="15" />模型供应商<span
            v-if="state.providers.length"
            class="count-pill"
            >{{ state.providers.length }}</span
          >
        </button>
      </div>
    </aside>

    <main class="workspace">
      <header class="chat-header">
        <div class="chat-heading">
          <button
            class="icon-button mobile-only"
            aria-label="打开侧栏"
            @click="sidebarOpen = true"
          >
            <Menu :size="18" />
          </button>
          <h1>{{ chat?.title || "新聊天" }}</h1>
          <span class="assistant-badge">{{ selectedAssistant?.name }}</span>
        </div>
        <div class="header-actions">
          <button
            class="icon-button header-menu-button"
            aria-label="聊天操作"
            title="聊天操作"
            aria-haspopup="menu"
            :aria-expanded="headerMenuOpen"
            @click.stop="toggleHeaderMenu"
          >
            <Ellipsis :size="18" />
          </button>
        </div>
      </header>
      <div v-if="state.error" class="error-banner" role="alert">
        <span>{{ state.error }}</span
        ><button
          v-if="state.fatalError"
          class="text-button"
          @click="store.reload"
        >
          重新读取</button
        ><button
          v-else
          class="icon-button"
          aria-label="关闭错误提示"
          @click="state.error = ''"
        >
          <X :size="15" />
        </button>
      </div>
      <div
        v-if="Object.keys(state.unsaved).length"
        class="unsaved-banner"
        role="alert"
      >
        <span
          >有
          {{ Object.keys(state.unsaved).length }}
          条数据尚未保存，请保留当前窗口。</span
        ><button class="text-button" @click="store.retrySaving">
          重试保存
        </button>
      </div>
      <div
        v-if="!state.providers.length && !state.fatalError"
        class="connect-banner"
      >
        <div class="connect-icon"><Sparkles :size="16" /></div>
        <span>先连接一个模型，开启你的第一段对话</span
        ><button class="text-button" @click="modal = 'providers'">
          添加供应商<ArrowUpRight :size="14" />
        </button>
      </div>
      <section
        ref="scrollArea"
        class="chat-scroll"
        :class="{ 'is-empty': !messages.length }"
        aria-label="聊天内容"
        @scroll="onScroll"
      >
        <div v-if="!messages.length" class="welcome">
          <div class="welcome-symbol">
            <Sparkles :size="24" :stroke-width="1.6" />
          </div>
          <h2>今天，想聊些什么？</h2>
          <p>从一个问题开始，让想法更进一步。</p>
          <div class="suggestions">
            <button
              v-for="suggestion in suggestions"
              :key="suggestion.title"
              class="suggestion"
              @click="
                draft = suggestion.prompt;
                input?.focus();
              "
            >
              <span class="suggestion-head"
                ><component
                  :is="suggestion.icon"
                  :size="16"
                  :stroke-width="1.7" /><ArrowUpRight :size="12"
              /></span>
              <strong>{{ suggestion.title }}</strong>
              <span class="suggestion-desc">{{ suggestion.text }}</span>
            </button>
          </div>
        </div>
        <div v-else class="messages">
          <button
            v-if="hiddenMessageCount"
            type="button"
            class="load-older"
            @click="loadOlder"
          >
            加载更早的消息（还有 {{ hiddenMessageCount }} 条）
          </button>
          <MessageBubble
            v-for="message in visibleMessages"
            :key="message.id"
            :message="message"
            :assistant-name="selectedAssistant?.name || '助手'"
            :retryable="
              message.role === 'assistant' &&
              message.id === messages.at(-1)?.id &&
              message.status !== 'generating' &&
              !running
            "
            @copy="copy"
            @open-link="bridge.openExternal"
            @retry="act(() => store.send('', message.id))"
          />
        </div>
      </section>
      <div class="composer-area">
        <div class="composer" :class="{ busy: running }">
          <textarea
            ref="input"
            v-model="draft"
            rows="1"
            aria-label="输入消息"
            :placeholder="
              running ? '可以先写下一个问题…' : '有什么想法，尽管说说…'
            "
            :disabled="state.fatalError"
            @keydown="keydown"
          />
          <div class="composer-toolbar">
            <div class="model-picker">
              <span class="model-dot" :class="{ connected: provider }" /><select
                aria-label="聊天模型"
                :value="modelSelection"
                @change="setModel"
              >
                <option value="" disabled>选择模型</option>
                <optgroup
                  v-for="item in state.providers"
                  :key="item.id"
                  :label="item.name"
                >
                  <option
                    v-for="model in item.models"
                    :key="model.id"
                    :value="modelValue(item.id, model.id)"
                  >
                    {{ model.name }}
                  </option>
                </optgroup></select
              ><ChevronDown :size="13" />
            </div>
            <button
              class="parameters-button"
              title="设置当前聊天参数"
              @click="openParameters"
            >
              <SlidersHorizontal :size="14" /><span>参数</span></button
            ><button
              v-if="running"
              class="send-button stop"
              aria-label="停止生成"
              title="停止生成"
              @click="store.stop(state.conversationId)"
            >
              <Square :size="13" fill="currentColor" /></button
            ><button
              v-else
              class="send-button"
              aria-label="发送消息"
              title="发送消息"
              :disabled="!draft.trim() || state.fatalError"
              @click="send"
            >
              <ArrowUp :size="17" />
            </button>
          </div>
        </div>
        <div class="composer-caption">
          <span
            >{{ effectiveParameters.stream ? "流式输出" : "完整输出"
            }}<span class="caption-separator">·</span
            >{{
              effectiveParameters.historyLimit === 0
                ? "不携带历史"
                : effectiveParameters.historyLimit
                  ? `最近 ${effectiveParameters.historyLimit} 条历史`
                  : "保留全部上下文"
            }}</span
          >
        </div>
      </div>
    </main>
    <div
      v-if="menu && menuAnchor"
      ref="menuEl"
      class="conversation-menu"
      role="menu"
      :style="{ top: `${menuAnchor.top}px`, left: `${menuAnchor.left}px` }"
    >
      <template v-if="menu.kind === 'conversation'">
        <button
          type="button"
          role="menuitem"
          @click.stop="startRename(menu.id)"
        >
          <Pencil :size="14" />重命名聊天
        </button>
        <button type="button" role="menuitem" @click.stop="openPrompt(menu.id)">
          <FileText :size="14" />查看系统提示词
        </button>
        <button
          type="button"
          role="menuitem"
          class="danger"
          @click.stop="removeConversation(menu.id)"
        >
          <Trash2 :size="14" />删除会话
        </button>
      </template>
      <template v-else>
        <button type="button" role="menuitem" @click.stop="openPrompt()">
          <FileText :size="14" />查看系统提示词
        </button>
        <button
          v-if="chat"
          type="button"
          role="menuitem"
          @click.stop="startRename()"
        >
          <Pencil :size="14" />重命名聊天
        </button>
        <button
          v-if="chat"
          type="button"
          role="menuitem"
          class="danger"
          @click.stop="removeChat"
        >
          <Trash2 :size="14" />删除聊天
        </button>
      </template>
    </div>
    <ProviderSettings
      v-if="modal === 'providers'"
      :store="store"
      :preview="bridge.mode === 'preview'"
      @close="modal = ''"
    />
    <AssistantEditor
      v-if="modal === 'assistant'"
      :store="store"
      :assistant="editingAssistant"
      @close="modal = ''"
    />
    <ParameterPanel
      v-if="modal === 'parameters'"
      :parameters="effectiveParameters"
      :protocol="provider?.protocol || 'responses'"
      @close="modal = ''"
      @save="saveParameters"
    />
    <ModalShell
      v-if="modal === 'prompt'"
      title="系统提示词"
      :subtitle="
        promptConversation
          ? '此聊天创建时保存的提示词，后续修改助手不会影响它。'
          : '新建聊天时，将使用当前助手的系统提示词。'
      "
      @close="modal = ''"
    >
      <pre class="prompt-preview">{{
        promptConversation?.systemPrompt ??
        selectedAssistant?.systemPrompt ??
        "未设置"
      }}</pre>
      <div class="form-footer">
        <button
          class="button"
          @click="
            copy(
              promptConversation?.systemPrompt ??
                selectedAssistant?.systemPrompt ??
                '',
            )
          "
        >
          复制提示词</button
        ><button class="button primary" @click="modal = ''">知道了</button>
      </div></ModalShell
    >
    <ModalShell v-if="modal === 'rename'" title="重命名聊天" @close="modal = ''"
      ><form @submit.prevent="saveRename">
        <label
          >聊天名称<input v-model="rename" required maxlength="100"
        /></label>
        <div class="form-footer">
          <button class="button primary" type="submit">保存名称</button>
        </div>
      </form></ModalShell
    >
    <ConfirmDialog
      v-if="confirmState"
      :title="confirmState.title"
      :message="confirmState.message"
      :confirm-label="confirmState.confirmLabel"
      @close="confirmState = null"
      @confirm="runConfirm"
    />
    <div v-if="toast" class="toast" role="status">
      <Check :size="15" />{{ toast }}
    </div>
  </div>
</template>
