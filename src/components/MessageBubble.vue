<script setup lang="ts">
import { computed, ref } from "vue";
import { Copy, Check, RotateCcw, AlertCircle, Sparkles } from "lucide-vue-next";
import { renderMarkdown } from "../markdown";
import type { Message } from "../types";
const props = defineProps<{
  message: Message;
  assistantName: string;
  retryable?: boolean;
}>();
const emit = defineEmits<{
  copy: [text: string];
  openLink: [url: string];
  retry: [];
}>();
const html = computed(() => renderMarkdown(props.message.content));
const copied = ref(false);
const statuses = {
  incomplete: "输出已截断，可增加最大 Token 数后重试",
  refused: "模型拒绝了此请求",
  cancelled: "已停止生成",
  error: "生成失败",
};
function copy() {
  emit("copy", props.message.content);
  copied.value = true;
  setTimeout(() => {
    copied.value = false;
  }, 1600);
}
function contentClick(event: MouseEvent) {
  const target = event.target as HTMLElement;
  const button = target.closest("[data-copy-code]");
  if (button) {
    emit(
      "copy",
      button.closest(".code-block")?.querySelector("code")?.textContent || "",
    );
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
  >
    <div v-if="message.role === 'assistant'" class="message-avatar">
      <Sparkles :size="17" />
    </div>
    <div class="message-body">
      <div class="message-author">
        {{ message.role === "user" ? "你" : assistantName
        }}<span>{{
          new Date(message.createdAt).toLocaleTimeString("zh-CN", {
            hour: "2-digit",
            minute: "2-digit",
          })
        }}</span>
      </div>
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
      <div v-if="message.status !== 'generating'" class="message-actions">
        <button
          v-if="message.content"
          class="text-button"
          :aria-label="message.role === 'user' ? '复制提问' : '复制回复'"
          @click="copy"
        >
          <Check v-if="copied" :size="13" /><Copy v-else :size="13" />{{
            copied ? "已复制" : "复制"
          }}</button
        ><button v-if="retryable" class="text-button" @click="emit('retry')">
          <RotateCcw :size="13" />重试
        </button>
      </div>
    </div>
  </article>
</template>
