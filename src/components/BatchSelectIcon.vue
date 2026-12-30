<script setup lang="ts">
withDefaults(
  defineProps<{
    size?: number | string;
    strokeWidth?: number | string;
  }>(),
  {
    size: 15,
    strokeWidth: 1.7,
  },
);
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    :stroke-width="strokeWidth"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <rect x="2.75" y="4.5" width="7.5" height="7.5" rx="2.8" />
    <path d="M4.7 8.25c.45.5.85.95 1.25 1.35.75-.85 1.55-1.7 2.45-2.6" />
    <path d="M13.5 8.25h7.25" />
    <rect x="2.75" y="14" width="7.5" height="7.5" rx="2.8" />
    <path d="M13.5 17.75h5.5" />
  </svg>
</template>
