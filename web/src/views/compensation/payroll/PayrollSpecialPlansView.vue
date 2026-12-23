<script setup lang="ts">
import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { useAuthStore } from '@/stores/auth.store';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { payrollError } from '@/api/payroll.api';
import { specialPlansApi, planScopes, type PlanDraft, type PlanPreview, type SpecialPlan, type SpecialTarget } from '@/api/payroll-special-plans.api';
import PayrollScope from './PayrollScope.vue';
import { usePayrollScope } from './usePayrollScope';

const auth = useAuthStore();
const { subjects, subjectId, month, loading, error, has, refreshAccess } =
  usePayrollScope(['payroll_edit'], { syncQuery: true, persistQuery: true });
const range = computed(() => ({ subjectId: subjectId.value, month: month.value }));
const company = computed(() => subjects.value.find(row => row.id === subjectId.value)?.name);
const page = ref(1), pageSize = ref(20), total = ref(0);
const rows = shallowRef<SpecialPlan[]>([]);
const reading = ref(false), ready = ref(false), failure = ref(''), feedback = ref('');
const open = ref(false), saving = ref(false), previewing = ref(false), searching = ref(false);
const selected = shallowRef<SpecialPlan>();
const draft = ref<PlanDraft>({} as PlanDraft);
const original = ref('');
const readOnly = computed(() => selected.value?.status === 'void');
const targets = shallowRef<SpecialTarget[]>([]);
const more = ref(false), searchError = ref(''), actionError = ref('');
const issues = ref<Record<string, string>>({});
const preview = shallowRef<PlanPreview>();
const previewPanel = ref<HTMLElement>();
const locked = computed(() => loading.value || open.value);
const dirty = computed(() => open.value && !readOnly.value && JSON.stringify(draft.value) !== original.value);
let generation = 0, lookup = 0, revision = 0;
function reset() {
  generation++; revision++; lookup++;
  page.value = 1;
  rows.value = [];
  total.value = 0;
  open.value = saving.value = reading.value = ready.value = previewing.value = searching.value = false;
  selected.value = preview.value = undefined;
  draft.value = {} as PlanDraft;
  targets.value = [];
  feedback.value = failure.value = original.value = '';
}
async function list() {
  const request = ++generation;
  if (!company.value || !month.value || loading.value || error.value || !has('payroll_edit')) return;
  reading.value = true;
  failure.value = '';
  try {
    const data = await specialPlansApi.list({ ...range.value, page: page.value, pageSize: pageSize.value });
    if (request !== generation) return;
    rows.value = data.items;
    total.value = data.total;
    ready.value = true;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request !== generation) return;
    failure.value = message;
    rows.value = [];
    total.value = 0;
    ready.value = false;
  } finally { if (request === generation) reading.value = false; }
}
watch([month, subjectId, loading, error, () => auth.token, () => auth.user?.id], reset, { flush: 'sync' });
watch([month, subjectId, loading, error], list);
onMounted(refreshAccess);
onScopeDispose(reset);

async function mayClose() {
  if (saving.value) return false;
  if (!dirty.value) return true;
  return ElMessageBox.confirm('关闭后将丢失本次未保存的内容。', '放弃本次修改？',
    { confirmButtonText: '放弃修改', cancelButtonText: '继续填写', type: 'warning' }).then(() => true, () => false);
}
onBeforeRouteLeave(mayClose);
onBeforeRouteUpdate(mayClose);
async function close(done?: () => void) {
  const request = generation;
  if (!await mayClose() || request !== generation) return;
  if (done) done();
  else open.value = false;
}
watch(open, () => { lookup++; revision++; previewing.value = searching.value = false; }, { flush: 'sync' });
watch(draft, () => { revision++; preview.value = undefined; previewing.value = false; actionError.value = ''; },
  { flush: 'sync', deep: true });

