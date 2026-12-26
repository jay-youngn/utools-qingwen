<script setup lang="ts">
import { Info } from "lucide-vue-next";
import type { Parameters, Protocol } from "../types";
const props = defineProps<{ parameters: Parameters; protocol: Protocol }>();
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
    min: 1,
    max: undefined,
    step: 1,
    initial: 2048,
    tip: "限制模型生成的 Token 数；部分模型会将推理 Token 计入此上限。",
  },
] as const;
function toggle(key: "temperature" | "topP" | "maxTokens", initial: number) {
  props.parameters[key] = props.parameters[key] === null ? initial : null;
}
function number(
  event: Event,
  key: "temperature" | "topP" | "maxTokens" | "historyLimit",
) {
  const input = event.target as HTMLInputElement;
  props.parameters[key] =
    input.value === ""
      ? key === "historyLimit"
        ? null
        : NaN
      : input.valueAsNumber;
}
</script>

<template>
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
    <span v-if="parameters[field.key] === null" class="model-default"
      >模型默认</span
    >
    <input
      v-else
      class="parameter-number"
      :aria-label="field.label"
      type="number"
      :value="parameters[field.key]"
      :min="
        field.key === 'maxTokens' && protocol === 'responses' ? 16 : field.min
      "
      :max="field.max"
      :step="field.step"
      required
      @input="number($event, field.key)"
    />
    <button
      type="button"
      class="switch"
      role="switch"
      :aria-checked="parameters[field.key] !== null"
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
      parameters.stream ? "逐步显示回复" : "等待完整回复"
    }}</span
    ><button
      type="button"
      class="switch"
      role="switch"
      :aria-checked="parameters.stream"
      aria-label="流式输出"
      @click="parameters.stream = !parameters.stream"
    >
      <span />
    </button>
  </div>
  <div class="history-parameter">
    <label
      >保留最近消息数<input
        :value="parameters.historyLimit ?? ''"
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
</template>
