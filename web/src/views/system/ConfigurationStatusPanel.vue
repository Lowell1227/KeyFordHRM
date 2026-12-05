<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Refresh, Search } from '@element-plus/icons-vue';
import { useRoute } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { getConfigurationStatus, type ConfigurationStatus } from '@/api/system-configuration.api';
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import { configurationTargets, isConfigurationTarget } from '@/router/configuration-targets';
import { businessState, configurationAction, configurationDraft, configurationGroups, configurationPurpose,
  configurationSource, configurationWork, matchesConfiguration, verificationText, verificationTime,
  type ConfigurationFilter } from './configuration-status-presentation';

const fieldLabels = { present: '已填写', missing: '未填写', unknown: '待核实', managed: '系统内置' };
const auth = useAuthStore();
const route = useRoute();
const isAdmin = computed(() => auth.user?.sysRole === 'system_admin');
const selected = computed(() => isConfigurationTarget(route.query.configuration) ? route.query.configuration : null);
const filter = ref<ConfigurationFilter>('all');
const keyword = ref('');
const rows = ref<ConfigurationStatus[]>([]);
const loading = ref(false);
const failed = ref(false);
const pending = computed(() => rows.value.filter(row => ['pending', 'apply'].includes(configurationWork(row).kind)).length);
const unapplied = computed(() => rows.value.filter(row => configurationDraft(row)).length);
const display = computed(() => loading.value || failed.value ? [] : configurationGroups.map(group => ({
  name: group.name,
  rows: group.ids.flatMap(id => {
    const row = rows.value.find(item => item.id === id);
    const name = configurationTargets[id].name;
    if (!row || !matchesConfiguration(row, filter.value, keyword.value, name)) return [];
    return [{ ...row, id, name, work: configurationWork(row) }];
  }),
})).filter(group => group.rows.length));
let generation = 0;
let disposed = false;

function focusSetting() {
  if (!selected.value) return;
  void nextTick(() => document.getElementById('config-' + selected.value)?.scrollIntoView({ block: 'nearest' }));
}

async function load() {
  if (!isAdmin.value || loading.value || disposed) return;
  const request = ++generation;
  loading.value = true;
  failed.value = false;
  rows.value = [];
  try {
    const result = await getConfigurationStatus();
    if (disposed || request !== generation) return;
    if (!result.every(row => row && typeof row.id === 'string' && Array.isArray(row.fields)
      && row.fields.every(field => field && typeof field.label === 'string' && Object.prototype.hasOwnProperty.call(fieldLabels, field.state)))) {
      throw new Error('Invalid configuration status');
    }
    rows.value = result;
  } catch {
    if (!disposed && request === generation) failed.value = true;
  } finally {
    if (!disposed && request === generation) loading.value = false;
  }
  focusSetting();
}

onMounted(load);
watch(selected, () => { filter.value = 'all'; keyword.value = ''; focusSetting(); });
watch(() => [auth.user?.id, auth.user?.sysRole], () => {
  generation++;
  rows.value = [];
  loading.value = false;
  failed.value = false;
  void load();
});
onBeforeUnmount(() => { disposed = true; generation++; });
</script>

