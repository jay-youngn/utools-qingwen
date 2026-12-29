<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from "vue";
import { Check, ChevronDown } from "lucide-vue-next";
import { assistantAvatar } from "../domain";
import type { Assistant, Provider } from "../types";

const props = defineProps<{
  assistants: Assistant[];
  selectedId: string;
  providers: Provider[];
}>();
const emit = defineEmits<{ select: [id: string] }>();

const POP_MIN_WIDTH = 260;
const POP_PADDING = 6;
const ITEM_HEIGHT = 48;
const ITEM_GAP = 2;
const POP_MAX_HEIGHT = 320;

const rootEl = ref<HTMLElement>();
const triggerEl = ref<HTMLElement>();
const popEl = ref<HTMLElement>();
const open = ref(false);
const activeIndex = ref(0);
const position = ref({ top: "0px", left: "0px", width: "0px" });

const current = computed(() =>
  props.assistants.find((item) => item.id === props.selectedId),
);
function optionId(index: number) {
  return `assistant-option-${index}`;
}
function summary(item: Assistant) {
  const provider = props.providers.find((p) => p.id === item.providerId);
  return provider?.models.find((m) => m.id === item.modelId)?.name || "";
}
function place() {
  const rect = triggerEl.value?.getBoundingClientRect();
  if (!rect) return;
  const count = props.assistants.length;
  const contentHeight =
    POP_PADDING * 2 + count * ITEM_HEIGHT + Math.max(0, count - 1) * ITEM_GAP;
  const height = Math.min(contentHeight, POP_MAX_HEIGHT);
  const below = rect.bottom + 8;
  const above = rect.top - 8 - height;
  const top =
    below + height > window.innerHeight && above >= 8
      ? above
      : Math.max(8, Math.min(below, window.innerHeight - height - 8));
  const width = Math.min(
    Math.max(rect.width, POP_MIN_WIDTH),
    Math.max(0, window.innerWidth - 16),
  );
  position.value = {
    top: `${top}px`,
    left: `${Math.max(
      8,
      Math.min(rect.left, window.innerWidth - width - 8),
    )}px`,
    width: `${width}px`,
  };
}
function scrollActiveIntoView() {
  nextTick(() =>
    popEl.value
      ?.querySelector<HTMLElement>(`#${optionId(activeIndex.value)}`)
      ?.scrollIntoView?.({ block: "nearest" }),
  );
}
function openPop() {
  if (!props.assistants.length) return;
  const selected = props.assistants.findIndex(
    (item) => item.id === props.selectedId,
  );
  activeIndex.value = selected >= 0 ? selected : 0;
  open.value = true;
  nextTick(() => {
    place();
    scrollActiveIntoView();
  });
}
function closePop(restoreFocus = false) {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) nextTick(() => triggerEl.value?.focus());
}
function toggle() {
  if (open.value) closePop();
  else openPop();
}
function choose(id: string) {
  closePop(true);
  if (id === props.selectedId) return;
  emit("select", id);
}
function move(delta: number) {
  const count = props.assistants.length;
  if (!count) return;
  activeIndex.value = (activeIndex.value + delta + count) % count;
  scrollActiveIntoView();
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (!open.value) openPop();
    else move(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    if (!open.value) openPop();
    else move(-1);
    return;
  }
  if (event.key === "Home" && open.value) {
    event.preventDefault();
    activeIndex.value = 0;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "End" && open.value) {
    event.preventDefault();
    activeIndex.value = props.assistants.length - 1;
    scrollActiveIntoView();
    return;
  }
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    if (!open.value) {
      openPop();
      return;
    }
    const item = props.assistants[activeIndex.value];
    if (item) choose(item.id);
    return;
  }
  if (event.key === "Tab") closePop();
}
function onWindowKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape" || !open.value) return;
  event.preventDefault();
  event.stopPropagation();
  closePop(true);
}
function onPointerDown(event: Event) {
  if (!open.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (rootEl.value?.contains(target) || popEl.value?.contains(target)) return;
  closePop();
}
function onScroll(event: Event) {
  if (!open.value) return;
  if (popEl.value?.contains(event.target as Node)) return;
  closePop();
}
function onResize() {
  closePop();
}
watch(
  () => props.assistants.length,
  (count) => {
    if (!count) closePop();
  },
);
onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("keydown", onWindowKeydown, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onResize);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown, true);
  window.removeEventListener("keydown", onWindowKeydown, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", onResize);
});
</script>

<template>
  <div ref="rootEl" class="assistant-selector">
    <button
      ref="triggerEl"
      type="button"
      class="assistant-trigger"
      role="combobox"
      aria-controls="assistant-listbox"
      :aria-label="`切换助手，当前 ${current?.name || ''}`"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :aria-activedescendant="open ? optionId(activeIndex) : undefined"
      @click="toggle"
      @keydown="onKeydown"
    >
      <span class="assistant-trigger-avatar emoji">{{
        assistantAvatar(current)
      }}</span>
      <span class="assistant-trigger-name">{{
        current?.name || "选择助手"
      }}</span>
      <ChevronDown :size="16" />
    </button>
    <div
      v-if="open"
      ref="popEl"
      id="assistant-listbox"
      class="assistant-pop"
      role="listbox"
      aria-label="选择助手"
      :style="position"
    >
      <button
        v-for="(item, index) in assistants"
        :id="optionId(index)"
        :key="item.id"
        type="button"
        role="option"
        class="assistant-option"
        :class="{
          selected: item.id === selectedId,
          active: index === activeIndex,
        }"
        :aria-selected="item.id === selectedId"
        tabindex="-1"
        @click="choose(item.id)"
        @mouseenter="activeIndex = index"
      >
        <span class="assistant-option-avatar emoji">{{
          assistantAvatar(item)
        }}</span>
        <span class="assistant-option-text">
          <span class="assistant-option-name">{{ item.name }}</span>
          <span v-if="summary(item)" class="assistant-option-summary">{{
            summary(item)
          }}</span>
        </span>
        <Check v-if="item.id === selectedId" :size="16" />
      </button>
    </div>
  </div>
</template>
