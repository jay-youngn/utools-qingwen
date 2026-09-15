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
  EllipsisVertical,
} from "lucide-vue-next";
import { bridge } from "./bridge";
import { createChatStore } from "./store";
import { modelValue, parseModelValue } from "./domain";
import type { Assistant, Parameters } from "./types";
import ModalShell from "./components/ModalShell.vue";
import ProviderSettings from "./components/ProviderSettings.vue";
import AssistantEditor from "./components/AssistantEditor.vue";
import ParameterPanel from "./components/ParameterPanel.vue";
import MessageBubble from "./components/MessageBubble.vue";

const store = createChatStore(bridge);
const { state } = store;
const selectedAssistant = computed(() => store.assistant());
const chat = computed(() => store.conversation());
const chats = computed(() =>
  state.conversations
    .filter((item) => item.assistantId === state.assistantId)
    .sort((a, b) => b.updatedAt - a.updatedAt),
);
const messages = computed(() =>
  state.messages.filter((item) => item.conversationId === state.conversationId),
);
const providerId = computed(
  () => chat.value?.providerId ?? selectedAssistant.value?.providerId ?? "",
);
const modelId = computed(
  () => chat.value?.modelId ?? selectedAssistant.value?.modelId ?? "",
);
const provider = computed(() =>
  state.providers.find((item) => item.id === providerId.value),
);
const running = computed(() => state.active[state.conversationId]);
const modal = ref<
  "providers" | "assistant" | "parameters" | "prompt" | "rename" | ""
>("");
const editingAssistant = ref<Assistant>();
const rename = ref("");
const conversationMenuId = ref("");
const sidebarOpen = ref(false);
const input = ref<HTMLTextAreaElement>();
const scrollArea = ref<HTMLElement>();
const followScroll = ref(true);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout>;
const drafts = reactive<Record<string, string>>({});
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
function newChat() {
  act(() => {
    store.newConversation();
    sidebarOpen.value = false;
    nextTick(() => input.value?.focus());
  });
}
function editAssistant(assistant?: Assistant) {
  editingAssistant.value = assistant;
  modal.value = "assistant";
}
function selectChat(id: string) {
  state.conversationId = id;
  conversationMenuId.value = "";
  sidebarOpen.value = false;
}
function removeConversation(id: string) {
  const conversation = state.conversations.find((item) => item.id === id);
  if (!conversation) return;
  conversationMenuId.value = "";
  if (
    window.confirm(
      `删除聊天“${conversation.title}”及所有消息？此操作无法撤销。`,
    )
  )
    act(() => store.removeConversation(id));
}
function setModel(event: Event) {
  const [newProvider, newModel] = parseModelValue(
    (event.target as HTMLSelectElement).value,
  );
  act(() => {
    const current = chat.value || store.newConversation();
    store.updateConversation({
      ...current,
      providerId: newProvider,
      modelId: newModel,
    });
  });
}
function openParameters() {
  act(() => {
    if (!chat.value) store.newConversation();
    modal.value = "parameters";
  });
}
function saveParameters(parameters: Parameters) {
  act(() => {
    if (chat.value) store.updateConversation({ ...chat.value, parameters });
    modal.value = "";
  });
}
function send() {
  const key = draftKey.value;
  act(() => {
    store.send(draft.value);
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
  if (
    current &&
    window.confirm(`删除聊天“${current.title}”及所有消息？此操作无法撤销。`)
  )
    act(() => store.removeConversation(current.id));
}
function saveRename() {
  act(() => {
    if (chat.value && rename.value.trim())
      store.updateConversation({ ...chat.value, title: rename.value.trim() });
    modal.value = "";
  });
}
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
    await nextTick();
    if (scrollArea.value)
      scrollArea.value.scrollTop = scrollArea.value.scrollHeight;
  },
);
watch(draft, async () => {
  await nextTick();
  if (input.value) {
    input.value.style.height = "auto";
    input.value.style.height = `${Math.min(input.value.scrollHeight, 160)}px`;
  }
});
let unsubscribeEnter: (() => void) | undefined,
  unsubscribeData: (() => void) | undefined;
