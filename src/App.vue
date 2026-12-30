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
  ArrowDown,
  ArrowUp,
  Pin,
  PinOff,
  Plus,
  MessageSquare,
  SlidersHorizontal,
  Sparkles,
  ChevronDown,
  Pencil,
  Trash2,
  List,
  PanelLeftClose,
  Menu,
  FileText,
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
import { PURGE_GRACE, UNDO_WINDOW } from "./pendingDelete";
import {
  assistantAvatar,
  assistantParameters,
  modelValue,
  parseModelValue,
} from "./domain";
import type {
  Conversation,
  ConversationOverrides,
  Message,
  Parameters,
} from "./types";
import ModalShell from "./components/ModalShell.vue";
import ConfirmDialog from "./components/ConfirmDialog.vue";
import ProviderSettings from "./components/ProviderSettings.vue";
import AssistantSelector from "./components/AssistantSelector.vue";
import AssistantManager from "./components/AssistantManager.vue";
import ParameterPanel from "./components/ParameterPanel.vue";
import MessageBubble from "./components/MessageBubble.vue";
import BatchSelectIcon from "./components/BatchSelectIcon.vue";

const store = createChatStore(bridge);
const { state } = store;
const selectedAssistant = computed(() => store.assistant());
const chat = computed(() => store.conversation());
const searchQuery = ref("");
const appliedQuery = ref("");
let searchTimer: ReturnType<typeof setTimeout> | undefined;
watch(searchQuery, (value) => {
  clearTimeout(searchTimer);
  if (!value.trim()) {
    appliedQuery.value = "";
    return;
  }
  searchTimer = setTimeout(() => {
    appliedQuery.value = value;
  }, 150);
});
const chatMatches = computed(() =>
  appliedQuery.value.trim()
    ? store.searchConversations(state.assistantId, appliedQuery.value)
    : null,
);
function pinTime({ pinnedAt }: Conversation) {
  return pinnedAt && Number.isFinite(pinnedAt) && pinnedAt > 0 ? pinnedAt : 0;
}
const chats = computed(() => {
  const list = state.conversations
    .filter((item) => item.assistantId === state.assistantId)
    .sort(
      (a, b) =>
        pinTime(b) - pinTime(a) ||
        b.updatedAt - a.updatedAt ||
        a.id.localeCompare(b.id),
    );
  const matches = chatMatches.value;
  return matches ? list.filter((item) => matches.ids.has(item.id)) : list;
});
function snippetFor(conversationId: string) {
  return chatMatches.value?.snippets.get(conversationId) || "";
}
const messages = computed(() =>
  state.messages.filter((item) => item.conversationId === state.conversationId),
);
const unansweredIds = computed(
  () =>
    new Set(
      store.unansweredMessages(state.conversationId).map((item) => item.id),
    ),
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
  "providers" | "assistants" | "parameters" | "prompt" | "rename" | ""
>("");
const managerInitialId = ref("");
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
const menuChat = computed(() =>
  headerMenuOpen.value
    ? chat.value
    : state.conversations.find((item) => item.id === conversationMenuId.value),
);
function togglePin() {
  const target = menuChat.value;
  closeMenu(true);
  if (target) act(() => store.setPinned(target.id, !pinTime(target)));
}
const confirmState = ref<{
  title: string;
  message: string;
  confirmLabel: string;
  items?: string[];
  run: () => void;
} | null>(null);
const selecting = ref(false);
const selectedIds = ref<string[]>([]);
const undoToast = ref<{ ids: string[]; serial: number } | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;
let undoSerial = 0;
const isGenerating = (id: string) => Boolean(state.active[id]);
const isSelected = (id: string) => selectedIds.value.includes(id);
const selectableChats = computed(() =>
  chats.value.filter((item) => !isGenerating(item.id)),
);
const selectedCount = computed(
  () =>
    selectedIds.value.filter((id) =>
      selectableChats.value.some((item) => item.id === id),
    ).length,
);
const allSelected = computed(
  () =>
    selectableChats.value.length > 0 &&
    selectedCount.value === selectableChats.value.length,
);
const sidebarOpen = ref(false);
const input = ref<HTMLTextAreaElement>();
const scrollArea = ref<HTMLElement>();
const messageList = ref<HTMLElement>();
const followScroll = ref(true);
const toast = ref("");
let toastTimer: ReturnType<typeof setTimeout>;
const editHighlight = ref(false);
let editHighlightTimer: ReturnType<typeof setTimeout> | undefined;
function highlightComposer() {
  editHighlight.value = true;
  clearTimeout(editHighlightTimer);
  editHighlightTimer = setTimeout(() => {
    editHighlight.value = false;
  }, 1400);
}
const DRAFTS_KEY = "qingwen:drafts";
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
      // Soft-deleted chats keep their draft until the purge actually removes them.
      ...Object.keys(state.pendingDelete),
    ]),
);
watch(draftOwners, (owners) => {
  if (state.fatalError) return;
  for (const key of Object.keys(drafts))
    if (!owners.has(key)) delete drafts[key];
});
const assistantDraftKey = computed(() => `assistant-${state.assistantId}`);
const draftKey = computed(
  () => state.conversationId || assistantDraftKey.value,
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
function act(action: () => void) {
  try {
    if (!state.fatalError) state.error = "";
    action();
  } catch (error) {
    store.report(error);
  }
}
function showComposer() {
  closeMenu();
  exitSelect();
  searchQuery.value = "";
  sidebarOpen.value = false;
  nextTick(() => input.value?.focus());
}
function openAssistantDraft() {
  act(() => {
    store.selectAssistantDraft();
    showComposer();
  });
}
let pendingNewChat = false;
function requestNewChat() {
  if (modal.value || confirmState.value) {
    pendingNewChat = true;
    return;
  }
  pendingNewChat = false;
  act(() => {
    if (!store.canReuseCurrentConversation() || draft.value) {
      const usePending = !chat.value && !drafts[assistantDraftKey.value];
      store.newConversation(usePending ? pendingEntry.value : undefined);
      if (usePending) delete pending[state.assistantId];
    }
    showComposer();
  });
}
watch(
  [modal, confirmState],
  () => {
    if (pendingNewChat && !modal.value && !confirmState.value) requestNewChat();
  },
  { flush: "post" },
);
function switchAssistant(id: string) {
  if (id === state.assistantId) return;
  act(() => store.selectAssistant(id));
}
function openManager(id = state.assistantId) {
  managerInitialId.value = id;
  modal.value = "assistants";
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
  items?: string[];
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
function enterSelect() {
  closeMenu();
  selecting.value = true;
  selectedIds.value = [];
}
function exitSelect() {
  selecting.value = false;
  selectedIds.value = [];
}
function toggleSelect(id: string) {
  if (isGenerating(id)) return;
  selectedIds.value = selectedIds.value.includes(id)
    ? selectedIds.value.filter((item) => item !== id)
    : [...selectedIds.value, id];
}
function toggleSelectAll() {
  selectedIds.value = allSelected.value
    ? []
    : selectableChats.value.map((item) => item.id);
}
function askBatchDelete() {
  const ids = selectedIds.value.filter((id) =>
    selectableChats.value.some((item) => item.id === id),
  );
  if (!ids.length) return;
  const titles = ids.map(
    (id) => state.conversations.find((item) => item.id === id)?.title || "",
  );
  askConfirm({
    title: "删除聊天",
    message: `删除选中的 ${ids.length} 个聊天及所有消息？`,
    items: titles,
    run: () => {
      const hidden = store.softDeleteConversations(ids);
      exitSelect();
      if (hidden.length) showUndoToast(hidden);
    },
  });
}
function showUndoToast(ids: string[]) {
  clearTimeout(undoTimer);
  undoSerial += 1;
  // A second batch while the first Toast is alive must not silently drop the
  // earlier undo: merge both batches and restart the window.
  const merged = [
    ...(undoToast.value?.ids.filter((id) => !ids.includes(id)) ?? []),
    ...ids,
  ];
  undoToast.value = { ids: merged, serial: undoSerial };
  // Keep the UI undo window strictly inside every merged entry's purgeAt.
  store.extendPurge(merged, Date.now() + UNDO_WINDOW + PURGE_GRACE);
  undoTimer = setTimeout(() => {
    undoToast.value = null;
  }, UNDO_WINDOW);
}
function undoDelete() {
  const pending = undoToast.value;
  if (!pending) return;
  act(() => {
    store.undoDelete(pending.ids);
    clearTimeout(undoTimer);
    undoToast.value = null;
  });
}
async function loadOlder() {
  const el = scrollArea.value;
  const id = state.conversationId;
  followScroll.value = false;
  const previousHeight = el?.scrollHeight ?? 0;
  const previousTop = el?.scrollTop ?? 0;
  visibleCount.value += MESSAGE_PAGE_SIZE;
  await nextTick();
  if (el && id === state.conversationId) {
    el.scrollTop = previousTop + (el.scrollHeight - previousHeight);
    onScroll();
  }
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
    const creating = !chat.value;
    try {
      store.send(
        draft.value,
        undefined,
        creating ? pendingEntry.value : undefined,
      );
    } catch (error) {
      // The first message can fail after the conversation itself was saved.
      if (creating && chat.value) {
        drafts[draftKey.value] = drafts[key] || "";
        delete drafts[key];
        delete pending[state.assistantId];
      }
      throw error;
    }
    if (creating) delete pending[state.assistantId];
    drafts[key] = "";
    followScroll.value = true;
    nextTick(() => input.value?.focus());
  });
}
function refillQuestion(message: Message) {
  const key = draftKey.value;
  const previous = draft.value;
  const apply = () => {
    if (
      key !== draftKey.value ||
      draft.value !== previous ||
      !messages.value.some(
        (item) => item.id === message.id && item.role === "user",
      )
    ) {
      throw new Error("聊天或草稿已变化，请重新选择提问");
    }
    draft.value = message.content;
    highlightComposer();
    nextTick(() => {
      const el = input.value;
      if (!el || draftKey.value !== key) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  };
  if (previous && previous !== message.content) {
    askConfirm({
      title: "替换当前草稿？",
      message: "当前未发送的内容将被这条提问替换。",
      confirmLabel: "替换草稿",
      run: apply,
    });
  } else act(apply);
}
function keydown(event: KeyboardEvent) {
  if (
    event.key === "ArrowUp" &&
    !event.isComposing &&
    event.keyCode !== 229 &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !draft.value
  ) {
    const history = messages.value;
    for (let i = history.length - 1; i >= 0; i--) {
      const message = history[i]!;
      if (message.role !== "user") continue;
      event.preventDefault();
      refillQuestion(message);
      break;
    }
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (draft.value.trim() && !running.value) send();
  }
}
const renameTargetId = ref("");
const promptTargetId = ref("");
function startRename(conversationId = state.conversationId) {
  const target = state.conversations.find((item) => item.id === conversationId);
  closeMenu();
  if (!target) return store.report("聊天不存在或已被删除");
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
    const id = renameTargetId.value;
    try {
      if (rename.value.trim())
        store.renameConversation(id, rename.value.trim());
      modal.value = "";
    } finally {
      if (!state.conversations.some((item) => item.id === id)) modal.value = "";
    }
  });
}
const promptConversation = computed(() =>
  state.conversations.find(
    (item) => item.id === (promptTargetId.value || state.conversationId),
  ),
);
async function copy(text: string, onSuccess?: () => void) {
  try {
    await bridge.copyText(text);
    onSuccess?.();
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
function scrollToLatest() {
  followScroll.value = true;
  const el = scrollArea.value;
  if (el) el.scrollTop = el.scrollHeight;
}
// Streamed Markdown can change height after the message watcher has flushed.
watch(
  [scrollArea, messageList],
  ([area, list], _, cleanup) => {
    if (!area || !list) return;
    if (followScroll.value) scrollToLatest();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followScroll.value) scrollToLatest();
      else onScroll();
    });
    observer.observe(area);
    observer.observe(list);
    cleanup(() => observer.disconnect());
  },
  { flush: "post" },
);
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
    exitSelect();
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
  conversation: { width: 156, height: 156 },
  header: { width: 168, height: 156 },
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
  if (!menu.value) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeMenu(true);
    return;
  }
  if (event.key === "Tab") {
    closeMenu();
    return;
  }
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = [
    ...(menuEl.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') || []),
  ];
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLElement);
  let next = current;
  if (event.key === "ArrowDown")
    next = current < 0 ? 0 : (current + 1) % items.length;
  else if (event.key === "ArrowUp")
    next =
      current < 0
        ? items.length - 1
        : (current - 1 + items.length) % items.length;
  else if (event.key === "Home") next = 0;
  else next = items.length - 1;
  items[next]?.focus();
}
function onMenuDismiss() {
  closeMenu();
}
function onSelectKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !selecting.value) return;
  if (modal.value || confirmState.value) return;
  event.preventDefault();
  exitSelect();
}
let unsubscribeEnter: (() => void) | undefined,
  unsubscribeData: (() => void) | undefined;
