<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { payrollGrantsApi } from '@/api/payroll-grants.api';
import { payrollGrantLabels, type PayrollGrantOptions, type PayrollGrantRow } from '@/types/payroll-grants.types';
import { useAuthStore } from '@/stores/auth.store';
import PayrollCapabilityOptions from '@/views/system/PayrollCapabilityOptions.vue';

const props = defineProps<{ userId: string }>();
const emit = defineEmits<{ changed: []; dirty: [value: boolean]; busy: [value: boolean]; summary: [value: { ready: boolean; loading: boolean; grantedCompanies: number }] }>();
const auth = useAuthStore();
const canManage = computed(() => auth.user?.sysRole === 'system_admin' && auth.user.loginMode === 'formal' && !auth.user.isAssessorOnly);
const rows = ref<PayrollGrantRow[]>([]), options = ref<PayrollGrantOptions>({ users: [], subjects: [], capabilities: [] });
const drafts = ref<Record<string, string[]>>({}), reasons = ref<Record<string, string>>({}), errors = ref<Record<string, string>>({}), notices = ref<Record<string, string>>({});
const loading = ref(false), ready = ref(false), saving = ref(''), loadError = ref('');
const conflicts = ref<Record<string, boolean>>({});
const companies = computed(() => {
  const all = new Map(options.value.subjects.map(subject => [subject.id, { ...subject, available: true }]));
  for (const row of rows.value) if (!all.has(row.subjectId)) all.set(row.subjectId, { ...row.subject, available: false });
  return [...all.values()];
});
const rowFor = (id: string) => rows.value.find(row => row.subjectId === id);
const baseline = (id: string) => { const row = rowFor(id); return row && !row.revokedAt ? row.capabilities : []; };
const sorted = (values: string[]) => [...values].sort();
const changed = (id: string) => JSON.stringify(sorted(drafts.value[id] ?? [])) !== JSON.stringify(sorted(baseline(id)));
const dirty = computed(() => companies.value.some(company => changed(company.id) || !!reasons.value[company.id]?.trim()));
let generation = 0;
function message(cause: unknown) {
  const value = (cause as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(value) ? value.join('；') : value || '公司权限未保存，请稍后重试。本次输入已保留。';
}
function blocked(id: string) {
  if (!canManage.value) return '仅正式登录的系统管理员可维护公司授权';
  if (!ready.value) return '公司和人员授权资料尚未加载';
  if ((drafts.value[id]?.length ?? 0) > 0 && (rowFor(id)?.subject as { isActive?: boolean } | undefined)?.isActive === false) return '该公司已停用，不能新增或调整授权';
  if ((drafts.value[id]?.length ?? 0) > 0 && !options.value.subjects.some(subject => subject.id === id)) return '该公司已停用，不能新增或调整授权';
  if ((drafts.value[id]?.length ?? 0) > 0 && !options.value.users.some(user => user.id === props.userId)) return '该员工不在当前可授权名单';
  const before = baseline(id), next = drafts.value[id] ?? [];
  if (props.userId === auth.user?.id && next.some(value => !before.includes(value))) return '不能为自己新增、扩大或恢复薪酬权限';
  return '';
}
function diff(id: string) {
  const old = baseline(id), next = drafts.value[id] ?? [];
  return { added: next.filter(value => !old.includes(value)), removed: old.filter(value => !next.includes(value)) };
}
const labels = (values: string[]) => values.map(value => payrollGrantLabels[value] ?? value).join('、') || '无';
async function load(preserve = false) {
  if (!canManage.value || !props.userId || saving.value) return;
  const request = ++generation, id = props.userId, token = auth.token;
  const retained = new Set(preserve ? companies.value.filter(company => changed(company.id) || !!reasons.value[company.id]).map(company => company.id) : []);
  loading.value = true; loadError.value = ''; ready.value = false;
  try {
    const [allRows, choices] = await Promise.all([payrollGrantsApi.list(), payrollGrantsApi.options()]);
    if (request !== generation || id !== props.userId || token !== auth.token) return;
    rows.value = allRows.filter(row => row.userId === id); options.value = choices; ready.value = true; conflicts.value = {};
    for (const company of companies.value) if (!retained.has(company.id)) { drafts.value[company.id] = [...baseline(company.id)]; reasons.value[company.id] = ''; }
    if (preserve) notices.value.refresh = '已加载最新公司授权，本次输入已保留，请核对后再次保存。';
  } catch (cause) { if (request === generation) loadError.value = message(cause); }
  finally { if (request === generation) loading.value = false; }
}
async function saveCompany(id: string) {
  if (loading.value || saving.value || blocked(id) || conflicts.value[id] || !changed(id)) return;
  const reason = reasons.value[id]?.trim();
  if (!reason || reason.length > 500) { errors.value[id] = '请填写授权依据，不超过500字。'; return; }
  const request = generation, userId = props.userId, token = auth.token, before = rowFor(id), next = [...(drafts.value[id] ?? [])];
  saving.value = id; errors.value[id] = ''; notices.value[id] = '';
  try {
    const result = next.length ? await payrollGrantsApi.save({ userId, subjectId: id, capabilities: next, expectedUpdatedAt: before?.updatedAt ?? null, reason })
      : before ? await payrollGrantsApi.revoke(before.id, before.updatedAt, reason) : null;
    if (request !== generation || userId !== props.userId || token !== auth.token) return;
    if (result) rows.value = [...rows.value.filter(row => row.subjectId !== id), result];
    drafts.value[id] = [...baseline(id)]; reasons.value[id] = ''; notices.value[id] = '该公司权限已保存。'; emit('changed');
  } catch (cause) {
    if (request !== generation || userId !== props.userId || token !== auth.token) return;
    if ((cause as { response?: { status?: number } }).response?.status === 409) { conflicts.value[id] = true; errors.value[id] = '公司授权已更新，本次输入已保留；请加载最新授权后再核对保存。'; }
    else errors.value[id] = message(cause);
  } finally { if (request === generation) saving.value = ''; }
}
watch([() => props.userId, () => auth.token, () => auth.user?.id, canManage], () => {
  generation++; rows.value = []; options.value = { users: [], subjects: [], capabilities: [] }; drafts.value = {}; reasons.value = {}; errors.value = {}; notices.value = {}; conflicts.value = {}; ready.value = false; loading.value = false; saving.value = ''; void load();
}, { immediate: true });
const summary = computed(() => ({ ready: ready.value, loading: loading.value, grantedCompanies: rows.value.filter(row => !row.revokedAt && row.capabilities.length > 0).length }));
watch(summary, value => emit('summary', value), { immediate: true });
watch(dirty, value => emit('dirty', value), { immediate: true });
watch(saving, value => emit('busy', !!value), { immediate: true });
onBeforeUnmount(() => { generation++; });
</script>

<template>
  <div class="employee-payroll-permissions" :aria-busy="loading">
    <p class="payroll-hint">按发薪公司独立授权；与“薪酬授权”公司入口使用相同记录。系统管理员身份不自动获得工资数据。</p>
    <p v-if="loadError" role="alert" class="payroll-error">{{ loadError }}</p>
    <el-button v-if="loadError || Object.values(conflicts).some(Boolean)" :disabled="loading || !!saving" @click="load(true)">加载最新公司授权并保留输入</el-button>
    <p v-if="notices.refresh" role="status" class="payroll-hint">{{ notices.refresh }}</p>
    <p v-if="loading && !companies.length" class="payroll-hint">正在读取公司授权…</p>
    <p v-else-if="ready && !companies.length" class="payroll-hint">暂无启用的发薪公司；请先在公司基础资料中维护。</p>
    <section v-for="company in companies" :key="company.id" class="company-permission" :data-testid="`payroll-company-${company.id}`" :aria-label="`${company.name}权限`">
      <header><strong>{{ company.name }}</strong><el-tag size="small" :type="changed(company.id) ? 'warning' : 'info'">{{ changed(company.id) ? '未保存' : baseline(company.id).length ? '已授权' : '未授权' }}</el-tag></header>
      <p class="payroll-hint">范围：仅此公司 · 来源：人工授权{{ rowFor(company.id)?.revokedAt ? '（已撤销）' : '' }}</p>
      <PayrollCapabilityOptions v-model="drafts[company.id]" :capabilities="options.capabilities" :disabled="!canManage || !ready || loading || !!saving || !company.available" />
      <p v-if="blocked(company.id)" class="payroll-hint">{{ blocked(company.id) }}</p>
      <p v-if="changed(company.id)" class="payroll-diff" aria-live="polite">新增：{{ labels(diff(company.id).added) }}；取消：{{ labels(diff(company.id).removed) }}</p>
      <el-form v-if="changed(company.id) || reasons[company.id]" label-position="top" @submit.prevent="saveCompany(company.id)">
        <el-form-item label="授权依据（必填）"><el-input v-model="reasons[company.id]" type="textarea" :rows="2" maxlength="500" :disabled="!!saving || loading" :aria-label="`${company.name}授权依据`" /></el-form-item>
      </el-form>
      <p v-if="errors[company.id]" class="payroll-error" role="alert">{{ errors[company.id] }}</p>
      <p v-if="notices[company.id]" class="payroll-hint" role="status">{{ notices[company.id] }}</p>
      <el-button type="primary" size="small" :loading="saving === company.id" :disabled="!changed(company.id) || !!blocked(company.id) || !!saving || loading || conflicts[company.id]" @click="saveCompany(company.id)">保存该公司权限</el-button>
    </section>
  </div>
</template>

<style scoped>
.payroll-hint { color: var(--el-text-color-regular); font-size: 12px; line-height: 1.65; margin: 6px 0 10px; overflow-wrap: anywhere; }
.company-permission { margin-top: 12px; padding: 12px; background: var(--el-fill-color-light); }
.company-permission header { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; font-size: 13px; }
.payroll-error { color: var(--el-color-danger); font-size: 13px; overflow-wrap: anywhere; }
.payroll-diff { font-size: 12px; line-height: 1.7; overflow-wrap: anywhere; }
.company-permission :deep(.el-form-item) { margin-bottom: 10px; }
@media (max-width: 600px) { .company-permission :deep(.el-button) { min-height: 44px; } }
</style>
