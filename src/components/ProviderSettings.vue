<script setup lang="ts">
import { reactive, ref } from "vue";
import {
  Plus,
  Server,
  Trash2,
  KeyRound,
  Check,
  Eye,
  EyeOff,
} from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import type { ChatStore } from "../store";
import type { Provider } from "../types";
import { makeId } from "../domain";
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
});
const form = reactive<Provider>(fresh());
const key = ref(""),
  error = ref(""),
  saved = ref(false),
  showKey = ref(false),
  clearKey = ref(false);
function edit(provider?: Provider) {
  Object.assign(
    form,
    provider ? JSON.parse(JSON.stringify(provider)) : fresh(),
  );
  key.value = "";
  error.value = "";
  saved.value = false;
  showKey.value = false;
  clearKey.value = false;
}
if (props.store.state.providers[0]) edit(props.store.state.providers[0]);
function save() {
  try {
    props.store.saveProvider(
      form,
      clearKey.value ? "" : key.value || undefined,
    );
    const updated = props.store.state.providers.find(
      (item) => item.id === form.id,
    );
    if (updated) edit(updated);
    saved.value = true;
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
    saved.value = false;
  }
}
function remove() {
  if (!window.confirm(`删除供应商“${form.name}”及其 API Key？`)) return;
  try {
    props.store.removeProvider(form.id);
    edit(props.store.state.providers[0]);
  } catch (e) {
    error.value = (e as Error).message;
  }
}
</script>

<template>
  <ModalShell
    title="模型供应商"
    subtitle="连接你常用的模型，让每个助手各有所长。"
    wide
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
        ><span v-if="saved" class="saved"><Check :size="14" />已保存</span
        ><button class="button primary" type="submit" form="provider-form">
          保存供应商
        </button>
      </div>
    </template>
  </ModalShell>
</template>
