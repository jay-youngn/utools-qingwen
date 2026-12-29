<script setup lang="ts">
import { computed, nextTick, reactive, ref } from "vue";
import { ChevronDown, Plus, Trash2 } from "lucide-vue-next";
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

const props = defineProps<{ store: ChatStore; initialId?: string }>();
const emit = defineEmits<{ close: [] }>();

const form = reactive<Assistant & { parameters: Parameters; avatar: string }>({
  id: "",
  name: "",
  systemPrompt: "",
  providerId: "",
  modelId: "",
  parameters: defaultParameters(),
  avatar: assistantAvatar(),
  createdAt: 0,
});
const selectedId = ref("");
const previousId = ref("");
const isNew = ref(false);
const savedSnapshot = ref("");
const dirty = computed(() => JSON.stringify(form) !== savedSnapshot.value);
const error = ref("");
const paramsOpen = ref(false);
const paramsPanel = ref<HTMLElement>();
const avatarButton = ref<HTMLElement>();
const avatarPickerOpen = ref(false);
const currentAvatar = computed(() => assistantAvatar(form));
const pendingAction = ref<(() => void) | null>(null);
const confirmingDiscard = ref(false);
const confirmingDelete = ref(false);
const chatCount = ref(0);

function snapshotOf(value: typeof form) {
  return JSON.stringify(value);
}
function load(id: string) {
  const source =
    props.store.state.assistants.find((item) => item.id === id) ??
    props.store.state.assistants[0];
  if (!source) return;
  Object.assign(form, {
    ...JSON.parse(JSON.stringify(source)),
    parameters: assistantParameters(source),
    avatar: assistantAvatar(source),
  });
  selectedId.value = source.id;
  isNew.value = false;
  paramsOpen.value = false;
  error.value = "";
  savedSnapshot.value = snapshotOf(form);
}
function beginNew() {
  previousId.value = selectedId.value || previousId.value;
  Object.assign(form, {
    id: makeId(),
    name: "",
    systemPrompt: "你是一个乐于助人的 AI 助手。",
    providerId: "",
    modelId: "",
    parameters: defaultParameters(),
    avatar: assistantAvatar(),
    createdAt: Date.now(),
  });
  selectedId.value = "";
  isNew.value = true;
  paramsOpen.value = false;
  error.value = "";
  savedSnapshot.value = snapshotOf(form);
}
const fallbackId = () =>
  props.store.state.assistantId || props.store.state.assistants[0]?.id || "";
load(props.initialId || fallbackId());

function requestDiscard(action: () => void) {
  if (!dirty.value) {
    action();
    return;
  }
  pendingAction.value = action;
  confirmingDiscard.value = true;
}
function confirmDiscard() {
  confirmingDiscard.value = false;
  const action = pendingAction.value;
  pendingAction.value = null;
  action?.();
}
function cancelDiscard() {
  confirmingDiscard.value = false;
  pendingAction.value = null;
}
function selectItem(id: string) {
  if (!isNew.value && id === selectedId.value) return;
  requestDiscard(() => load(id));
}
function startNew() {
  if (isNew.value && !dirty.value) return;
  requestDiscard(beginNew);
}
function cancel() {
  if (isNew.value) load(previousId.value || fallbackId());
  else load(selectedId.value);
}
function save() {
  try {
    const id = form.id;
    const wasNew = isNew.value;
    props.store.saveAssistant(form);
    if (wasNew) props.store.selectAssistant(id);
    load(id);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
function remove() {
  if (isNew.value) return;
  chatCount.value = props.store.state.conversations.filter(
    (chat) => chat.assistantId === form.id,
  ).length;
  confirmingDelete.value = true;
}
function removeConfirmed() {
  confirmingDelete.value = false;
  try {
    props.store.removeAssistant(form.id);
  } catch (e) {
    error.value = (e as Error).message;
    return;
  }
  load(fallbackId());
}
function requestClose() {
  if (!dirty.value) {
    emit("close");
    return;
  }
  pendingAction.value = () => emit("close");
  confirmingDiscard.value = true;
}
function toggleParams() {
  paramsOpen.value = !paramsOpen.value;
  if (!paramsOpen.value) return;
  // The manager scrolls; keep the expanded fields in view on short windows.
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
function selectModel(event: Event) {
  [form.providerId, form.modelId] = parseModelValue(
    (event.target as HTMLSelectElement).value,
  );
}
</script>

<template>
  <ModalShell
    title="管理助手"
    subtitle="改名、换头像、默认模型、系统提示词与参数都在这里完成；不影响已有聊天记录。"
    size="manager"
    @close="requestClose"
  >
    <div class="assistant-manager">
      <aside class="manager-side">
        <div class="manager-list" role="group" aria-label="助手列表">
          <button
            v-for="item in store.state.assistants"
            :key="item.id"
            type="button"
            class="manager-item"
            :class="{ selected: !isNew && item.id === selectedId }"
            :aria-current="
              !isNew && item.id === selectedId ? 'true' : undefined
            "
            @click="selectItem(item.id)"
          >
            <span class="emoji">{{ assistantAvatar(item) }}</span>
            <span class="manager-item-name">{{ item.name }}</span>
          </button>
        </div>
        <button type="button" class="manager-new" @click="startNew">
          <Plus :size="14" />新建助手
        </button>
        <p class="manager-hint">
          列表中顺序即下拉列表顺序；<br />仅剩一个助手时不可删除。
        </p>
      </aside>
      <section class="manager-editor">
        <form id="assistant-form" class="stack-form" @submit.prevent="save">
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
              <p>
                新建聊天时作为初始参数，已有聊天不受影响；聊天内仍可单独调整。
              </p>
              <ParameterFields
                :parameters="form.parameters"
                :protocol="parameterProtocol"
              />
            </div>
          </div>
          <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
        </form>
      </section>
    </div>
    <template #footer>
      <div class="form-footer manager-footer">
        <button
          v-if="!isNew"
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
        <button type="button" class="button" @click="cancel">取消</button>
        <button type="submit" form="assistant-form" class="button primary">
          保存
        </button>
      </div>
    </template>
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
    v-if="confirmingDiscard"
    title="放弃未保存的修改？"
    message="当前助手有未保存的修改，继续操作将丢失这些修改。"
    confirm-label="放弃修改"
    @close="cancelDiscard"
    @confirm="confirmDiscard"
  />
  <ConfirmDialog
    v-if="confirmingDelete"
    title="删除助手"
    :message="`删除助手“${form.name}”及其 ${chatCount} 个聊天？此操作无法撤销。`"
    @close="confirmingDelete = false"
    @confirm="removeConfirmed"
  />
</template>
