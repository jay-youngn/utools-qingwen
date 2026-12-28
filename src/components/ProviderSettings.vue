<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  Plus,
  Server,
  Trash2,
  KeyRound,
  Check,
  Eye,
  EyeOff,
  Activity,
  AlertCircle,
} from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import ConfirmDialog from "./ConfirmDialog.vue";
import type { ChatStore } from "../store";
import type { Provider } from "../types";
import { makeId, modelValue, parseModelValue } from "../domain";
const props = defineProps<{ store: ChatStore; preview: boolean }>();
const emit = defineEmits<{ close: [] }>();
const fresh = (): Provider => ({
  id: makeId(),
  name: "",
  baseUrl: "",
  protocol: "responses",
  models: [{ id: "", name: "" }],
  tokenField: "max_completion_tokens",
  hasApiKey: false,
  keyMissing: false,
});
const form = reactive<Provider>(fresh());
const key = ref(""),
  error = ref(""),
  saved = ref(false),
  savedNote = ref(""),
  showKey = ref(false),
  confirming = ref(false),
  clearKey = ref(false);
const testing = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);
let testRun = 0;
function resetTest() {
  testRun++;
  testing.value = false;
  testResult.value = null;
}
watch(
  () => [
    form.id,
    form.baseUrl,
    form.protocol,
    form.tokenField,
    form.models,
    key.value,
    clearKey.value,
  ],
  resetTest,
  { deep: true, flush: "sync" },
);
const references = ref({ assistants: 0, conversations: 0 });
const replacement = ref("");
const referenceCount = computed(
  () => references.value.assistants + references.value.conversations,
);
const alternatives = computed(() =>
  props.store.state.providers
    .filter((provider) => provider.id !== form.id)
    .flatMap((provider) =>
      provider.models.map((model) => ({
        value: modelValue(provider.id, model.id),
        label: `${provider.name} / ${model.name}`,
      })),
    ),
);
const deleteMessage = computed(() => {
  const { assistants, conversations } = references.value;
  if (!referenceCount.value) return `删除供应商“${form.name}”及其 API Key？`;
  const parts: string[] = [];
  if (assistants) parts.push(`${assistants} 个助手`);
  if (conversations) parts.push(`${conversations} 个聊天`);
  return `供应商“${form.name}”正被 ${parts.join("和 ")} 使用。删除后这些引用会按下方选择处理：`;
});
function edit(provider?: Provider) {
  Object.assign(form, {
    ...fresh(),
    ...(provider ? JSON.parse(JSON.stringify(provider)) : {}),
  });
  key.value = "";
  error.value = "";
  saved.value = false;
  savedNote.value = "";
  showKey.value = false;
  clearKey.value = false;
  resetTest();
}
async function testConnection() {
  if (testing.value) return;
  const run = ++testRun;
  error.value = "";
  saved.value = false;
  testResult.value = null;
  const model = form.models.map((item) => item.id.trim()).find(Boolean) || "";
  if (!model) {
    error.value = "请先填写至少一个模型 ID 再测试连接";
    return;
  }
  if (!form.baseUrl.trim()) {
    error.value = "请先填写 API 根地址再测试连接";
    return;
  }
  testing.value = true;
  const result = await props.store.testConnection(
    JSON.parse(JSON.stringify(form)),
    clearKey.value ? "" : key.value || undefined,
    model,
  );
  if (run !== testRun) return;
  testing.value = false;
  testResult.value = result;
}
function activeProvider() {
  const preferredId =
    props.store.conversation()?.providerId ||
    props.store.assistant()?.providerId ||
    "";
  return (
    props.store.state.providers.find((item) => item.id === preferredId) ??
    props.store.state.providers[0]
  );
}
const initial = activeProvider();
if (initial) edit(initial);
function save() {
  try {
    const { provider: updated, remapped } = props.store.saveProvider(
      form,
      clearKey.value ? "" : key.value || undefined,
    );
    edit(updated);
    saved.value = true;
    savedNote.value = remapped
      ? `已保存，${remapped} 个引用改用 ${updated.models[0]!.name}`
      : "";
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    saved.value = false;
  }
}
function remove() {
  references.value = {
    assistants: props.store.state.assistants.filter(
      (item) => item.providerId === form.id,
    ).length,
    conversations: props.store.state.conversations.filter(
      (item) => item.providerId === form.id,
    ).length,
  };
  replacement.value = "";
  confirming.value = true;
}
function removeConfirmed() {
  confirming.value = false;
  try {
    const target = replacement.value
      ? (() => {
          const [providerId, modelId] = parseModelValue(replacement.value);
          return { providerId, modelId };
        })()
      : undefined;
    props.store.removeProvider(form.id, target);
    edit(activeProvider());
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <ModalShell
    title="模型供应商"
    subtitle="连接你常用的模型，让每个助手各有所长。"
    size="wide"
    @close="emit('close')"
  >
    <div class="provider-layout">
      <aside class="provider-list">
        <button class="button small full" @click="edit()">
          <Plus :size="15" />添加供应商
        </button>
        <button
          v-for="provider in store.state.providers"
          :key="provider.id"
          class="provider-item"
          :class="{ selected: provider.id === form.id }"
          @click="edit(provider)"
        >
          <Server :size="17" /><span
            >{{ provider.name
            }}<small>{{ provider.models.length }} 个模型</small></span
          >
        </button>
        <div v-if="!store.state.providers.length" class="list-empty">
          添加第一个供应商<br />开始你的 AI 对话
        </div>
      </aside>
      <form id="provider-form" class="provider-form" @submit.prevent="save">
        <p v-if="preview" class="note">
          浏览器预览不保存密钥、不发送请求；请在 uTools 内完成真实配置。
        </p>
        <div class="form-grid">
          <label
            >供应商名称<input
              v-model="form.name"
              placeholder="例如：我的模型服务"
              required
              maxlength="80"
          /></label>
          <label
            >接口协议<select v-model="form.protocol">
              <option value="responses">Responses（默认）</option>
              <option value="chat-completions">Chat Completions</option>
            </select></label
          >
        </div>
        <label
          >API 根地址<input
            v-model="form.baseUrl"
            placeholder="https://api.example.com/v1"
            required
            type="url"
            spellcheck="false"
          /><small
            >填写到 API 前缀，保留 /v1 等路径，无需填写 /responses。</small
          ></label
        >
        <label
          >API Key <span class="optional">可选</span>
          <div class="input-with-action">
            <input
              v-model="key"
              :type="showKey ? 'text' : 'password'"
              :placeholder="
                form.hasApiKey
                  ? '已加密保存，留空保持不变'
                  : 'sk-…（本地免认证服务可留空）'
              "
              autocomplete="off"
              :disabled="clearKey"
              spellcheck="false"
            /><button
              type="button"
              class="icon-button"
              :aria-label="showKey ? '隐藏 API Key' : '显示 API Key'"
              @click="showKey = !showKey"
            >
              <EyeOff v-if="showKey" :size="16" /><Eye v-else :size="16" />
            </button></div
        ></label>
        <div class="secret-caption">
          <span><KeyRound :size="12" /> 通过 uTools 加密存储</span
          ><label v-if="form.hasApiKey" class="checkbox-label"
            ><input v-model="clearKey" type="checkbox" />清除已保存密钥</label
          >
        </div>
        <p
          v-if="form.keyMissing && !clearKey"
          class="key-missing"
          role="status"
        >
          此供应商标记了已保存密钥，但本机加密存储中找不到它（可能是云端同步尚未完成，或本地数据被清理）。请重新填写
          API Key 并保存。
        </p>
        <div class="section-label">
          <span>可用模型</span
          ><button
            type="button"
            class="text-button"
            @click="form.models.push({ id: '', name: '' })"
          >
            <Plus :size="14" />添加模型
          </button>
        </div>
        <div class="model-column-labels">
          <span>模型 ID</span><span>显示名称（可选）</span>
        </div>
        <div
          v-for="(model, index) in form.models"
          :key="index"
          class="model-row"
        >
          <input
            v-model="model.id"
            :aria-label="`模型 ID ${index + 1}`"
            placeholder="供应商提供的模型 ID"
            required
            spellcheck="false"
          /><input
            v-model="model.name"
            :aria-label="`模型名称 ${index + 1}`"
            placeholder="方便识别的名称"
          /><button
            type="button"
            class="icon-button danger"
            :aria-label="`移除模型 ${index + 1}`"
            :disabled="form.models.length === 1"
            @click="form.models.splice(index, 1)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
        <label
          v-if="form.protocol === 'chat-completions'"
          class="advanced-field"
          >最大 Token 字段<select v-model="form.tokenField">
            <option value="max_completion_tokens">
              max_completion_tokens（默认）
            </option>
            <option value="max_tokens">max_tokens（旧接口兼容）</option></select
          ><small
            >根据供应商接口选择；仅在聊天开启最大 Token 自定义时发送。</small
          ></label
        >
        <p
          v-if="testResult"
          class="test-result"
          :class="{ ok: testResult.ok }"
          role="status"
        >
          <Check v-if="testResult.ok" :size="14" /><AlertCircle
            v-else
            :size="14"
          /><span>{{ testResult.message }}</span>
        </p>
      </form>
    </div>
    <template #footer>
      <p v-if="error" class="inline-error" role="alert">{{ error }}</p>
      <div class="form-footer">
        <button
          v-if="store.state.providers.some((p) => p.id === form.id)"
          type="button"
          class="text-button danger"
          @click="remove"
        >
          <Trash2 :size="15" />删除供应商</button
        ><span v-if="saved" class="saved"
          ><Check :size="14" />{{ savedNote || "已保存" }}</span
        >
        <button
          type="button"
          class="button"
          :disabled="testing"
          @click="testConnection"
        >
          <Activity :size="14" :class="{ spinning: testing }" />{{
            testing ? "测试中…" : "测试连接"
          }}
        </button>
        <button class="button primary" type="submit" form="provider-form">
          保存供应商
        </button>
      </div>
    </template>
  </ModalShell>
  <ConfirmDialog
    v-if="confirming"
    title="删除供应商"
    :message="deleteMessage"
    @close="confirming = false"
    @confirm="removeConfirmed"
  >
    <label v-if="referenceCount" class="confirm-field"
      >助手与聊天的模型改为<select v-model="replacement">
        <option value="">清空模型（稍后手动重新选择）</option>
        <option
          v-for="option in alternatives"
          :key="option.value"
          :value="option.value"
        >
          {{ option.label }}
        </option>
      </select></label
    >
  </ConfirmDialog>
</template>