onMounted(() => {
  unsubscribeEnter = bridge.onEnter(() => input.value?.focus());
  unsubscribeData = bridge.onDataChange(store.reload);
  input.value?.focus();
});
onBeforeUnmount(() => {
  unsubscribeEnter?.();
  unsubscribeData?.();
  clearTimeout(toastTimer);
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
        <img src="/logo.svg" alt="" /><span
          >AI 助手<span class="brand-label">你的思考搭档</span></span
        ><button
          class="icon-button mobile-only"
          aria-label="收起侧栏"
          @click="sidebarOpen = false"
        >
          <PanelLeftClose :size="17" />
        </button>
      </div>
      <div class="assistant-selector">
        <select
          aria-label="选择助手"
          :value="state.assistantId"
          @change="
            store.selectAssistant(($event.target as HTMLSelectElement).value)
          "
        >
          <option
            v-for="assistant in state.assistants"
            :key="assistant.id"
            :value="assistant.id"
          >
            {{ assistant.name }}
          </option></select
        ><ChevronDown :size="14" /><button
          class="icon-button"
          aria-label="编辑当前助手"
          title="编辑助手"
          @click="editAssistant(selectedAssistant)"
        >
          <Settings2 :size="15" />
        </button>
      </div>
      <button class="new-chat" :disabled="state.fatalError" @click="newChat">
        <Plus :size="17" />新建聊天<span>＋</span>
      </button>
      <div class="list-heading">
        <span>最近聊天</span
        ><span>{{
          chats.length ? String(chats.length).padStart(2, "0") : ""
        }}</span>
      </div>
      <nav class="conversation-list" aria-label="聊天列表">
        <div
          v-for="conversation in chats"
          :key="conversation.id"
          class="conversation-row"
          :class="{ active: conversation.id === state.conversationId }"
        >
          <button
            class="conversation-item"
            :class="{ active: conversation.id === state.conversationId }"
            @click="selectChat(conversation.id)"
          >
            <MessageSquare :size="15" /><span>{{ conversation.title }}</span
            ><i v-if="state.active[conversation.id]" class="activity-dot" />
          </button>
          <button
            class="conversation-menu-button"
            :aria-label="`打开聊天操作：${conversation.title}`"
            :aria-expanded="conversationMenuId === conversation.id"
            title="聊天操作"
            @click.stop="
              conversationMenuId =
                conversationMenuId === conversation.id ? '' : conversation.id
            "
          >
            <EllipsisVertical :size="15" />
          </button>
          <div
            v-if="conversationMenuId === conversation.id"
            class="conversation-menu"
            role="menu"
          >
            <button
              role="menuitem"
              @click.stop="removeConversation(conversation.id)"
            >
              <Trash2 :size="14" />删除会话
            </button>
          </div>
        </div>
        <div v-if="!chats.length" class="empty-history">
          <MessageSquare :size="24" :stroke-width="1.2" />
          <p>还没有聊天记录</p>
          <span>每个好想法，都始于一次对话</span>
        </div>
      </nav>
      <div class="sidebar-bottom">
        <button class="sidebar-action" @click="editAssistant()">
          <Plus :size="16" />创建助手</button
        ><button class="sidebar-action" @click="modal = 'providers'">
          <Server :size="16" />模型供应商<span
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
            class="icon-button"
            aria-label="查看系统提示词"
            title="查看系统提示词"
            @click="modal = 'prompt'"
          >
            <FileText :size="17" /></button
          ><button
            v-if="chat"
            class="icon-button"
            aria-label="重命名聊天"
            title="重命名聊天"
            @click="
              rename = chat.title;
              modal = 'rename';
            "
          >
            <Pencil :size="16" /></button
          ><button
            v-if="chat"
            class="icon-button"
            aria-label="删除聊天"
            title="删除聊天"
            @click="removeChat"
          >
            <Trash2 :size="16" />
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
            <Sparkles :size="33" :stroke-width="1.4" /><span
              class="symbol-spark"
              >✧</span
            >
          </div>
          <div class="eyebrow">一点灵感，无限可能</div>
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
              <component
                :is="suggestion.icon"
                :size="19"
                :stroke-width="1.5"
              /><strong>{{ suggestion.title }}</strong
              ><span>{{ suggestion.text }}</span
              ><ArrowUpRight :size="13" class="suggestion-arrow" />
            </button>
          </div>
        </div>
        <div v-else class="messages">
          <MessageBubble
            v-for="message in messages"
            :key="message.id"
            :message="message"
            :assistant-name="selectedAssistant?.name || '助手'"
            :retryable="
              message.role === 'assistant' &&
              message.id === messages.at(-1)?.id &&
              message.status !== 'completed' &&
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
            rows="2"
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
            <span class="toolbar-divider" /><button
              class="parameters-button"
              title="设置当前聊天参数"
              @click="openParameters"
            >
              <SlidersHorizontal :size="15" /><span>参数</span></button
            ><button
              v-if="running"
              class="send-button stop"
              aria-label="停止生成"
              title="停止生成"
              @click="store.stop(state.conversationId)"
            >
              <Square :size="15" fill="currentColor" /></button
            ><button
              v-else
              class="send-button"
              aria-label="发送消息"
              title="发送消息"
              :disabled="!draft.trim() || state.fatalError"
              @click="send"
            >
              <ArrowUp :size="20" />
            </button>
          </div>
        </div>
        <div class="composer-caption">
          <span
            >{{ (chat?.parameters.stream ?? true) ? "流式输出" : "完整输出"
            }}<span class="caption-separator">·</span
            >{{
              chat?.parameters.historyLimit === 0
                ? "不携带历史"
                : chat?.parameters.historyLimit
                  ? `最近 ${chat.parameters.historyLimit} 条历史`
                  : "保留全部上下文"
            }}</span
          ><span
            >Enter 发送<span class="caption-separator">/</span>Shift + Enter
            换行</span
          >
        </div>
      </div>
    </main>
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
      v-if="modal === 'parameters' && chat"
      :parameters="chat.parameters"
      :protocol="provider?.protocol || 'responses'"
      @close="modal = ''"
      @save="saveParameters"
    />
    <ModalShell
      v-if="modal === 'prompt'"
      title="系统提示词"
      :subtitle="
        chat
          ? '此聊天创建时保存的提示词，后续修改助手不会影响它。'
          : '新建聊天时，将使用当前助手的系统提示词。'
      "
      @close="modal = ''"
    >
      <pre class="prompt-preview">{{
        chat?.systemPrompt ?? selectedAssistant?.systemPrompt ?? "未设置"
      }}</pre>
      <div class="form-footer">
        <button
          class="button"
          @click="
            copy(chat?.systemPrompt ?? selectedAssistant?.systemPrompt ?? '')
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
    <div v-if="toast" class="toast" role="status">
      <Check :size="15" />{{ toast }}
    </div>
  </div>
</template>