<template>
  <section class="configuration-overview" aria-label="配置总览">
    <header class="configuration-heading">
      <div>
        <h2>配置总览</h2>
        <p v-if="isAdmin && !loading && !failed" role="status">{{ pending }} 个需处理 · {{ unapplied }} 个待应用</p>
        <p v-else-if="!isAdmin">集成凭据和核验状态由系统管理员查看。</p>
      </div>
      <ElButton v-if="isAdmin" :icon="Refresh" :disabled="loading" aria-label="刷新配置状态" title="刷新配置状态" @click="load" />
    </header>
    <template v-if="isAdmin">
      <div class="configuration-filter">
        <ElInput v-model="keyword" :prefix-icon="Search" clearable aria-label="搜索配置项目" placeholder="搜索项目、用途或字段" />
        <ElRadioGroup v-model="filter" size="small" aria-label="配置项目范围">
          <ElRadioButton value="all">全部</ElRadioButton>
          <ElRadioButton value="pending">需处理</ElRadioButton>
          <ElRadioButton value="apply">待应用</ElRadioButton>
          <ElRadioButton value="inactive">未启用</ElRadioButton>
        </ElRadioGroup>
      </div>
      <p v-if="loading" class="configuration-message" role="status">正在读取配置状态</p>
      <p v-else-if="failed" class="configuration-message" role="alert">暂时无法读取配置状态，请刷新重试。</p>
      <p v-else-if="!display.length" class="configuration-message" role="status">没有匹配的配置项目。</p>
      <section v-for="group in display" :key="group.name" class="configuration-group" :aria-label="group.name">
        <h3>{{ group.name }}</h3>
        <div class="configuration-columns" aria-hidden="true">
          <span>用途</span><span>当前生效</span><span>待办原因</span><span>最近核验</span><span>操作</span>
        </div>
        <article v-for="row in group.rows" :id="'config-' + row.id" :key="row.id" class="configuration-row" :class="{ 'is-selected': row.id === selected }">
          <div class="configuration-purpose"><strong>{{ row.name }}</strong><p>{{ configurationPurpose(row) }}</p></div>
          <div class="configuration-effective"><span class="mobile-label">当前生效</span>{{ businessState(row) }}<p v-if="configurationSource(row)">{{ configurationSource(row) }}</p></div>
          <div class="configuration-work" :class="'work-' + row.work.kind"><span class="work-label">{{ row.work.label }}</span><p>{{ row.work.reason }}</p></div>
          <div class="configuration-verification"><span class="mobile-label">最近核验</span>{{ verificationText(row) }}<time v-if="row.verifiedAt" :datetime="row.verifiedAt">{{ verificationTime(row.verifiedAt) }}</time></div>
          <div class="configuration-actions"><ConfigurationLink :setting="row.id" :label="configurationAction(row)" same-tab /></div>
          <details class="configuration-details" :open="row.id === selected">
            <summary>配置明细</summary>
            <ul class="configuration-fields" aria-label="已填写情况">
              <li v-for="field in row.fields" :key="field.label" :class="'field-' + field.state">{{ field.label }}：{{ fieldLabels[field.state] }}</li>
              <li v-if="!row.fields.length">无字段明细；工资访问仍按发薪主体授权</li>
              <li v-if="configurationDraft(row)">{{ configurationDraft(row) }}</li>
            </ul>
          </details>
        </article>
      </section>
    </template>
  </section>
</template>

<style scoped>
.configuration-overview { min-width: 0; color: var(--el-text-color-primary); }
.configuration-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 12px; }
.configuration-heading h2 { margin: 0; font-size: 16px; }
.configuration-heading p { margin: 4px 0 0; color: var(--el-text-color-regular); font-size: 13px; }
.configuration-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding-bottom: 12px; }
.configuration-filter > .el-input { width: 280px; max-width: 100%; }
.configuration-filter :deep(.el-radio-button__inner) { min-height: 32px; display: flex; align-items: center; font-size: 13px; }
.configuration-message { margin: 0; padding: 16px 0; font-size: 14px; }
.configuration-group { padding-bottom: 16px; }
.configuration-group h3 { margin: 12px 0 8px; font-size: 14px; }
.configuration-columns, .configuration-row { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1.2fr) minmax(0, 1.2fr) minmax(0, 1fr) 110px; align-items: start; gap: 8px 12px; padding: 10px 8px; }
.configuration-columns { color: var(--el-text-color-regular); font-size: 12px; background: var(--el-fill-color-light); }
.configuration-row { border-bottom: 1px solid var(--el-border-color-lighter); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; scroll-margin-block: 18px; }
.configuration-row > * { min-width: 0; }
.configuration-row.is-selected { background: var(--el-color-primary-light-9); }
.configuration-row p { margin: 4px 0 0; color: var(--el-text-color-regular); }
.configuration-details { grid-column: 1 / -1; font-size: 12px; }
.configuration-details summary { width: fit-content; cursor: pointer; color: var(--el-text-color-regular); }
.configuration-fields { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 8px 0 0; padding: 0; list-style: none; }
.field-missing { color: var(--el-text-color-regular); }
.field-unknown, .work-pending .work-label { color: var(--el-color-warning-dark-2); }
.work-apply .work-label { color: var(--el-color-primary); }
.work-label { font-weight: 600; }
time { display: block; font-size: 12px; color: var(--el-text-color-regular); }
.mobile-label { display: none; }
@media (max-width: 1100px) {
  .configuration-columns { display: none; }
  .configuration-row { grid-template-columns: repeat(2, minmax(0, 1fr)); padding: 12px 8px; }
  .configuration-purpose, .configuration-actions { grid-column: 1 / -1; }
  .mobile-label { display: block; margin-bottom: 2px; font-size: 12px; color: var(--el-text-color-regular); }
}
@media (max-width: 540px) {
  .configuration-row { grid-template-columns: minmax(0, 1fr); }
  .configuration-filter > .el-input { width: 100%; }
  .configuration-filter :deep(.el-radio-button__inner) { min-height: 36px; }
}
</style>
