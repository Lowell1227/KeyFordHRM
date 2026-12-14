<script setup lang="ts">
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';

defineProps<{ title: string }>();
const open = defineModel<boolean>({ required: true });
</script>

<template>
  <BusinessDetailDrawer v-model="open" :title="title">
    <div class="task-guide-content">
      <slot />
    </div>
  </BusinessDetailDrawer>
</template>

<style scoped>
.task-guide-content {
  display: grid;
  gap: 14px;
  color: var(--el-text-color-primary);
  font-size: 14px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
.task-guide-content :deep(p),
.task-guide-content :deep(dl),
.task-guide-content :deep(dd) { margin: 0; }
.task-guide-content :deep(dt) {
  margin-top: 12px;
  font-weight: 600;
}
.task-guide-content :deep(dt:first-child) { margin-top: 0; }
</style>
