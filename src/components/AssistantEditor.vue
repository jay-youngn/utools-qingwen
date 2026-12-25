<script setup lang="ts">
import { reactive, ref } from "vue";
import { Trash2 } from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import type { Assistant } from "../types";
import type { ChatStore } from "../store";
import { makeId, modelValue, parseModelValue } from "../domain";
const props = defineProps<{ store: ChatStore; assistant?: Assistant }>();
const emit = defineEmits<{ close: [] }>();
const form = reactive<Assistant>(
  props.assistant
    ? JSON.parse(JSON.stringify(props.assistant))
    : {
        id: makeId(),
        name: "",
        systemPrompt: "你是一个乐于助人的 AI 助手。",
        providerId: "",
        modelId: "",
        createdAt: Date.now(),
      },
);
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
      <label
        >助手名称<input
          v-model="form.name"
          placeholder="例如：写作搭档、代码助手"
          required
          maxlength="60"
      /></label>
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
  </ModalShell>
  <ConfirmDialog
    v-if="confirming"
    title="删除助手"
    :message="`删除助手“${form.name}”及其 ${chatCount} 个聊天？此操作无法撤销。`"
    @close="confirming = false"
    @confirm="removeConfirmed"
  />
</template>
