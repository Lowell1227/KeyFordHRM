<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { exportAttendanceReport, readAttendanceReport, type AttendanceReport, type ReportDay, type ReportPerson } from '@/api/payroll-attendance-report.api';

const props = defineProps<{ subjectId: string; month: string; version: number; sealed: boolean | null; canExport: boolean; canPayrollEdit: boolean }>();
const emit = defineEmits<{ inspect: [employeeId: string, workDate: string] }>();
const auth = useAuthStore();
const report = shallowRef<AttendanceReport>(), selected = shallowRef<ReportPerson>();
const loading = ref(false), error = ref(''), page = ref(1), search = ref(''), pendingOnly = ref(false);
const exporting = ref(false), exportOpen = ref(false), password = ref(''), passwordError = ref(''), exportError = ref('');
const allowExport = computed(() => props.canExport && auth.user?.loginMode === 'formal' && props.version > 0
  && report.value?.exportBlockedReason === null && report.value.rows.some(person => person.days.some(day => day.received)));
const metrics = [
  ['units', '应勤单位'], ['normal', '正常出勤'], ['leave', '请假'], ['overtime', '加班'], ['outing', '外出'], ['trip', '出差'],
  ['missing', '缺卡（条）'], ['late', '迟到'], ['early', '早退'], ['makeup', '补卡'], ['absence', '缺勤'],
] as const;
const matches = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return (report.value?.rows ?? []).filter(row => (!pendingOnly.value || row.pending)
    && (!keyword || [row.name, row.employeeNo].some(value => value?.toLowerCase().includes(keyword))));
});
const visible = computed(() => matches.value.slice((page.value - 1) * 20, page.value * 20));
const detailRows = computed(() => selected.value?.days ?? []);
const tableRows = computed<(ReportDay | ReportPerson)[]>(() => selected.value ? detailRows.value : visible.value);
watch([search, pendingOnly], () => { page.value = 1; });
let generation = 0;
function closeExport() {
  exportOpen.value = false;
  password.value = passwordError.value = exportError.value = '';
}
watch(allowExport, allowed => { if (!allowed) closeExport(); }, { flush: 'sync' });
async function load() {
  const request = ++generation;
  report.value = selected.value = undefined;
  loading.value = true;
  error.value = '';
  try {
    const result = await readAttendanceReport(props.subjectId, props.month, props.version);
    if (props.sealed !== null && result.sealed !== props.sealed) throw new Error('考勤封账状态已变化，请刷新本页后核对');
    if (request === generation) report.value = result;
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) error.value = message;
  } finally { if (request === generation) loading.value = false; }
}
onMounted(load);
onScopeDispose(() => { generation++; closeExport(); });
async function download() {
  const data = report.value, request = generation;
  if (!data || exporting.value || !allowExport.value) return;
  if (!password.value.trim() || password.value.length < 4 || password.value.length > 64) {
    passwordError.value = '请设置 4 至 64 位的独立文件密码';
    return;
  }
  exporting.value = true;
  exportError.value = '';
  try {
    const file = await exportAttendanceReport(data, password.value);
    if (request !== generation || !allowExport.value || data !== report.value) return;
    const link = document.createElement('a'), url = URL.createObjectURL(file);
    link.href = url;
    link.download = data.month + '-考勤月报-第' + data.version + '版-' + (data.sealed ? '已封账' : '未封账') + '.xlsx';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    closeExport();
  } catch (cause) {
    const message = await payrollError(cause);
    if (request === generation) exportError.value = message;
  } finally { password.value = ''; exporting.value = false; }
}
</script>
<template>
  <section class="attendance-report" data-testid="attendance-report" aria-label="员工月报" :aria-busy="loading">
    <p v-if="loading" role="status">正在读取考勤月报…</p>
    <el-alert v-else-if="error" type="error" :closable="false" :title="error">
      <el-button link type="primary" @click="load">重新读取月报</el-button>
    </el-alert>
    <template v-else-if="report">
      <div class="report-toolbar">
        <template v-if="selected">
          <el-button @click="selected = undefined">返回月报</el-button>
          <strong>{{ selected.name }} · {{ selected.employeeNo ?? '未登记工号' }}</strong>
          <span>待核 {{ selected.pending }} 日</span>
        </template>
        <template v-else>
          <el-input v-model="search" placeholder="姓名或工号" aria-label="搜索月报员工" clearable />
          <el-checkbox v-model="pendingOnly">只看待核人员</el-checkbox>
          <span>共 {{ matches.length }} 人</span>
          <el-button v-if="allowExport" @click="exportOpen = true">导出考勤月报</el-button>
        </template>
      </div>
      <div class="report-basis">
        <div>
          <strong>{{ report.sealed ? '原封账依据' : '考勤依据' }}</strong>
          {{ report.version ? '考勤第 ' + report.version + ' 版' : '尚未同步' }} · {{ report.sealed ? '已封账' : '未封账' }}
          <span v-if="report.sealed"> · 仅考勤记录按原版汇总。缺少当时的档案和排班快照，无法还原原封账表。</span>
        </div>
        <div>
          <strong>当前资料差异</strong>
          <span v-if="report.version">名单新增 {{ report.comparison.addedDays }} 人日，移出 {{ report.comparison.removedDays }} 人日。</span>
          姓名、工号和部门排班取当前资料。
        </div>
        <div>
          <strong>差异核对</strong>
          {{ report.comparison.pendingDays ? report.comparison.pendingDays + ' 人日待核' : '可见人日暂无待核项' }} · 审批差异请另查「审批核对结果」中的最新考勤。
        </div>
        <div v-if="report.sealed">
          原封账记录保留。发现差异请核实来源，由考勤经办同步新版本。
          <RouterLink v-if="canPayrollEdit" :to="{ path: '/payroll/batches', query: { subjectId, month } }">前往原工资批次核对更正或补差</RouterLink>
          <span v-else>涉及工资时请交由薪酬经办核对原工资批次及更正差异。</span>
        </div>
        <div v-if="report.version && sealed === null">该版本可逐日核对。原始日明细仅在最近 50 版中显示。</div>
      </div>
      <p class="caption">应勤单位取考勤工作日历。时长按小时汇总，正常出勤不含补卡，请假未单列调休。“—”表示暂无数据。</p>
      <el-alert v-if="report.exportBlockedReason" type="warning" :closable="false" :title="report.exportBlockedReason" />
      <el-alert v-for="message in report.warnings" :key="message" type="warning" :closable="false" :title="message" />
      <div class="desktop-result-table">
        <el-table :key="selected?.employeeId ?? 'month'" :data="tableRows" max-height="570" empty-text="没有符合条件的员工">
          <template v-if="selected">
            <el-table-column prop="workDate" label="日期" width="120" fixed="left" />
            <el-table-column prop="shift" label="当前部门排班" min-width="175" />
            <el-table-column label="考勤要求" width="105">
              <template #default="{ row }">{{ row.required === null ? '待核' : row.required ? '应出勤' : '无需正常出勤' }}</template>
            </el-table-column>
            <el-table-column label="核对状态" min-width="165">
              <template #default="{ row }">{{ row.reasons.join('、') || '已记录' }}</template>
            </el-table-column>
          </template>
          <template v-else>
            <el-table-column label="员工" min-width="145" fixed="left">
              <template #default="{ row }">{{ row.name }}<div class="caption">{{ row.employeeNo ?? '未登记工号' }}</div></template>
            </el-table-column>
            <el-table-column label="核对状态" min-width="108">
              <template #default="{ row }"><el-tag :type="row.pending ? 'warning' : 'info'">{{ row.pending ? row.pending + ' 日待核' : '已记录' }}</el-tag></template>
            </el-table-column>
            <el-table-column label="当前工作班" width="108" align="right">
              <template #default="{ row }">{{ row.scheduled ?? '—' }}</template>
            </el-table-column>
          </template>
          <el-table-column v-for="[key, label] in metrics" :key="key" :label="label" :min-width="key === 'missing' ? 105 : 90" align="right">
            <template #default="{ row }">{{ row[key] ?? '—' }}</template>
          </el-table-column>
          <el-table-column v-if="!selected || sealed !== null" label="操作" width="96" fixed="right">
            <template #default="{ row }">
              <el-button v-if="!selected" link type="primary" @click="selected = visible.find(person => person.employeeId === row.employeeId)">逐日核对</el-button>
              <el-button v-else-if="row.received" link type="primary" @click="emit('inspect', selected.employeeId, row.workDate)">日明细</el-button>
              <span v-else>待同步</span>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <div class="mobile-result-list">
        <template v-if="!selected">
          <MobileResultCard v-for="person in visible" :key="person.employeeId">
            <template #title>{{ person.name }} · {{ person.employeeNo ?? '未登记工号' }}</template>
            <template #status>{{ person.pending ? person.pending + ' 日待核' : '已记录' }}</template>
            <div>当前工作班 {{ person.scheduled ?? '—' }} · 应勤单位 {{ person.units ?? '—' }}</div>
            <div>正常出勤 {{ person.normal ?? '—' }} · 缺卡 {{ person.missing ?? '—' }} 条</div>
            <details><summary>更多时长</summary><div v-for="[key, label] in metrics.slice(2).filter(([field]) => field !== 'missing')" :key="key">{{ label }} {{ person[key] ?? '—' }}</div></details>
            <template #actions><el-button link type="primary" @click="selected = person">逐日核对</el-button></template>
          </MobileResultCard>
          <el-empty v-if="!visible.length" description="没有符合条件的员工" />
        </template>
        <template v-else>
          <MobileResultCard v-for="day in detailRows" :key="day.workDate">
            <template #title>{{ day.workDate }}</template>
            <template #status>{{ day.required === null ? '要求待核' : day.required ? '应出勤' : '无需正常出勤' }}</template>
            <div>当前部门排班 · {{ day.shift }}</div>
            <div>应勤单位 {{ day.units ?? '—' }} · 正常出勤 {{ day.normal ?? '—' }}</div>
            <div>{{ day.reasons.join('、') || '已记录' }}</div>
            <details v-if="day.received"><summary>更多记录</summary><div v-for="[key, label] in metrics.slice(2)" :key="key">{{ label }} {{ day[key] ?? '—' }}</div></details>
            <template v-if="day.received && sealed !== null" #actions><el-button link type="primary" @click="emit('inspect', selected.employeeId, day.workDate)">日明细</el-button></template>
          </MobileResultCard>
        </template>
      </div>
      <el-pagination v-if="!selected && matches.length > 20" v-model:current-page="page" small :total="matches.length" :page-size="20"
        :pager-count="5" layout="prev, pager, next" />
    </template>
    <el-dialog v-if="allowExport" v-model="exportOpen" title="导出考勤月报" width="min(420px, 94vw)" append-to-body
      :show-close="!exporting" :close-on-click-modal="false" :close-on-press-escape="!exporting" @closed="closeExport">
      <p>{{ month }} · 考勤第 {{ report?.version }} 版 · {{ report?.sealed ? '已封账' : '未封账' }}</p>
      <p>导出所选公司全部 {{ report?.rows.length }} 名员工的月报和逐日明细，包含待核记录。姓名、工号和排班取当前资料。<span v-if="report?.sealed">无法还原原封账表，仅供核对。</span></p>
      <el-alert v-if="exportError" type="error" :title="exportError" :closable="false" />
      <el-form label-position="top" @submit.prevent="download">
        <el-form-item label="Excel 独立文件密码" :error="passwordError">
          <el-input v-model="password" type="password" autocomplete="new-password" :disabled="exporting" @input="passwordError = ''" />
        </el-form-item>
      </el-form>
      <template #footer><el-button :disabled="exporting" @click="closeExport">取消</el-button><el-button type="primary" :loading="exporting" @click="download">下载加密表格</el-button></template>
    </el-dialog>
  </section>
</template>
<style scoped>
.attendance-report { min-width: 0; overflow-wrap: anywhere; }
.report-toolbar { display: flex; align-items: center; gap: 8px 14px; flex-wrap: wrap; padding: 12px 14px 0; font-size: 13px; }
.report-toolbar .el-input { width: 190px; max-width: 100%; }
.report-basis { margin: 10px 14px 0; font-size: 13px; line-height: 1.7; color: var(--el-text-color-regular); }
.report-basis strong { margin-right: 6px; color: var(--el-text-color-primary); }
.report-basis a { color: var(--el-color-primary); }
.caption { font-size: 13px; line-height: 1.6; color: var(--el-text-color-secondary); }
p.caption { margin: 8px 14px 12px; }
.el-pagination { padding: 12px; justify-content: flex-end; }
details { margin-top: 4px; }
summary { color: var(--el-color-primary); cursor: pointer; }
</style>
