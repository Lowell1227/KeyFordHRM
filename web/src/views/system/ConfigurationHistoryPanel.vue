<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { systemConfigurationApi, type ConfigurationHistory } from '@/api/system-configuration.api';
const props = defineProps<{ setting: string; revision: number; appliedRevision: number }>();
const opened = ref(false), loading = ref(false), error = ref('');
const result = ref<ConfigurationHistory>();
let sequence = 0;
const actions: Record<string, string> = {
  configuration_saved: '保存草稿', configuration_tested: '核验配置', configuration_applied: '应用配置',
};
async function load(page = 1) {
  const request = ++sequence, setting = props.setting;
  loading.value = true; error.value = '';
  try {
    const value = await systemConfigurationApi.history(setting, page);
    if (request === sequence) result.value = value;
  } catch {
    if (request === sequence) { result.value = undefined; error.value = '配置记录读取失败，请重试。'; }
  } finally { if (request === sequence) loading.value = false; }
}
watch([opened, () => props.setting, () => props.revision, () => props.appliedRevision], () => {
  sequence++; result.value = undefined; error.value = ''; loading.value = false;
  if (opened.value) void load();
});
onBeforeUnmount(() => { sequence++; });
</script>

<template>
  <section class="configuration-history" aria-label="配置变更记录">
    <button type="button" class="history-heading" :aria-expanded="opened" @click="opened = !opened">配置变更记录</button>
    <div v-if="opened" class="history-content">
      <p v-if="loading" role="status">正在读取配置记录…</p>
      <div v-else-if="error" role="alert">{{ error }} <el-button link type="primary" @click="load()">重试</el-button></div>
      <template v-else-if="result">
        <p v-if="!result.items.length" class="history-empty">暂无配置变更记录。</p>
        <ol v-else>
          <li v-for="item in result.items" :key="item.id">
            <div class="history-main"><strong>{{ actions[item.action] || '配置变更' }}</strong><span>{{ item.actorName || '未记录办理人' }}</span>
              <time :datetime="item.createdAt">{{ new Date(item.createdAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</time></div>
            <p>保存版本 {{ item.revision ?? '未记录' }} · 生效版本 {{ item.appliedRevision ?? '未记录' }}</p>
            <p v-if="item.fields.length">涉及字段：{{ item.fields.join('、') }}</p>
          </li>
        </ol>
        <div v-if="result.total > result.pageSize" class="history-pagination">
          <el-button :disabled="result.page <= 1" @click="load(result!.page - 1)">上一页</el-button>
          <span>第 {{ result.page }} 页 · 共 {{ result.total }} 条</span>
          <el-button :disabled="result.page * result.pageSize >= result.total" @click="load(result!.page + 1)">下一页</el-button>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.configuration-history { border-top: 1px solid var(--el-border-color-light); margin-top: 24px; }
.history-heading { min-height: 44px; padding: 8px 0; border: 0; background: transparent; color: var(--el-text-color-primary); font: inherit; font-size: 14px; font-weight: 600; cursor: pointer; }
.history-heading:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
.history-content { font-size: 13px; color: var(--el-text-color-regular); }
ol { list-style: none; padding: 0; margin: 0; }
li { padding: 12px 0; border-bottom: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere; }
.history-main, .history-pagination { display: flex; gap: 8px 16px; align-items: center; flex-wrap: wrap; }
time { color: var(--el-text-color-secondary); font-size: 12px; }
p { margin: 6px 0 0; line-height: 1.6; }
.history-pagination { padding-top: 12px; }
</style>
