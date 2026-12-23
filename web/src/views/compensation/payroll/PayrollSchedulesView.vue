<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { payrollError } from '@/api/payroll.api';
import { scheduleApi, type ScheduleDay, type SchedulePage, type ScheduleHistory, type ScheduleTotals } from '@/api/payroll-schedule.api';
import { usePayrollScope } from './usePayrollScope';
import PayrollScope from './PayrollScope.vue';
import PayrollScheduleImport from './PayrollScheduleImport.vue';

const auth = useAuthStore();
const { subjects, subjectId, month, loading, error, has, refreshAccess } =
  usePayrollScope(['attendance_edit', 'attendance_seal'], { syncQuery: true, persistQuery: true });
const range = computed(() => ({ subjectId: subjectId.value, month: month.value }));
const company = computed(() => subjects.value.find(item => item.id === subjectId.value)?.name ?? '');
const data = shallowRef<SchedulePage>();
const canWrite = computed(() => has('attendance_edit') && !!data.value?.canEdit);
const page = ref(1), pageSize = ref(20), search = ref(''), keyword = ref('');
const reading = ref(false), exporting = ref(false), importing = ref(false);
const selected = ref<ScheduleDay>(), changes = shallowRef<ScheduleHistory[]>([]);
const historyError = ref(''), historyBusy = ref(false);
const feedback = ref(''), failure = ref('');
const editor = ref<InstanceType<typeof PayrollScheduleImport>>();
const locked = computed(() => loading.value || importing.value || !!selected.value || exporting.value);
let generation = 0, historyRequest = 0;
function reset() {
  generation++;
  historyRequest++;
  data.value = undefined;
  selected.value = undefined;
  changes.value = [];
  importing.value = false;
  reading.value = exporting.value = false;
  failure.value = feedback.value = '';
  keyword.value = search.value = '';
  page.value = 1;
}
async function list() {
  const request = ++generation;
  data.value = undefined;
  failure.value = '';
  if (loading.value || error.value || !company.value || !month.value) return;
  reading.value = true;
  try {
    const result = await scheduleApi.list({ ...range.value, keyword: keyword.value || undefined, page: page.value, pageSize: pageSize.value });
    if (request === generation) data.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) failure.value = message;
  } finally { if (request === generation) reading.value = false; }
}
watch([month, subjectId, loading, error, () => auth.token, () => auth.user?.id], reset, { flush: 'sync' });
watch([month, subjectId, loading, error], list);
onMounted(refreshAccess);
onScopeDispose(reset);
onBeforeRouteLeave(() => editor.value?.mayClose() ?? true);
onBeforeRouteUpdate(() => editor.value?.mayClose() ?? true);
function find() {
  keyword.value = search.value.trim();
  page.value = 1;
  void list();
}
async function download() {
  if (!canWrite.value || locked.value) return;
  const request = generation;
  exporting.value = true;
  failure.value = '';
  try {
    const response = await scheduleApi.template(range.value);
    if (request !== generation) return;
    const url = URL.createObjectURL(response.data);
    const link = document.createElement('a');
    link.href = url;
    link.download = month.value + '-月度排班.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) failure.value = message;
  } finally { if (request === generation) exporting.value = false; }
}
function saved(totals: ScheduleTotals) {
  importing.value = false;
  feedback.value = '排班已保存 · 新增 ' + totals.added + ' 行 · 调整 ' + totals.changed + ' 行 · 不变 ' + totals.unchanged + ' 行';
  search.value = '';
  find();
}
async function history(row: ScheduleDay) {
  const request = ++historyRequest;
  selected.value = row;
  historyBusy.value = true;
  historyError.value = '';
  changes.value = [];
  try {
    const result = await scheduleApi.history({ ...range.value, id: row.id });
    if (request === historyRequest) changes.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === historyRequest) historyError.value = message;
  } finally { if (request === historyRequest) historyBusy.value = false; }
}
function time(row: ScheduleDay) {
  return row.isRest ? '—' : row.startTime + ' – ' + (row.crossDay ? '次日 ' : '') + row.endTime;
}
function stamp(value: string) {
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
}
</script>
<template>
  <BusinessListPage variant="record" :loading="loading || reading" scrollable>
    <template #filters>
      <PayrollScope class="payroll-scope-panel" v-model:subject="subjectId" v-model:month="month" :subjects="subjects"
        :disabled="locked" return-to-current-company @refresh="refreshAccess">
        <el-button v-if="canWrite" type="primary" :disabled="locked" @click="importing = true">导入排班表</el-button>
        <el-button v-if="canWrite" :loading="exporting" :disabled="locked" @click="download">下载模板</el-button>
      </PayrollScope>
    </template>
    <template #feedback>
      <div class="schedule-tools">
        <el-alert v-if="error || failure" type="error" :closable="false" :title="error || failure">
          <el-button link type="primary" :disabled="locked" @click="refreshAccess">重新读取</el-button>
        </el-alert>
        <p v-if="feedback" class="saved" role="status">{{ feedback }}</p>
        <template v-if="subjectId && !error">
          <div class="schedule-row">
            <strong>本月排班</strong>
            <el-tag v-if="data" :type="data.sealed ? 'success' : canWrite ? 'primary' : 'info'">{{ data.sealed ? '已封账' : canWrite ? '可导入' : '只读' }}</el-tag>
            <el-input v-model="search" class="keyword" clearable :maxlength="80" :disabled="locked" placeholder="搜索姓名、工号" aria-label="搜索姓名、工号" @clear="find" @keyup.enter="find" />
            <el-button :disabled="locked || reading" @click="find">查询</el-button>
            <RouterLink :to="{ path: '/payroll/attendance', query: { ...range } }">考勤核对</RouterLink>
          </div>
          <p v-if="canWrite && data?.total">换班时只需导入调整的行，填写换班原因。原记录可在「变更记录」查看。</p>
        </template>
      </div>
    </template>
    <template #desktop-list>
      <el-table v-if="data" :data="data.items" row-key="id" :empty-text="keyword ? '没找到匹配的员工' : '本月还没有排班'">
        <el-table-column prop="workDate" label="日期" width="130" />
        <el-table-column label="员工" min-width="145"><template #default="{ row }"><b>{{ row.name }}</b><small>{{ row.employeeNo }}</small></template></el-table-column>
        <el-table-column prop="shift" label="班次" min-width="100" />
        <el-table-column label="排班时间" min-width="170"><template #default="{ row }">{{ time(row as ScheduleDay) }}</template></el-table-column>
        <el-table-column label="来源" min-width="150"><template #default="{ row }">{{ row.sheet }} · 第 {{ row.row }} 行</template></el-table-column>
        <el-table-column label="操作" fixed="right" width="108"><template #default="{ row }"><el-button link type="primary" @click="history(row as ScheduleDay)">变更记录</el-button></template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <MobileResultCard v-for="row in data?.items" :key="row.id">
        <template #title>{{ row.name }} · {{ row.employeeNo }}</template>
        <template #status>{{ row.workDate }}</template>
        <div>{{ row.shift }} {{ time(row) }}</div>
        <template #actions><el-button link type="primary" @click="history(row)">变更记录</el-button></template>
      </MobileResultCard>
      <el-empty v-if="data && !data.total" :description="keyword ? '没找到匹配的员工' : '本月还没有排班'" />
    </template>
    <template #pagination>
      <ListPagination v-if="data?.total" v-model:current-page="page" v-model:page-size="pageSize" :total="data.total" :disabled="locked" @change="list" />
    </template>
    <template #detail>
      <PayrollScheduleImport v-if="importing" ref="editor" :range="range" :company="company" @saved="saved" @close="importing = false" />
      <BusinessDetailDrawer v-if="selected" :model-value="true" title="变更记录" :loading="historyBusy"
        :subtitle="[company, selected.name, selected.employeeNo, selected.workDate].join(' · ')" @update:model-value="selected = undefined">
        <p v-if="historyError" role="alert">{{ historyError }} <el-button link type="primary" @click="history(selected)">重试</el-button></p>
        <section v-for="item in changes" :key="item.version" class="change-row">
          <strong>{{ item.before ? '换班' : '首次导入' }} · {{ item.operator }}</strong>
          <p>{{ item.before ? item.before + ' → ' : '' }}{{ item.after }}</p>
          <p v-if="item.reason">换班原因 · {{ item.reason }}</p>
          <small>{{ stamp(item.createdAt) }} · {{ item.sheet }} · 第 {{ item.row }} 行</small>
        </section>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.schedule-tools { padding: 14px 16px; }
.schedule-tools p { margin: 10px 0 0; font-size: 13px; color: var(--el-text-color-secondary); }
.schedule-tools .saved { color: var(--el-color-success-dark-2); margin: 0 0 12px; }
.schedule-row { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.schedule-row a { margin-left: auto; color: var(--el-color-primary); }
.keyword { width: 200px; }
small { display: block; color: var(--el-text-color-secondary); }
.change-row { border-bottom: 1px solid var(--el-border-color-lighter); padding: 12px 0; overflow-wrap: anywhere; }
@media (max-width: 768px) {
  .keyword { order: 1; width: calc(100% - 80px); }
  .schedule-row .el-button { order: 2; }
  .schedule-tools :deep(.el-input) { min-width: 0; }
}
</style>
