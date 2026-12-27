<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { Copy, Check, RotateCcw, AlertCircle } from "lucide-vue-next";
import { renderMarkdown } from "../markdown";
import type { Message } from "../types";
const props = defineProps<{
  message: Message;
  assistantName: string;
  retryable?: boolean;
  unanswered?: boolean;
}>();
const emit = defineEmits<{
  copy: [text: string];
  openLink: [url: string];
  retry: [];
}>();
// Streaming deltas arrive far faster than a frame; re-parsing + sanitizing the whole
// markdown on every delta stalls long replies. Coalesce to one render per 80ms and
// flush synchronously once the message reaches a terminal status.
const THROTTLE_MS = 80;
const rendered = ref(props.message.content);
let timer: ReturnType<typeof setTimeout> | undefined;
function flush() {
  clearTimeout(timer);
  timer = undefined;
  rendered.value = props.message.content;
}
watch(
  () => props.message.content,
  () => {
    if (props.message.status !== "generating" || props.message.content === "") {
      flush();
      return;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      rendered.value = props.message.content;
    }, THROTTLE_MS);
  },
);
watch(
  () => props.message.status,
  (status) => {
    if (status !== "generating") flush();
  },
);
const html = computed(() => renderMarkdown(rendered.value));
const copied = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let codeButton: HTMLElement | null = null;
let codeTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
  clearTimeout(timer);
  clearTimeout(copyTimer);
  clearTimeout(codeTimer);
});
const statuses = {
  incomplete: "输出已截断，可增加最大 Token 数后重试",
  refused: "模型拒绝了此请求",
  cancelled: "已停止生成",
  error: "生成失败",
};
function copy() {
  emit("copy", props.message.content);
  copied.value = true;
  clearTimeout(copyTimer);
  copyTimer = setTimeout(() => {
    copied.value = false;
  }, 1600);
}
function markCodeCopied(button: HTMLElement) {
  codeButton?.removeAttribute("data-copied");
  button.dataset.copied = "true";
  codeButton = button;
  clearTimeout(codeTimer);
  codeTimer = setTimeout(() => {
    button.removeAttribute("data-copied");
    if (codeButton === button) codeButton = null;
  }, 1600);
}
function contentClick(event: MouseEvent) {
  const target = event.target as HTMLElement;
  const button = target.closest<HTMLElement>("[data-copy-code]");
  if (button) {
    emit(
      "copy",
      button.closest(".code-block")?.querySelector("code")?.textContent || "",
    );
    markCodeCopied(button);
    return;
  }
  const link = target.closest("a");
  if (link) {
    event.preventDefault();
    const url = link.getAttribute("href");
    if (url) emit("openLink", url);
  }
}
</script>

<template>
  <article
    class="message"
    :class="message.role"
    :aria-label="message.role === 'user' ? '你的消息' : '助手回复'"
    :title="
      new Date(message.createdAt).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit',
      })
    "
  >
    <div class="message-body">
      <div v-if="message.role === 'user'" class="user-content">
        {{ message.content }}
      </div>
      <div v-else class="markdown" @click="contentClick" v-html="html" />
      <span
        v-if="message.status === 'generating'"
        class="generating"
        aria-label="正在生成"
        ><i /><i /><i
      /></span>
      <div v-if="unanswered" class="message-status" role="status">
        <AlertCircle :size="14" /><span
          >尚未收到回复<small
            >另一设备可能仍在生成；手动重试可能重复请求并产生额外费用。</small
          ></span
        >
      </div>
      <div
        v-if="message.status !== 'completed' && message.status !== 'generating'"
        class="message-status"
        :class="{ failed: message.status === 'error' }"
      >
        <AlertCircle :size="14" /><span
          >{{ message.error || statuses[message.status]
          }}<small v-if="message.reason">{{ message.reason }}</small></span
        >
      </div>
      <div
        v-if="
          (message.role === 'assistant' || unanswered) &&
          message.status !== 'generating' &&
          (message.content || retryable)
        "
        class="message-actions"
      >
        <button
          v-if="message.role === 'assistant' && message.content"
          class="text-button"
          aria-label="复制回复"
          @click="copy"
        >
          <Check v-if="copied" :size="12" /><Copy v-else :size="12" />{{
            copied ? "已复制" : "复制"
          }}</button
        ><button v-if="retryable" class="text-button" @click="emit('retry')">
          <RotateCcw :size="12" />{{ unanswered ? "重试回复" : "重新生成" }}
        </button>
      </div>
    </div>
  </article>
</template>
