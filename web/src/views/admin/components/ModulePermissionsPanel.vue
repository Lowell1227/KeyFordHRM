<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { usersApi, type ModulePermissions, type PermissionModule } from '@/api/users.api';
import { useAuthStore } from '@/stores/auth.store';
import EmployeePayrollPermissions from './EmployeePayrollPermissions.vue';

const props = defineProps<{ userId: string }>();
const emit = defineEmits<{ changed: []; dirty: [value: boolean]; busy: [value: boolean] }>();
const auth = useAuthStore();
const canManage = computed(() => auth.user?.sysRole === 'system_admin' && auth.user.loginMode === 'formal' && !auth.user.isAssessorOnly);
const projection = ref<ModulePermissions | null>(null);
const drafts = ref<Record<string, string[]>>({});
const errors = ref<Record<string, string>>({});
const notices = ref<Record<string, string>>({});
const loading = ref(false), savingKey = ref(''), loadError = ref('');
const payrollDirty = ref(false), payrollBusy = ref(false);
const expandedModules = ref<string[]>([]);
const payrollSummary = ref({ ready: false, loading: true, grantedCompanies: 0 });
const panelId = (key: string) => `module-permissions-body-${props.userId}-${key}`;
const isExpanded = (key: string) => expandedModules.value.includes(key);
function toggleModule(key: string) {
  expandedModules.value = isExpanded(key) ? expandedModules.value.filter(value => value !== key) : [...expandedModules.value, key];
}
const conflict = ref(false);
const placeholders: PermissionModule[] = [
  { key: 'archives', label: '档案与合同', scope: '', options: [] },
  { key: 'lifecycle', label: '入离职与转正', scope: '', options: [] },
  { key: 'organization', label: '组织基础', scope: '', options: [] },
  { key: 'recruitment', label: '招聘', scope: '', options: [] },
  { key: 'performance', label: '绩效', scope: '', options: [] },
  { key: 'accounts', label: '员工账号', scope: '', options: [] },
];
const modules = computed(() => placeholders.map(item => projection.value?.modules.find(module => module.key === item.key) ?? item));
const sorted = (values: string[]) => [...values].sort();
const baseline = (key: string) => projection.value?.capabilities.filter(value => modules.value.find(module => module.key === key)?.options.some(option => option.value === value)) ?? [];
const changed = (key: string) => JSON.stringify(sorted(drafts.value[key] ?? [])) !== JSON.stringify(sorted(baseline(key)));
const dirty = computed(() => payrollDirty.value || modules.value.some(module => changed(module.key)));
const busy = computed(() => !!savingKey.value || payrollBusy.value);
let generation = 0;
function message(cause: unknown): string {
  const value = (cause as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(value) ? value.join('；') : value || '权限未保存，请稍后重试。本次输入已保留。';
}
function receive(next: ModulePermissions, preserve: boolean, savedKey?: string) {
  const retained = new Set(preserve ? modules.value.filter(module => changed(module.key) && module.key !== savedKey).map(module => module.key) : []);
  projection.value = next;
  for (const module of modules.value) if (!retained.has(module.key)) drafts.value[module.key] = [...baseline(module.key)];
}
async function load(preserve = false) {
  if (!props.userId || !canManage.value || busy.value) return;
  const request = ++generation, id = props.userId, token = auth.token;
  loading.value = true; loadError.value = '';
  try {
    const next = await usersApi.getModulePermissions(id);
    if (request !== generation || id !== props.userId || token !== auth.token) return;
    receive(next, preserve); conflict.value = false;
    if (preserve) notices.value.refresh = '已加载最新授权，未保存输入已保留；请核对差异后再次保存。';
  } catch (cause) { if (request === generation) loadError.value = message(cause); }
  finally { if (request === generation) loading.value = false; }
}
async function refreshKeepingDrafts() { await load(true); }
function difference(module: PermissionModule) {
  const old = baseline(module.key), next = drafts.value[module.key] ?? [];
  return { added: module.options.filter(option => next.includes(option.value) && !old.includes(option.value)), removed: module.options.filter(option => old.includes(option.value) && !next.includes(option.value)) };
}
async function saveModule(key: PermissionModule['key']) {
  if (!canManage.value || !projection.value || busy.value || loading.value || conflict.value || !changed(key)) return;
  const id = props.userId, request = generation, token = auth.token;
  savingKey.value = key; errors.value[key] = ''; notices.value[key] = '';
  try {
    const next = await usersApi.updateModulePermissions(id, key, { capabilities: [...(drafts.value[key] ?? [])], version: projection.value.version });
    if (request !== generation || id !== props.userId || token !== auth.token) return;
    receive(next, true, key); notices.value[key] = '本模块权限已保存，其他模块未保存输入已保留。'; emit('changed');
  } catch (cause) {
    if (request !== generation || id !== props.userId || token !== auth.token) return;
    if ((cause as { response?: { status?: number } }).response?.status === 409) {
      conflict.value = true;
      errors.value[key] = '权限已被其他管理员更新。本次输入已保留，请先加载最新授权，再核对差异并保存。';
    } else errors.value[key] = message(cause);
  } finally { if (request === generation) savingKey.value = ''; }
}
watch([() => props.userId, () => auth.token, () => auth.user?.id, canManage], () => {
  generation++; expandedModules.value = []; payrollSummary.value = { ready: false, loading: true, grantedCompanies: 0 }; projection.value = null; drafts.value = {}; errors.value = {}; notices.value = {}; conflict.value = false; savingKey.value = ''; loading.value = false;
  void load();
}, { immediate: true });
watch(dirty, value => emit('dirty', value), { immediate: true });
watch(busy, value => emit('busy', value), { immediate: true });
onBeforeUnmount(() => { generation++; });
</script>

<template>
  <div class="module-permissions-panel">
    <p class="permission-hint">按模块直接配置员工可执行的操作，无需先调整 HR 角色。主管、审批人等业务关系沿用当前业务记录。</p>
    <p v-if="!canManage" class="permission-error" role="alert">仅正式登录的系统管理员可分配模块权限。</p>
    <div v-if="loadError || conflict" class="permission-feedback" role="alert">
      <p>{{ loadError || '存在并发更新，请先加载最新授权。' }}</p>
      <el-button :disabled="busy || loading" @click="refreshKeepingDrafts">加载最新授权并保留输入</el-button>
    </div>
    <p v-if="notices.refresh" class="permission-hint" role="status">{{ notices.refresh }}</p>
    <template v-for="module in modules" :key="module.key">
      <section v-if="module.key === 'accounts'" class="permission-module" data-testid="module-permissions-payroll" aria-label="考勤与薪酬权限">
        <h3><button type="button" class="permission-toggle" data-testid="module-permissions-toggle-payroll" :aria-expanded="isExpanded('payroll')" :aria-controls="panelId('payroll')" :aria-label="`${isExpanded('payroll') ? '收起' : '展开'}考勤与薪酬权限`" @click="toggleModule('payroll')">
          <span class="permission-title">考勤与薪酬</span>
          <span class="permission-count">{{ !payrollSummary.ready ? payrollSummary.loading ? '读取中' : '暂未读取' : payrollSummary.grantedCompanies ? `已授权 ${payrollSummary.grantedCompanies} 家公司` : '未授权' }}</span>
          <span v-if="payrollBusy || payrollDirty" class="permission-state">{{ payrollBusy ? '保存中' : '未保存' }}</span>
          <span class="permission-toggle-label" aria-hidden="true">{{ isExpanded('payroll') ? '收起' : '展开' }}</span>
        </button></h3>
        <div v-show="isExpanded('payroll')" :id="panelId('payroll')" class="permission-content" data-testid="module-permissions-body-payroll">
          <EmployeePayrollPermissions :user-id="userId" @dirty="payrollDirty = $event" @busy="payrollBusy = $event" @summary="payrollSummary = $event" @changed="emit('changed')" />
        </div>
      </section>
      <section class="permission-module" :data-testid="`module-permissions-${module.key}`" :aria-label="`${module.label}权限`" :aria-busy="loading">
        <h3><button type="button" class="permission-toggle" :data-testid="`module-permissions-toggle-${module.key}`" :aria-expanded="isExpanded(module.key)" :aria-controls="panelId(module.key)" :aria-label="`${isExpanded(module.key) ? '收起' : '展开'}${module.label}权限`" @click="toggleModule(module.key)">
          <span class="permission-title">{{ module.label }}</span>
          <span class="permission-count">{{ projection ? `已授权 ${baseline(module.key).length} 项` : loading ? '读取中' : '暂未读取' }}</span>
          <span v-if="savingKey === module.key || changed(module.key)" class="permission-state">{{ savingKey === module.key ? '保存中' : '未保存' }}</span>
          <span class="permission-toggle-label" aria-hidden="true">{{ isExpanded(module.key) ? '收起' : '展开' }}</span>
        </button></h3>
        <div v-show="isExpanded(module.key)" :id="panelId(module.key)" class="permission-content" :data-testid="`module-permissions-body-${module.key}`">
        <p class="permission-hint">范围：{{ module.scope || '正在加载范围说明' }} · 来源：员工模块授权</p>
        <el-checkbox-group v-model="drafts[module.key]" class="permission-options" :disabled="!canManage || !projection || loading || busy">
          <el-checkbox v-for="option in module.options" :key="option.value" :value="option.value">
            <span>{{ option.label }}<span v-if="option.risk === 'high'" class="permission-risk">（独立授权）</span></span>
            <small>{{ option.description }}</small>
            <small v-if="option.implies?.length">同时可用：{{ option.implies.map(value => module.options.find(item => item.value === value)?.label || value).join('、') }}</small>
          </el-checkbox>
        </el-checkbox-group>
        <p v-if="loading && !projection" class="permission-hint">正在读取当前授权…</p>
        <div v-if="changed(module.key)" class="permission-diff" aria-live="polite">
          <p v-if="difference(module).added.length">新增：{{ difference(module).added.map(item => item.label).join('、') }}</p>
          <p v-if="difference(module).removed.length">取消：{{ difference(module).removed.map(item => item.label).join('、') }}</p>
        </div>
        <p v-if="errors[module.key]" class="permission-error" role="alert">{{ errors[module.key] }}</p>
        <p v-if="notices[module.key]" class="permission-hint" role="status">{{ notices[module.key] }}</p>
        <el-button type="primary" size="small" :loading="savingKey === module.key" :disabled="!canManage || !projection || busy || loading || conflict || !changed(module.key)" @click="saveModule(module.key)">保存{{ module.label }}权限</el-button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.permission-module { border-top: 1px solid var(--el-border-color-light); }
.permission-module h3 { margin: 0; font-size: 14px; font-weight: 600; }
.permission-toggle { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; width: 100%; min-height: 48px; padding: 10px 2px; border: 0; color: var(--el-text-color-primary); background: transparent; font: inherit; text-align: left; cursor: pointer; }
.permission-toggle:hover { background: var(--el-fill-color-light); }
.permission-toggle:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.permission-title { flex: 1 1 130px; }
.permission-count { font-size: 12px; font-weight: 400; color: var(--el-text-color-regular); font-variant-numeric: tabular-nums; }
.permission-state { font-size: 12px; font-weight: 400; color: var(--el-color-warning-dark-2); }
.permission-toggle-label { font-size: 12px; font-weight: 400; color: var(--el-color-primary); }
.permission-content { padding: 0 2px 16px; }
.permission-hint { color: var(--el-text-color-regular); font-size: 12px; line-height: 1.65; margin: 6px 0 10px; overflow-wrap: anywhere; }
.permission-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 16px; margin-bottom: 12px; }
.permission-options :deep(.el-checkbox) { align-items: start; height: auto; margin: 0; white-space: normal; min-height: 36px; }
.permission-options :deep(.el-checkbox__input) { margin-top: 3px; }
.permission-options :deep(.el-checkbox__label) { white-space: normal; line-height: 1.5; }
.permission-options small { display: block; color: var(--el-text-color-regular); font-size: 12px; overflow-wrap: anywhere; }
.permission-risk { font-size: 12px; }
.permission-diff { background: var(--el-fill-color-light); padding: 8px 12px; margin: 8px 0; font-size: 12px; }
.permission-diff p { margin: 3px 0; overflow-wrap: anywhere; }
.permission-error { color: var(--el-color-danger); font-size: 13px; line-height: 1.6; overflow-wrap: anywhere; }
.permission-feedback { padding: 8px 12px; background: var(--el-color-warning-light-9); font-size: 13px; }
@media (max-width: 600px) { .permission-options { grid-template-columns: 1fr; } .permission-module :deep(.el-button) { min-height: 44px; } }
</style>
