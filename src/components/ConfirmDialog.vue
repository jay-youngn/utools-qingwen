<script setup lang="ts">
import ModalShell from "./ModalShell.vue";
defineProps<{ title: string; message: string; confirmLabel?: string }>();
const emit = defineEmits<{ close: []; confirm: [] }>();
</script>

<template>
  <ModalShell
    :title="title"
    initial-focus="[data-confirm-cancel]"
    @close="emit('close')"
  >
    <p class="confirm-message">{{ message }}</p>
    <slot />
    <template #footer>
      <div class="form-footer">
        <button
          type="button"
          class="button"
          data-confirm-cancel
          @click="emit('close')"
        >
          取消
        </button>
        <button
          type="button"
          class="button danger-solid"
          @click="emit('confirm')"
        >
          {{ confirmLabel || "确认删除" }}
        </button>
      </div>
    </template>
  </ModalShell>
</template>