function edit(row?: SpecialPlan) {
  if (!ready.value || !has('payroll_edit') || locked.value || reading.value) return;
  selected.value = row;
  draft.value = { id: row?.id ?? crypto.randomUUID(), version: row?.version ?? 0, name: row?.name ?? '',
    scope: row?.scope ?? 'company', targetId: row?.targetId ?? subjectId.value, note: row?.note ?? '',
    startsOn: row?.startsOn ?? month.value + '-01', endsOn: row?.endsOn ?? null };
  original.value = JSON.stringify(draft.value);
  targets.value = row ? [{ id: row.targetId, label: row.targetLabel }] : [];
  more.value = false;
  issues.value = {};
  searchError.value = '';
  open.value = true;
}
async function search(keyword: string) {
  if (!open.value || readOnly.value || draft.value.scope === 'company') return;
  const request = ++lookup;
  searching.value = true;
  searchError.value = '';
  try {
    const data = await specialPlansApi.targets({ ...range.value, scope: draft.value.scope, keyword: keyword.trim() });
    if (request !== lookup) return;
    targets.value = data.items;
    more.value = data.items.length < data.total;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === lookup) { searchError.value = message; targets.value = []; }
  } finally { if (request === lookup) searching.value = false; }
}
function changeScope() {
  lookup++;
  searching.value = more.value = false;
  searchError.value = '';
  targets.value = [];
  draft.value.targetId = draft.value.scope === 'company' ? subjectId.value : '';
  issues.value = {};
}
function validate(requireName: boolean) {
  const { name, startsOn, endsOn, targetId } = draft.value;
  const messages: Record<string, string> = {};
  if (requireName && !name.trim()) messages.name = '请填写方案名称';
  if (!targetId) messages.targetId = '请选择本月任职范围内的对象';
  if (!startsOn) messages.startsOn = '请选择开始日期';
  else if (endsOn && endsOn < startsOn) messages.endsOn = '结束日期不能早于开始日期';
  else if (startsOn.slice(0, 7) > month.value || endsOn && endsOn.slice(0, 7) < month.value) {
    messages.startsOn = '日期范围须与所选月份有交集';
  }
  issues.value = messages;
  if (!Object.keys(messages).length) return true;
  void nextTick(() => document.querySelector('.special-form .is-error')?.scrollIntoView({ block: 'center' }));
  return false;
}
async function inspect() {
  if (!validate(false) || saving.value || previewing.value) return;
  const request = ++revision;
  previewing.value = true;
  actionError.value = '';
  preview.value = undefined;
  const { id, version, scope, targetId, startsOn, endsOn } = draft.value;
  try {
    const data = await specialPlansApi.preview({ ...range.value, id, version, scope, targetId, startsOn, endsOn });
    if (request !== revision) return;
    preview.value = data;
    await nextTick();
    previewPanel.value?.scrollIntoView({ block: 'start' });
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === revision) actionError.value = message;
  } finally { if (request === revision) previewing.value = false; }
}
async function submit(discard = false) {
  if (!open.value || readOnly.value || saving.value || !has('payroll_edit') || !discard && !validate(true)) return;
  const request = generation;
  const { id, version } = draft.value;
  if (discard) {
    const confirmed = await ElMessageBox.confirm('作废后不再参与匹配，未保存的修改将丢弃。操作留痕，无法恢复。', '作废这份草稿？',
      { confirmButtonText: '确定作废', cancelButtonText: '保留草稿', type: 'warning' }).then(() => true, () => false);
    if (!confirmed || request !== generation || !open.value || draft.value.id !== id) return;
  }
  saving.value = true;
  actionError.value = '';
  try {
    if (discard) await specialPlansApi.voidDraft({ ...range.value, id, version });
    else await specialPlansApi.save({ ...range.value, ...draft.value });
    if (request !== generation) return;
    open.value = false;
    feedback.value = discard ? '草稿已作废，已退出匹配。' : '草稿已保存，现行工资规则保持不变。';
    if (!version) page.value = 1;
    saving.value = false;
    void list();
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) actionError.value = message;
  } finally { if (request === generation) saving.value = false; }
}
const period = (row: SpecialPlan) => row.startsOn + ' 至 ' + (row.endsOn ?? '长期');
const stamp = (row: SpecialPlan) => [row.operator, new Date(row.updatedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })].filter(Boolean).join(' · ');
const scopeText = (row: SpecialPlan) => row.scope === 'company' ? row.targetLabel : planScopes[row.scope] + ' · ' + row.targetLabel;
</script>
<template>
  <BusinessListPage variant="record" :loading="loading || reading" scrollable>
    <template #filters>
      <PayrollScope class="payroll-scope-panel" v-model:subject="subjectId" v-model:month="month" :subjects="subjects" :disabled="locked"
        return-to-current-company @refresh="refreshAccess">
        <el-button v-if="ready && has('payroll_edit')" type="primary" :disabled="locked || reading" @click="edit()">新增草稿</el-button>
      </PayrollScope>
    </template>
    <template #feedback>
      <div class="plan-hint">
        <el-alert v-if="error || failure" type="error" :title="error || failure" :closable="false">
          <el-button link type="primary" @click="refreshAccess">重新读取</el-button>
        </el-alert>
        <p v-if="feedback" role="status">{{ feedback }}</p>
        <span>仅预览本月适用范围。计薪细则待人事确认，工资仍按现行公司规则核算。</span>
      </div>
    </template>
    <template #desktop-list>
      <el-table v-if="ready" :data="rows" row-key="id" empty-text="本月还没有特殊方案草稿">
        <el-table-column prop="name" label="方案名称" min-width="150" />
        <el-table-column label="适用对象" min-width="170"><template #default="{ row }">{{ scopeText(row as SpecialPlan) }}</template></el-table-column>
        <el-table-column label="拟适用日期" min-width="180"><template #default="{ row }">{{ period(row as SpecialPlan) }}</template></el-table-column>
        <el-table-column label="状态" width="90"><template #default="{ row }"><el-tag :type="row.status === 'draft' ? 'warning' : 'info'" size="small">{{ row.status === 'draft' ? '草稿' : '已作废' }}</el-tag></template></el-table-column>
        <el-table-column label="最近修改" min-width="150"><template #default="{ row }">{{ stamp(row as SpecialPlan) }}</template></el-table-column>
        <el-table-column label="操作" width="112" fixed="right"><template #default="{ row }">
          <el-button link type="primary" :disabled="reading" @click="edit(row as SpecialPlan)">{{ row.status === 'draft' ? '查看和编辑' : '查看' }}</el-button>
        </template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <el-empty v-if="ready && !rows.length" description="本月还没有特殊方案草稿" />
      <MobileResultCard v-for="row in rows" :key="row.id">
        <template #title>{{ row.name }}</template>
        <template #status><el-tag :type="row.status === 'draft' ? 'warning' : 'info'" size="small">{{ row.status === 'draft' ? '草稿' : '已作废' }}</el-tag></template>
        <span class="wrap">{{ scopeText(row) }}</span><span>{{ period(row) }}</span>
        <template #actions>
          <el-button link type="primary" :disabled="reading" @click="edit(row)">{{ row.status === 'draft' ? '查看和编辑' : '查看' }}</el-button>
        </template>
      </MobileResultCard>
    </template>
    <template #pagination>
      <ListPagination v-if="total" v-model:current-page="page" v-model:page-size="pageSize" :total="total" :disabled="locked || reading" @change="list" />
    </template>
    <template #detail>
      <BusinessDetailDrawer v-if="open" v-model="open" :title="readOnly ? '已作废的方案' : selected ? '编辑草稿' : '新增草稿'"
        :subtitle="company + ' · ' + month" :before-close="close" :saving="saving">
        <p v-if="selected" class="stamp">第 {{ selected.version }} 版 · {{ stamp(selected) }}</p>
        <el-form class="special-form" label-position="top" :disabled="saving || readOnly" @submit.prevent>
          <el-form-item label="方案名称" required :error="issues.name">
            <el-input v-model="draft.name" maxlength="80" placeholder="填写方案名称" @input="issues.name = ''" />
          </el-form-item>
          <el-form-item label="适用范围">
            <el-radio-group v-model="draft.scope" @change="changeScope">
              <el-radio v-for="(label, key) in planScopes" :key="key" :value="key">{{ label }}</el-radio>
            </el-radio-group>
          </el-form-item>
          <el-form-item v-if="draft.scope !== 'company'" :label="'选择' + planScopes[draft.scope]" required :error="issues.targetId">
            <el-select v-model="draft.targetId" filterable remote clearable :remote-method="search" :loading="searching"
              placeholder="搜索本月有效任职" @change="issues.targetId = ''">
              <template #empty><p class="el-select-dropdown__empty">{{ searching ? '正在读取' : searchError || '没有匹配的有效任职' }}</p></template>
              <el-option v-for="item in targets" :key="item.id" :value="item.id" :label="item.label" />
            </el-select>
            <span v-if="more">仅列前 50 项，请输入关键词查找。</span>
            <span v-if="searchError" role="alert">{{ searchError }} <el-button link type="primary" @click="search('')">重试</el-button></span>
          </el-form-item>
          <div class="dates">
            <el-form-item label="拟开始日期" required :error="issues.startsOn">
              <el-date-picker v-model="draft.startsOn" value-format="YYYY-MM-DD" :clearable="false" @change="issues = {}" />
            </el-form-item>
            <el-form-item label="拟结束日期" :error="issues.endsOn">
              <el-date-picker v-model="draft.endsOn" value-format="YYYY-MM-DD" placeholder="长期" @change="issues = {}" />
            </el-form-item>
          </div>
          <el-form-item label="待确认事项">
            <el-input v-model="draft.note" type="textarea" maxlength="500" :rows="2" placeholder="填写待人事确认的事项" />
          </el-form-item>
        </el-form>
        <section v-if="preview" ref="previewPanel" class="coverage">
          <strong>本月覆盖 {{ preview.covered }} 人 · 可能冲突 {{ preview.conflicts }} 人</strong>
          <p v-if="!preview.covered">所选日期内没有匹配的有效任职，请核对范围和日期。</p>
          <p v-if="preview.pending">{{ preview.pending }} 人本月归属待核，未纳入匹配。</p>
          <p v-if="preview.missing">本月有 {{ preview.missing }} 人缺少部分日期的{{ planScopes[draft.scope] }}关联，缺项日期未纳入。</p>
          <p v-if="preview.conflicts">同一人同一天匹配多份草稿，请核对范围。系统不会自动决定优先级。</p>
          <table>
            <thead><tr><th>日期</th><th>覆盖人数</th><th>冲突人数</th><th>重叠草稿</th></tr></thead>
            <tbody><tr v-for="day in preview.days" :key="day.date">
              <td>{{ day.date.slice(5) }}</td><td>{{ day.covered }}</td><td>{{ day.conflicts }}</td>
              <td class="wrap">{{ day.names.join('、') || '—' }}</td>
            </tr></tbody>
          </table>
        </section>
        <template #footer>
          <span v-if="actionError" class="error wrap" role="alert">{{ actionError }}</span>
          <el-button :disabled="saving" @click="close()">关闭</el-button>
          <template v-if="!readOnly">
            <el-button v-if="selected" link type="danger" :disabled="saving || previewing" @click="submit(true)">作废草稿</el-button>
            <el-button :loading="previewing" :disabled="saving" @click="inspect">预览匹配</el-button>
            <el-button type="primary" :loading="saving" :disabled="previewing" @click="submit()">保存草稿</el-button>
          </template>
        </template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.plan-hint { padding: 12px 16px; color: var(--el-text-color-regular); font-size: 13px; }
.plan-hint p { color: var(--el-color-success-dark-2); margin: 0 0 8px; }
.stamp { margin: 0 0 14px; color: var(--el-text-color-secondary); font-size: 13px; }
.dates { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.dates :deep(.el-date-editor) { width: 100%; }
.special-form :deep(.el-radio) { margin-right: 18px; }
.special-form :deep(.el-form-item__error) { position: static; }
.coverage { color: var(--el-text-color-regular); font-size: 14px; }
.coverage p { color: var(--el-color-warning-dark-2); }
table { width: 100%; margin-top: 12px; border-collapse: collapse; font-size: 13px; text-align: left; }
th, td { padding: 8px 5px; border-bottom: 1px solid var(--el-border-color-lighter); }
th { background: var(--el-fill-color-light); white-space: nowrap; }
td:first-child { white-space: nowrap; }
.wrap { overflow-wrap: anywhere; }
.error { color: var(--el-color-danger); flex-basis: 100%; text-align: left; }
@media (max-width: 520px) {
  .dates { grid-template-columns: 1fr; gap: 0; }
  .special-form :deep(.el-radio) { margin-right: 12px; }
}
</style>
