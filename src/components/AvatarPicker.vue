<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { Search, X } from "lucide-vue-next";
import { DEFAULT_AVATAR } from "../domain";
import {
  EMOJI_CATEGORIES,
  recentAvatars,
  rememberAvatar,
  searchEmoji,
} from "../emoji";

const props = defineProps<{ anchor?: HTMLElement; current: string }>();
const emit = defineEmits<{ select: [char: string]; close: [] }>();

const PICKER_WIDTH = 320;
const PICKER_HEIGHT = 296;
const pickerEl = ref<HTMLElement>();
const searchInput = ref<HTMLInputElement>();
const position = ref({ top: "0px", left: "0px" });
const query = ref("");
const categoryId = ref(EMOJI_CATEGORIES[0].id);
const recent = ref(recentAvatars());
const category = computed(() =>
  EMOJI_CATEGORIES.find((item) => item.id === categoryId.value)!,
);
const items = computed(() =>
  query.value.trim() ? searchEmoji(query.value) : category.value.items,
);
const gridLabel = computed(() =>
  query.value.trim()
    ? `搜索结果 · ${items.value.length}`
    : category.value.label,
);
function place() {
  const rect = props.anchor?.getBoundingClientRect();
  if (!rect) return;
  const below = rect.bottom + 6;
  const top =
    below + PICKER_HEIGHT > window.innerHeight
      ? Math.max(8, rect.top - PICKER_HEIGHT - 6)
      : below;
  position.value = {
    top: `${top}px`,
    left: `${Math.max(8, Math.min(rect.left, window.innerWidth - PICKER_WIDTH - 8))}px`,
  };
}
function onPointerDown(event: Event) {
  const target = event.target as Node | null;
  if (!target) return;
  if (pickerEl.value?.contains(target) || props.anchor?.contains(target))
    return;
  emit("close");
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    // Stop the modal's own Escape handler from closing the whole editor.
    event.preventDefault();
    event.stopPropagation();
    emit("close");
    return;
  }
  if (event.key !== "Tab") return;
  const items = [
    ...(pickerEl.value?.querySelectorAll<HTMLElement>(
      "button:not([disabled]), input:not([disabled])",
    ) || []),
  ];
  if (!items.length) return;
  // Keep the focus inside the picker so it behaves as the modal it declares.
  event.preventDefault();
  event.stopPropagation();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.shiftKey
    ? index <= 0
      ? items.length - 1
      : index - 1
    : index < 0
      ? 0
      : (index + 1) % items.length;
  items[next]?.focus();
}
function onScroll(event: Event) {
  if (pickerEl.value?.contains(event.target as Node)) return;
  emit("close");
}
function choose(char: string) {
  rememberAvatar(char);
  emit("select", char);
  emit("close");
}
function clear() {
  emit("select", DEFAULT_AVATAR);
  emit("close");
}
onMounted(() => {
  place();
  nextTick(() => searchInput.value?.focus());
  document.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("keydown", onKeydown, true);
  window.addEventListener("scroll", onScroll, true);
  window.addEventListener("resize", onScroll);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown, true);
  window.removeEventListener("keydown", onKeydown, true);
  window.removeEventListener("scroll", onScroll, true);
  window.removeEventListener("resize", onScroll);
  props.anchor?.focus();
});
</script>

<template>
  <div
    ref="pickerEl"
    class="avatar-picker"
    :style="position"
    role="dialog"
    aria-modal="true"
    aria-label="选择头像"
  >
    <div class="avatar-picker-head">
      <strong>选择头像</strong>
      <button type="button" class="text-button" @click="clear">清除</button>
      <button
        type="button"
        class="icon-button avatar-picker-close"
        aria-label="关闭头像选择"
        @click="emit('close')"
      >
        <X :size="14" />
      </button>
    </div>
    <div class="avatar-tabs" role="group" aria-label="表情分类">
      <button
        v-for="item in EMOJI_CATEGORIES"
        :key="item.id"
        type="button"
        class="avatar-tab"
        :class="{ active: item.id === categoryId }"
        :aria-pressed="item.id === categoryId"
        :aria-label="item.label"
        :title="item.label"
        @click="
          categoryId = item.id;
          query = '';
        "
      >
        {{ item.icon }}
      </button>
    </div>
    <div class="avatar-search">
      <Search :size="14" aria-hidden="true" />
      <input
        ref="searchInput"
        v-model="query"
        type="search"
        placeholder="搜索表情"
        aria-label="搜索表情"
        spellcheck="false"
      />
    </div>
    <template v-if="recent.length && !query.trim()">
      <span class="avatar-picker-label">最近使用</span>
      <div class="avatar-recent">
        <button
          v-for="(char, index) in recent"
          :key="`${char}-${index}`"
          type="button"
          class="avatar-cell"
          :class="{ selected: char === current }"
          :aria-label="`最近使用 ${char}`"
          @click="choose(char)"
        >
          {{ char }}
        </button>
      </div>
    </template>
    <span class="avatar-picker-label">{{ gridLabel }}</span>
    <div class="avatar-grid">
      <button
        v-for="item in items"
        :key="item.char"
        type="button"
        class="avatar-cell"
        :class="{ selected: item.char === current }"
        :aria-label="item.name"
        :title="item.name"
        @click="choose(item.char)"
      >
        {{ item.char }}
      </button>
      <p v-if="!items.length" class="avatar-empty">没有匹配的表情</p>
    </div>
  </div>
</template>