onMounted(() => {
  unsubscribeEnter = bridge.onEnter((intent) => {
    if (intent === "new-chat") requestNewChat();
    else if (!modal.value && !confirmState.value) input.value?.focus();
  });
  unsubscribeData = bridge.onDataChange(store.reload);
  document.addEventListener("pointerdown", onMenuPointerDown, true);
  window.addEventListener("keydown", onMenuKeydown);
  window.addEventListener("keydown", onSelectKeydown);
  window.addEventListener("scroll", onMenuDismiss, true);
  window.addEventListener("resize", onMenuDismiss);
  input.value?.focus();
});
onBeforeUnmount(() => {
  unsubscribeEnter?.();
  unsubscribeData?.();
  document.removeEventListener("pointerdown", onMenuPointerDown, true);
  window.removeEventListener("keydown", onMenuKeydown);
  window.removeEventListener("keydown", onSelectKeydown);
  window.removeEventListener("scroll", onMenuDismiss, true);
  window.removeEventListener("resize", onMenuDismiss);
  clearTimeout(toastTimer);
  clearTimeout(editHighlightTimer);
  clearTimeout(undoTimer);
  clearTimeout(searchTimer);
  // Timers die with the window; flush what already expired and let the next
  // startup finish the rest from the persisted map.
  store.purgeExpired();
  store.dispose();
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
      <div class="sidebar-top">
        <AssistantSelector
          :assistants="state.assistants"
          :selected-id="state.assistantId"
          :providers="state.providers"
          @select="switchAssistant"
        />
        <button
          class="icon-button mobile-only"
          aria-label="收起侧栏"
          @click="sidebarOpen = false"
        >
          <PanelLeftClose :size="17" />
        </button>
      </div>
      <button
        class="new-chat"
        :disabled="state.fatalError"
        @click="requestNewChat"
      >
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
      <button
        v-if="drafts[assistantDraftKey] && !selecting && !searchQuery.trim()"
        class="assistant-draft text-button"
        type="button"
        @click="openAssistantDraft"
      >
        <Pencil :size="13" />本机草稿
      </button>
      <div class="list-heading">
        <template v-if="selecting">
          <span class="list-heading-count">已选 {{ selectedCount }} 项</span>
          <button
            type="button"
            class="text-button"
            :disabled="!selectableChats.length"
            @click="toggleSelectAll"
          >
            {{ allSelected ? "取消全选" : "全选" }}
          </button>
        </template>
        <template v-else>
          <span>最近聊天</span>
          <button
            type="button"
            class="icon-button batch-select-button"
            :disabled="!chats.length"
            title="批量操作"
            aria-label="批量操作"
            @click="enterSelect"
          >
            <BatchSelectIcon :size="15" />
          </button>
        </template>
      </div>
      <nav class="conversation-list" aria-label="聊天列表">
        <div
          v-for="conversation in chats"
          :key="conversation.id"
          class="conversation-row"
          :class="{
            active: conversation.id === state.conversationId,
            'is-selecting': selecting,
            'is-checked': selecting && isSelected(conversation.id),
            'is-disabled': selecting && isGenerating(conversation.id),
          }"
        >
          <button
            class="conversation-item"
            :class="{
              active: conversation.id === state.conversationId,
              'with-snippet': snippetFor(conversation.id),
            }"
            :role="selecting ? 'checkbox' : undefined"
            :aria-checked="selecting ? isSelected(conversation.id) : undefined"
            :aria-disabled="selecting && isGenerating(conversation.id)"
            @click="
              selecting
                ? toggleSelect(conversation.id)
                : selectChat(conversation.id)
            "
          >
            <span
              v-if="selecting"
              class="select-checkbox"
              :class="{
                checked: isSelected(conversation.id),
                disabled: isGenerating(conversation.id),
              }"
              aria-hidden="true"
            >
              <Check v-if="isSelected(conversation.id)" :size="11" />
            </span>
            <Pin
              v-if="pinTime(conversation)"
              class="pin-icon"
              :size="12"
              role="img"
              aria-label="已置顶"
            />
            <span v-if="drafts[conversation.id]" class="draft-label">草稿</span>
            <span class="conversation-text">
              <span class="conversation-title">{{ conversation.title }}</span>
              <span
                v-if="snippetFor(conversation.id)"
                class="conversation-snippet"
                >{{ snippetFor(conversation.id) }}</span
              >
            </span>
            <i
              v-if="state.active[conversation.id]"
              class="activity-dot"
              role="img"
              aria-label="正在生成"
            />
            <i
              v-else-if="state.unread.has(conversation.id)"
              class="unread-dot"
              role="img"
              aria-label="有新回复"
            />
          </button>
          <button
            v-if="!selecting"
            class="conversation-menu-button"
            :aria-label="`打开聊天操作：${conversation.title}`"
            aria-haspopup="menu"
            aria-controls="chat-menu"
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
      <div v-if="selecting" class="batch-bar">
        <button type="button" class="batch-cancel" @click="exitSelect">
          取消
        </button>
        <button
          type="button"
          class="batch-delete"
          :disabled="!selectedCount"
          @click="askBatchDelete"
        >
          <Trash2 :size="14" />删除 {{ selectedCount }} 个
        </button>
      </div>
      <div v-else class="sidebar-bottom">
        <button class="sidebar-action" @click="openManager()">
          <List :size="15" />管理助手</button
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
            aria-controls="chat-menu"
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
            <span class="emoji">{{ assistantAvatar(selectedAssistant) }}</span>
          </div>
          <h2>今天想聊点什么？</h2>
        </div>
        <div v-else ref="messageList" class="messages">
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
            :unanswered="unansweredIds.has(message.id)"
            :retryable="
              (message.role === 'assistant' || unansweredIds.has(message.id)) &&
              message.id === messages.at(-1)?.id &&
              message.status !== 'generating' &&
              !running
            "
            @copy="copy"
            @edit="refillQuestion(message)"
            @open-link="bridge.openExternal"
            @retry="act(() => store.send('', message.id))"
          />
        </div>
      </section>
      <div class="composer-area">
        <button
          v-if="messages.length && !followScroll"
          class="back-to-latest"
          type="button"
          aria-label="回到最新消息"
          title="回到最新消息"
          @click="scrollToLatest"
        >
          <ArrowDown :size="16" />
        </button>
        <div
          class="composer"
          :class="{ busy: running, editing: editHighlight }"
        >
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
      id="chat-menu"
      class="conversation-menu"
      role="menu"
      aria-label="聊天操作"
      :style="{
        top: `${menuAnchor.top}px`,
        left: `${menuAnchor.left}px`,
        width: `${MENU_SIZES[menu.kind].width}px`,
      }"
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
      </template>
      <template v-if="menuChat">
        <button type="button" role="menuitem" @click.stop="togglePin">
          <template v-if="pinTime(menuChat)"
            ><PinOff :size="14" />取消置顶</template
          >
          <template v-else><Pin :size="14" />置顶</template>
        </button>
        <button
          type="button"
          role="menuitem"
          class="danger"
          @click.stop="removeConversation(menuChat.id)"
        >
          <Trash2 :size="14" />{{ headerMenuOpen ? "删除聊天" : "删除会话" }}
        </button>
      </template>
    </div>
    <ProviderSettings
      v-if="modal === 'providers'"
      :store="store"
      :preview="bridge.mode === 'preview'"
      @close="modal = ''"
    />
    <AssistantManager
      v-if="modal === 'assistants'"
      :store="store"
      :initial-id="managerInitialId"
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
    >
      <ul v-if="confirmState.items?.length" class="confirm-items">
        <li v-for="title in confirmState.items" :key="title">{{ title }}</li>
      </ul>
    </ConfirmDialog>
    <div
      v-if="undoToast"
      :key="undoToast.serial"
      class="toast undo-toast"
      role="status"
    >
      <svg
        class="undo-ring"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <circle class="undo-ring-track" cx="8" cy="8" r="7" />
        <circle class="undo-ring-progress" cx="8" cy="8" r="7" />
      </svg>
      <span>已删除 {{ undoToast.ids.length }} 个聊天</span>
      <button type="button" class="undo-action" @click="undoDelete">
        撤销
      </button>
    </div>
    <div
      v-if="toast"
      class="toast"
      :class="{ 'above-undo': undoToast }"
      role="status"
    >
      <Check :size="15" />{{ toast }}
    </div>
  </div>
</template>
