<script setup lang="ts">
import { reactive, ref } from "vue";
import { RotateCcw } from "lucide-vue-next";
import ModalShell from "./ModalShell.vue";
import ParameterFields from "./ParameterFields.vue";
import { defaultParameters, validateParameters } from "../domain";
import type { Parameters, Protocol } from "../types";
const props = defineProps<{ parameters: Parameters; protocol: Protocol }>();
const emit = defineEmits<{ close: []; save: [parameters: Parameters] }>();
const draft = reactive<Parameters>({ ...props.parameters });
const error = ref("");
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
      <ParameterFields :parameters="draft" :protocol="protocol" />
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
