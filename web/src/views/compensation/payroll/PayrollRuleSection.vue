<script setup lang="ts">
import { ArrowDown } from '@element-plus/icons-vue';

defineProps<{ sectionId: string; title: string; detail?: string; expanded: boolean; hasError?: boolean }>();
const emit = defineEmits<{ toggle: [] }>();
</script>

<template>
  <section :id="sectionId" class="rule-section" :class="{ 'has-error': hasError, 'is-expanded': expanded }">
    <h3>
      <button type="button" class="rule-section-toggle" :aria-label="title" :aria-expanded="expanded"
        :aria-describedby="detail || hasError ? `${sectionId}-status` : undefined"
        :aria-controls="`${sectionId}-fields`" @click="emit('toggle')">
        <span class="rule-section-content">
          <span class="rule-section-title">{{ title }}</span>
          <span v-if="detail" class="rule-section-detail">{{ detail }}</span>
        </span>
        <span v-if="hasError" class="rule-section-issue">待更正</span>
        <span v-if="detail || hasError" :id="`${sectionId}-status`" hidden>{{ hasError ? '待更正。' : '' }}{{ detail }}</span>
        <el-icon class="rule-section-arrow" aria-hidden="true"><ArrowDown /></el-icon>
      </button>
    </h3>
    <div v-show="expanded" :id="`${sectionId}-fields`" :aria-label="title" role="region" class="rule-section-panel">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.rule-section { border: 1px solid var(--el-border-color-lighter); border-radius: 8px; scroll-margin-block: 10px; }
.rule-section h3 { margin: 0; font-size: inherit; }
.rule-section.is-expanded { border-color: var(--el-border-color); }
.rule-section.has-error { border-color: var(--el-color-danger-light-5); }
.rule-section-toggle { width: 100%; display: flex; align-items: center; gap: 12px; min-height: 52px; padding: 9px 14px; border: 0; border-radius: 7px; background: var(--el-bg-color); color: var(--el-text-color-primary); text-align: left; font: inherit; cursor: pointer; }
.rule-section-toggle:hover { background: var(--el-fill-color-light); }
.rule-section-toggle:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.rule-section-content { display: flex; align-items: baseline; flex-wrap: wrap; flex: 1; gap: 2px 12px; min-width: 0; }
.rule-section-title { font-size: 14px; font-weight: 600; }
.rule-section-detail { color: var(--el-text-color-secondary); font-size: 12px; font-weight: 400; overflow-wrap: anywhere; }
.rule-section-issue { flex: none; color: var(--el-color-danger-dark-2); font-size: 12px; font-weight: 500; }
.rule-section-arrow { flex: none; color: var(--el-text-color-secondary); }
.is-expanded .rule-section-arrow { transform: rotate(180deg); }
.rule-section-panel { border-top: 1px solid var(--el-border-color-lighter); padding: 12px 14px; min-width: 0; }
@media (max-width: 600px) {
  .rule-section-content { display: grid; }
  .rule-section-toggle, .rule-section-panel { padding-inline: 11px; }
}
</style>
