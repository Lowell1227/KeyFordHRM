<script setup lang="ts">
defineProps<{ state: { error: string; denied: boolean } }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <div v-if="state.error" class="read-error" role="alert">
    <span>{{ state.error }}</span>
    <el-button v-if="!state.denied" type="primary" plain @click="$emit('retry')">重试</el-button>
  </div>
</template>

<style scoped>
.read-error { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; color: var(--el-color-danger-dark-2); padding: 8px 0; }
@media (max-width: 768px) { .read-error .el-button { min-height: 44px; } }
</style>
