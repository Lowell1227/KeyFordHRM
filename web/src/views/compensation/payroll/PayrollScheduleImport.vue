<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import { ElMessageBox } from 'element-plus';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import { payrollError } from '@/api/payroll.api';
import { scheduleApi, type SchedulePreview, type ScheduleRange, type ScheduleTotals } from '@/api/payroll-schedule.api';

const props = defineProps<{ company: string; range: ScheduleRange }>();
const emit = defineEmits<{ close: []; saved: [totals: ScheduleTotals] }>();
const actionLabels = { added: '新增', changed: '调整', unchanged: '不变', error: '有误' };
const fileInput = ref<HTMLInputElement>();
const file = shallowRef<File>();
const result = shallowRef<SchedulePreview>();
const operation = ref<'preview' | 'confirm'>();
const problem = ref('');
const issuesOnly = ref(false);
const page = ref(1), pageSize = ref(20);
const filtered = computed(() => {
  const rows = result.value?.rows ?? [];
  return issuesOnly.value ? rows.filter(row => row.errors.length) : rows;
});
const slice = computed(() => filtered.value.slice((page.value - 1) * pageSize.value, page.value * pageSize.value));
const busy = computed(() => !!operation.value);
async function inspect() {
  if (busy.value || !file.value) return;
  result.value = undefined;
  problem.value = '';
  page.value = 1;
  if (!/\.xlsx$/i.test(file.value.name) || file.value.size > 5 * 1024 * 1024) {
    problem.value = '请选择不超过 5 MB 的 .xlsx 排班表';
    return;
  }
  operation.value = 'preview';
  try {
    result.value = await scheduleApi.preview(props.range, file.value);
    issuesOnly.value = result.value.summary.errors > 0;
  } catch (e) { problem.value = await payrollError(e); }
  finally { operation.value = undefined; }
}
function choose(event: Event) {
  const input = event.target as HTMLInputElement;
  if (!input.files?.length || busy.value) return;
  file.value = input.files[0];
  input.value = '';
  void inspect();
}
async function save() {
  if (busy.value || !result.value?.canConfirm || !file.value) return;
  operation.value = 'confirm';
  problem.value = '';
  try {
    const totals = await scheduleApi.confirm(props.range, file.value, result.value.previewHash);
    emit('saved', totals);
  } catch (e) {
    problem.value = (await payrollError(e)) + '。请重新预览，核对已保存的排班后再导入。';
    result.value = undefined;
  } finally { operation.value = undefined; }
}
async function mayClose() {
  if (busy.value) return false;
  if (!result.value?.canConfirm) return true;
  try {
    await ElMessageBox.confirm('当前预览还没有保存。', '退出导入？', { confirmButtonText: '退出导入', cancelButtonText: '继续核对' });
    return true;
  } catch { return false; }
}
defineExpose({ mayClose });
async function close() { if (await mayClose()) emit('close'); }
</script>

<template>
  <BusinessDetailDrawer :model-value="true" title="导入排班表" variant="wide" :saving="busy"
    :subtitle="company + ' · ' + range.month" :before-close="close">
    <div class="file-row">
      <input ref="fileInput" type="file" hidden accept=".xlsx" aria-label="选择排班文件" @change="choose" />
      <el-button type="primary" plain :disabled="busy" @click="fileInput?.click()">{{ file ? '重新选择文件' : '选择 Excel 文件' }}</el-button>
      <span>{{ file?.name || '支持多张部门表，文件不超过 5 MB' }}</span>
      <el-button v-if="file && !result" :loading="operation === 'preview'" @click="inspect">重新预览</el-button>
    </div>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <p v-if="!result">每人每天一行。跨天班次填上班日期，休息日填「休息」。调整班次请填写换班原因。</p>
    <template v-else>
      <p>共 {{ result.sheets.length }} 张表 · {{ result.rows.length }} 行。只更新表内的员工和日期。</p>
      <div class="file-row" data-testid="schedule-preview-counts">
        <el-tag type="primary">新增 {{ result.summary.added }}</el-tag>
        <el-tag type="warning">调整 {{ result.summary.changed }}</el-tag>
        <el-tag type="info">不变 {{ result.summary.unchanged }}</el-tag>
        <el-tag v-if="result.summary.errors" type="danger">有误 {{ result.summary.errors }}</el-tag>
        <el-checkbox v-if="result.summary.errors" v-model="issuesOnly" @change="page = 1">只看错误</el-checkbox>
      </div>
      <p v-if="result.sealed" class="problem" role="alert">本月考勤已封账，不能导入。</p>
      <p v-else-if="result.summary.errors" class="problem" role="alert">未保存。请按表名和行号修改 Excel，再重新选择文件。</p>
      <p v-else-if="!result.canConfirm" role="status">排班与现有记录一致。</p>
      <ul class="preview">
        <li v-for="(row, index) in slice" :key="index">
          <span>{{ row.sheet }} · 第 {{ row.row }} 行</span>
          <span><b>{{ row.name }}</b> {{ row.employeeNo }}</span>
          <span>{{ row.workDate }}</span>
          <span><span v-if="row.before && row.action === 'changed'">{{ row.before }} → </span>{{ row.after }}
            <small v-if="row.reason">{{ row.reason }}</small>
          </span>
          <b :class="{ problem: row.errors.length }">{{ actionLabels[row.action] }}</b>
          <span v-for="(issue, i) in row.errors" :key="i" class="problem issue">{{ issue.field }} · {{ issue.message }}</span>
        </li>
      </ul>
      <ListPagination v-if="filtered.length > pageSize" v-model:current-page="page" v-model:page-size="pageSize" :total="filtered.length" />
    </template>
    <template #footer>
      <el-button :disabled="busy" @click="close">取消</el-button>
      <el-button type="primary" :disabled="!result?.canConfirm || busy" :loading="operation === 'confirm'" @click="save">确认导入</el-button>
    </template>
  </BusinessDetailDrawer>
</template>

<style scoped>
.file-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; overflow-wrap: anywhere; }
.preview { padding: 0; list-style: none; }
.preview li { display: grid; grid-template-columns: 1.2fr 1.2fr 112px 2fr 48px; gap: 10px; padding: 12px 0; border-top: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere; }
.preview small { display: block; color: var(--el-text-color-secondary); }
.problem { color: var(--el-color-danger-dark-2); }
.issue { grid-column: 1 / -1; }
@media (max-width: 768px) {
  .preview li { grid-template-columns: 1fr 1fr; }
  .preview li > b { grid-row: 1; grid-column: 2; justify-self: end; }
  .preview li > span:nth-child(4) { grid-column: 1 / -1; }
}
</style>
