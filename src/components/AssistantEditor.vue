<script setup lang="ts">
import { computed, nextTick, reactive, ref } from "vue";
import { ChevronDown, Trash2 } from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import ParameterFields from "./ParameterFields.vue";
import AvatarPicker from "./AvatarPicker.vue";
import type { Assistant, Parameters, Protocol } from "../types";
import type { ChatStore } from "../store";
import {
  assistantAvatar,
  assistantParameters,
  defaultParameters,
  makeId,
  modelValue,
  parseModelValue,
} from "../domain";
const props = defineProps<{ store: ChatStore; assistant?: Assistant }>();
const emit = defineEmits<{ close: [] }>();
const form = reactive<Assistant & { parameters: Parameters; avatar: string }>(
  props.assistant
    ? {
        ...JSON.parse(JSON.stringify(props.assistant)),
        parameters: assistantParameters(props.assistant),
        avatar: assistantAvatar(props.assistant),
      }
    : {
        id: makeId(),
        name: "",
        systemPrompt: "你是一个乐于助人的 AI 助手。",
        providerId: "",
        modelId: "",
        parameters: defaultParameters(),
        avatar: assistantAvatar(),
        createdAt: Date.now(),
      },
);
const paramsOpen = ref(false);
const paramsPanel = ref<HTMLElement>();
const avatarButton = ref<HTMLElement>();
const avatarPickerOpen = ref(false);
const currentAvatar = computed(() => assistantAvatar(form));
function toggleParams() {
  paramsOpen.value = !paramsOpen.value;
  if (!paramsOpen.value) return;
  // The editor modal scrolls; keep the expanded fields in view on short windows.
  nextTick(() => paramsPanel.value?.scrollIntoView?.({ block: "start" }));
}
const parameterProtocol = computed<Protocol>(
  () =>
    props.store.state.providers.find((item) => item.id === form.providerId)
      ?.protocol ?? "responses",
);
const parameterSummary = computed(() => {
  const p = form.parameters;
  const parts = [p.stream ? "流式输出" : "完整输出"];
  parts.push(
    p.historyLimit === 0
      ? "不携带历史"
      : p.historyLimit
        ? `最近 ${p.historyLimit} 条历史`
        : "保留全部上下文",
  );
  const custom = [
    p.temperature !== null ? `温度 ${p.temperature}` : "",
    p.topP !== null ? `Top-P ${p.topP}` : "",
    p.maxTokens !== null ? `最大 ${p.maxTokens} Token` : "",
  ].filter(Boolean);
  if (custom.length) parts.push(custom.join("、"));
  return parts.join(" · ");
});
const error = ref("");
const confirming = ref(false);
const chatCount = ref(0);
function save() {
  try {
    props.store.saveAssistant(form);
    if (!props.assistant) props.store.selectAssistant(form.id);
    emit("close");
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function remove() {
  chatCount.value = props.store.state.conversations.filter(
    (chat) => chat.assistantId === form.id,
  ).length;
  confirming.value = true;
}
function removeConfirmed() {
  confirming.value = false;
  try {
    props.store.removeAssistant(form.id);
    emit("close");
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function selectModel(event: Event) {
  [form.providerId, form.modelId] = parseModelValue(
    (event.target as HTMLSelectElement).value,
  );
}
</script>

<template>
  <ModalShell
    :title="assistant ? '编辑助手' : '新建助手'"
    subtitle="给助手一个角色，让回答更符合你的期待。"
    @close="emit('close')"
  >
    <form class="stack-form" @submit.prevent="save">
      <div class="stack-form-label">
        <label for="assistant-name">助手名称</label>
        <div class="avatar-name-field">
          <button
            ref="avatarButton"
            type="button"
            class="avatar-trigger"
            :aria-label="`选择助手头像，当前 ${currentAvatar}`"
            aria-haspopup="dialog"
            :aria-expanded="avatarPickerOpen"
            title="选择头像"
            @click="avatarPickerOpen = !avatarPickerOpen"
          >
            <span class="emoji">{{ currentAvatar }}</span>
          </button>
          <span class="avatar-divider" aria-hidden="true" />
          <input
            id="assistant-name"
            v-model="form.name"
            placeholder="例如：写作搭档、代码助手"
            required
            maxlength="60"
          />
        </div>
      </div>
      <label
        >默认模型<select
          :value="
            form.providerId ? modelValue(form.providerId, form.modelId) : ''
          "
          @change="selectModel"
        >
          <option value="">暂不设置，在聊天中选择</option>
          <optgroup
            v-for="provider in store.state.providers"
            :key="provider.id"
            :label="provider.name"
          >
            <option
              v-for="model in provider.models"
              :key="model.id"
              :value="modelValue(provider.id, model.id)"
            >
              {{ model.name }}
            </option>
          </optgroup>
        </select></label
      >
      <label
        >系统提示词<textarea
          v-model="form.systemPrompt"
          rows="7"
          placeholder="描述助手的角色、工作方式和回答要求……"
        /><small
          >创建聊天时保存提示词快照。修改这里，仅对之后新建的聊天生效。</small
        ></label
      >
      <div ref="paramsPanel" class="default-parameters">
        <button
          type="button"
          class="default-parameters-toggle"
          :aria-expanded="paramsOpen"
          @click="toggleParams"
        >
          <span>默认模型参数</span>
          <small>{{ parameterSummary }}</small>
          <ChevronDown :size="15" />
        </button>
        <div v-if="paramsOpen" class="default-parameters-body">
          <p>新建聊天时作为初始参数，已有聊天不受影响；聊天内仍可单独调整。</p>
          <ParameterFields
            :parameters="form.parameters"
            :protocol="parameterProtocol"
          />
        </div>
      </div>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <footer class="form-footer">
        <button
          v-if="assistant"
          type="button"
          class="text-button danger"
          :disabled="store.state.assistants.length <= 1"
          :title="
            store.state.assistants.length <= 1
              ? '至少保留一个助手，无法删除'
              : undefined
          "
          @click="remove"
        >
          <Trash2 :size="15" />删除助手
        </button>
        <button class="button primary" type="submit">保存助手</button>
      </footer>
    </form>
    <template #overlay>
      <AvatarPicker
        v-if="avatarPickerOpen"
        :anchor="avatarButton"
        :current="currentAvatar"
        @select="
          form.avatar = $event;
          avatarPickerOpen = false;
        "
        @close="avatarPickerOpen = false"
      />
    </template>
  </ModalShell>
  <ConfirmDialog
    v-if="confirming"
    title="删除助手"
    :message="`删除助手“${form.name}”及其 ${chatCount} 个聊天？此操作无法撤销。`"
    @close="confirming = false"
    @confirm="removeConfirmed"
  />
</template>
