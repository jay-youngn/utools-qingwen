<script setup lang="ts">
import { reactive, ref } from "vue";
import { Info, RotateCcw } from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import { defaultParameters, validateParameters } from "../domain";
import type { Parameters, Protocol } from "../types";
const props = defineProps<{ parameters: Parameters; protocol: Protocol }>();
const emit = defineEmits<{ close: []; save: [parameters: Parameters] }>();
const draft = reactive<Parameters>({ ...props.parameters });
const error = ref("");
const fields = [
  {
    key: "temperature",
    label: "模型温度",
    min: 0,
    max: 2,
    step: "any",
    initial: 1,
    tip: "数值越高越有变化，越低越聚焦。建议与 Top-P 只调整一项。",
  },
  {
    key: "topP",
    label: "Top-P",
    min: 0,
    max: 1,
    step: "any",
    initial: 1,
    tip: "控制候选词的概率范围。具体支持情况由模型决定。",
  },
  {
    key: "maxTokens",
    label: "最大 Token 数",
    min: props.protocol === "responses" ? 16 : 1,
    max: undefined,
    step: 1,
    initial: 2048,
    tip: "限制模型生成的 Token 数；部分模型会将推理 Token 计入此上限。",
  },
] as const;
function toggle(key: "temperature" | "topP" | "maxTokens", initial: number) {
  draft[key] = draft[key] === null ? initial : null;
}
function number(
  event: Event,
  key: "temperature" | "topP" | "maxTokens" | "historyLimit",
) {
  const input = event.target as HTMLInputElement;
  draft[key] =
    input.value === ""
      ? key === "historyLimit"
        ? null
        : NaN
      : input.valueAsNumber;
}
function save() {
  error.value = validateParameters(draft, props.protocol);
  if (!error.value) emit("save", { ...draft });
}
</script>

<template>
  <ModalShell
    title="聊天参数"
    subtitle="仅应用于当前聊天，从下一条消息开始生效。"
    @close="emit('close')"
  >
    <form @submit.prevent="save">
      <div v-for="field in fields" :key="field.key" class="parameter-row">
        <div class="parameter-title">
          <span>{{ field.label }}</span
          ><span
            class="help-icon"
            tabindex="0"
            :title="field.tip"
            :aria-label="field.tip"
            ><Info :size="15"
          /></span>
        </div>
        <span v-if="draft[field.key] === null" class="model-default"
          >模型默认</span
        >
        <input
          v-else
          class="parameter-number"
          :aria-label="field.label"
          type="number"
          :value="draft[field.key]"
          :min="field.min"
          :max="field.max"
          :step="field.step"
          required
          @input="number($event, field.key)"
        />
        <button
          type="button"
          class="switch"
          role="switch"
          :aria-checked="draft[field.key] !== null"
          :aria-label="`自定义${field.label}`"
          @click="toggle(field.key, field.initial)"
        >
          <span />
        </button>
      </div>
      <div class="parameter-row">
        <div class="parameter-title">
          <span>流式输出</span
          ><span
            class="help-icon"
            title="开启后会逐步显示回复，关闭后等待完整回复。"
            ><Info :size="15"
          /></span>
        </div>
        <span class="model-default">{{
          draft.stream ? "逐步显示回复" : "等待完整回复"
        }}</span
        ><button
          type="button"
          class="switch"
          role="switch"
          :aria-checked="draft.stream"
          aria-label="流式输出"
          @click="draft.stream = !draft.stream"
        >
          <span />
        </button>
      </div>
      <div class="history-parameter">
        <label
          >保留最近消息数<input
            :value="draft.historyLimit ?? ''"
            type="number"
            min="0"
            step="1"
            placeholder="不限制"
            @input="number($event, 'historyLimit')"
        /></label>
        <p>
          每条提问或回复各计 1 条；0
          表示不携带历史。系统提示词与本次输入始终保留，本地聊天记录不会被删除。
        </p>
      </div>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <footer class="form-footer">
        <button
          type="button"
          class="text-button"
          @click="Object.assign(draft, defaultParameters())"
        >
          <RotateCcw :size="14" />恢复默认</button
        ><button class="button primary" type="submit">保存参数</button>
      </footer>
    </form>
  </ModalShell>
</template>
