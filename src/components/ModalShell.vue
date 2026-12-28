<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { X } from "lucide-vue-next";
const props = defineProps<{
  title: string;
  subtitle?: string;
  size?: "default" | "wide" | "manager";
  initialFocus?: string;
}>();
const emit = defineEmits<{ close: [] }>();
const root = ref<HTMLElement>();
const panel = ref<HTMLElement>();
let previousFocus: HTMLElement | null = null;
function keydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
  if (event.key !== "Tab") return;
  const elements = [
    ...(root.value?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex="0"]',
    ) || []),
  ].filter((item) => !item.hidden && item.getAttribute("type") !== "hidden");
  const first = elements[0],
    last = elements.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last?.focus();
  }
  if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first?.focus();
  }
}
onMounted(async () => {
  previousFocus = document.activeElement as HTMLElement;
  await nextTick();
  const content = panel.value?.querySelector(".modal-content");
  const preferred = props.initialFocus
    ? panel.value?.querySelector<HTMLElement>(props.initialFocus)
    : null;
  const focusTarget =
    preferred ??
    content?.querySelector<HTMLElement>(
      "input:not([disabled]), textarea:not([disabled]), select:not([disabled])",
    ) ??
    content?.querySelector<HTMLElement>("button:not([disabled])") ??
    panel.value?.querySelector<HTMLElement>("button");
  focusTarget?.focus();
});
onBeforeUnmount(() => previousFocus?.focus());
</script>

<template>
  <div
    ref="root"
    class="modal-backdrop"
    @mousedown.self="emit('close')"
    @keydown="keydown"
  >
    <section
      ref="panel"
      class="modal"
      :class="size && size !== 'default' ? size : undefined"
      role="dialog"
      aria-modal="true"
      :aria-label="title"
    >
      <header class="modal-header">
        <div>
          <h2>{{ title }}</h2>
          <p v-if="subtitle">{{ subtitle }}</p>
        </div>
        <button class="icon-button" aria-label="关闭" @click="emit('close')">
          <X :size="19" />
        </button>
      </header>
      <div class="modal-content"><slot /></div>
      <footer v-if="$slots.footer" class="modal-footer">
        <slot name="footer" />
      </footer>
    </section>
    <slot name="overlay" />
  </div>
</template>
