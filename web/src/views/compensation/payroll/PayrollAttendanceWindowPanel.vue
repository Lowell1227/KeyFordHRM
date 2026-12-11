<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { payrollApi, payrollError } from '@/api/payroll.api';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import { isLocalPreview } from '@/utils/preview-mode';
import type { PayrollAttendance, PayrollAttendanceReminder, PayrollAttendanceSources, PayrollAttendanceWindow, PayrollEmployee } from '@/types/payroll.types';

const props = defineProps<{ subjectId: string; month: string; canConfigure: boolean; canPayrollEdit: boolean;
  snapshot?: PayrollAttendance; latest?: PayrollAttendance; employees: PayrollEmployee[] }>();
const emit = defineEmits<{ sealAllowed: [boolean] }>();
const window = ref<PayrollAttendanceWindow>(), error = ref(''), notice = ref(''), saving = ref(false), open = ref(false);
const reminderOpen = ref(false), reminderBusy = ref(false), reminderError = ref(''), reminders = ref<PayrollAttendanceReminder[]>([]);
const mode = ref<'default' | 'override' | 'sources'>('default');
const defaultForm = ref<PayrollAttendanceWindow['default']>({ day: 3, time: null, reminderDays: 3 });
const monthForm = ref<NonNullable<PayrollAttendanceWindow['override']>>({ date: '', time: '', reminderDays: 3 });
const sourceForm = ref<PayrollAttendanceSources>({ makeupLink: null, remindersEnabled: false, overtime: null });
const phaseLabels = { unconfigured: '待设置截止时刻', before_reminders: '补卡开放', reminders: '可提醒', closed: '已截止' };
const reminderLabels: Record<string, string> = { accepted: '钉钉已受理', failed: '发送失败', unknown: '结果待核', cancelled: '已取消' };
const historicalCutoffUnknown = computed(() => !!window.value?.sealed && !window.value.originSnapshotId);
const corrections = computed(() => [...new Map([
  ...(window.value?.recordedCorrections ?? []), ...(props.latest?.payload.corrections ?? []),
].map(row => [row.key, row])).values()]);
const pending = computed(() => {
  const origin = window.value?.originSnapshotId;
  const rows = origin ? window.value?.frozenPendingMakeups : props.snapshot?.payload.cutoff?.pendingMakeups;
  return (rows ?? []).filter(row => !corrections.value.some(change => change.originalSnapshotId === (origin ?? props.snapshot?.id) &&
    change.employeeId === row.employeeId && change.workDate === row.workDate && change.processHash === row.processHash));
});
const name = (employeeId: string) => props.employees.find(person => person.id === employeeId)?.name ?? '该员工';
const format = (value?: string | null) => value ? new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
}).format(new Date(value)) : '待配置';
let revision = 0;
function sealAllowed(result: PayrollAttendanceWindow) {
  return result.phase === 'closed' || result.phase === 'unconfigured' && (result.sealed || isLocalPreview);
}
async function load() {
  const request = ++revision;
  try {
    const result = await payrollApi.attendanceWindow(props.subjectId, props.month);
    if (request === revision) { error.value = ''; window.value = result; emit('sealAllowed', sealAllowed(result)); }
  } catch (cause) { if (request === revision) error.value = await payrollError(cause); }
}
onMounted(() => { void load(); });
watch([() => props.latest?.version, () => props.latest?.sealedAt], () => { void load(); });

function edit() {
  if (!window.value) return;
  defaultForm.value = { ...window.value.default };
  const defaults = defaultForm.value;
  monthForm.value = window.value.override ? { ...window.value.override }
    : { date: '', time: defaults.time ?? '', reminderDays: defaults.reminderDays };
  sourceForm.value = { ...window.value.sources, overtime: window.value.sources.overtime && { ...window.value.sources.overtime } };
  mode.value = 'default'; notice.value = ''; error.value = ''; open.value = true;
}
function overtime(enabled: string | number | boolean) {
  sourceForm.value.overtime = enabled === true
    ? { compensationComponent: '', payValue: '', timeOffValue: '', finalHoursField: '', finalUnit: 'hour' } : null;
}
async function save(removeOverride = false) {
  if (saving.value || !window.value) return;
  saving.value = true; error.value = '';
  const source = sourceForm.value, time = defaultForm.value.time || null;
  const sourcePayload = { ...source, makeupLink: source.makeupLink?.trim() || null,
    overtime: source.overtime && { ...source.overtime, finalStartsAtField: source.overtime.finalStartsAtField || undefined,
      finalEndsAtField: source.overtime.finalEndsAtField || undefined } };
  try {
    window.value = await payrollApi.saveAttendanceWindow({
      subjectId: props.subjectId, month: props.month, expectedRevision: window.value.revision,
      ...(mode.value === 'default' ? { default: { ...defaultForm.value, time } }
        : mode.value === 'override' ? { override: removeOverride ? null : monthForm.value }
          : { sources: sourcePayload }),
    });
    emit('sealAllowed', sealAllowed(window.value));
    open.value = false; notice.value = '考勤窗口设置已保存';
  } catch (cause) {
    error.value = await payrollError(cause);
    await loadWindowAfterConflict(cause);
  } finally { saving.value = false; }
}
async function loadWindowAfterConflict(cause: unknown) {
  if ((cause as { response?: { status?: number } } | null)?.response?.status !== 409) return;
  const message = error.value;
  await load();
  open.value = false;
  error.value = message;
}
async function loadReminders(retry = false) {
  reminderOpen.value = true; reminderBusy.value = true; reminderError.value = '';
  try {
    reminders.value = await (retry ? payrollApi.retryAttendanceReminders(props.subjectId, props.month)
      : payrollApi.attendanceReminders(props.subjectId, props.month));
  } catch (cause) { reminderError.value = await payrollError(cause); }
  finally { reminderBusy.value = false; }
}
</script>

<template>
  <section v-if="window || error" class="attendance-window" aria-label="考勤窗口">
    <div v-if="window" class="window-summary">
      <span><strong>补卡与封账截止</strong> {{ historicalCutoffUnknown ? '历史时点待核实' : format(window.cutoffAt) }}<template v-if="!historicalCutoffUnknown && window.cutoffAt">（北京时间）</template></span>
      <el-tag size="small" type="info">{{ historicalCutoffUnknown ? '已封账' : phaseLabels[window.phase] }}</el-tag>
      <el-button v-if="canConfigure" link type="primary" @click="edit">设置考勤窗口</el-button>
      <el-button link type="primary" @click="loadReminders()">提醒记录</el-button>
    </div>
    <p v-if="notice" role="status" class="window-note">{{ notice }}</p>
    <el-alert v-if="error && !open" :title="error" type="warning" :closable="false" />
    <p v-if="window?.phase === 'unconfigured' && !historicalCutoffUnknown" class="window-note">默认次月 {{ window.default.day }} 日。设置具体时刻后启用自动封账和提醒窗口。</p>
    <p v-else-if="window?.phase === 'closed' && !window.sealed" class="window-note">系统会封存符合条件的版本。仍有缺项时，请先补取考勤或核对异常。</p>
    <div v-if="corrections.length || pending.length" class="window-differences">
      <span v-for="row in pending" :key="row.processHash + row.workDate">{{ name(row.employeeId) }} · {{ row.workDate }} · 在途补卡，等待钉钉终审
        <template v-if="row.approvalReference"> · 原单 {{ row.approvalReference }}</template>
      </span>
      <span v-for="row in corrections" :key="row.key">
        {{ name(row.employeeId) }} · {{ row.workDate }} · {{ row.status === 'approved' ? '封账后补卡通过，待复核差异' : '补卡驳回或撤回，沿用原封账结果' }}
        <template v-if="row.approvalReference"> · 原单 {{ row.approvalReference }}</template>
      </span>
      <template v-if="corrections.some(row => row.status === 'approved')">
        <router-link v-if="canPayrollEdit" :to="{ path: '/payroll/batches', query: { subjectId, month } }">前往原工资批次核对更正或补差</router-link>
        <span v-else>请交由薪酬经办核对原工资批次及更正差异。</span>
      </template>
    </div>

    <BusinessDetailDrawer v-model="open" title="设置考勤窗口" :saving="saving">
      <el-tabs v-model="mode">
        <el-tab-pane name="default" label="公司默认" />
        <el-tab-pane name="override" label="本月调整" :disabled="window?.sealed" />
        <el-tab-pane name="sources" label="钉钉来源" />
      </el-tabs>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <el-form label-position="top" :disabled="saving">
        <template v-if="mode === 'default'">
          <el-form-item label="次月截止日期"><el-input-number v-model="defaultForm.day" :min="1" :max="31" :precision="0" /></el-form-item>
          <el-form-item label="截止时刻（北京时间）"><el-time-picker :model-value="defaultForm.time ?? ''" value-format="HH:mm" format="HH:mm" placeholder="选择时刻"
            @update:model-value="defaultForm.time = typeof $event === 'string' ? $event : null" /></el-form-item>
          <el-form-item label="截止前多少天开始提醒"><el-input-number v-model="defaultForm.reminderDays" :min="1" :max="31" :precision="0" /></el-form-item>
        </template>
        <template v-else-if="mode === 'override'">
          <el-form-item label="本次截止日期"><el-date-picker v-model="monthForm.date" type="date" value-format="YYYY-MM-DD" /></el-form-item>
          <el-form-item label="截止时刻（北京时间）"><el-time-picker v-model="monthForm.time" value-format="HH:mm" format="HH:mm" /></el-form-item>
          <el-form-item label="截止前多少天开始提醒"><el-input-number v-model="monthForm.reminderDays" :min="1" :max="31" :precision="0" /></el-form-item>
        </template>
        <template v-else>
          <el-form-item label="已核实的钉钉补卡表单链接"><el-input :model-value="sourceForm.makeupLink ?? ''" placeholder="https://"
            @update:model-value="sourceForm.makeupLink = $event" /></el-form-item>
          <el-form-item label="在窗口内提醒员工本人"><el-switch v-model="sourceForm.remindersEnabled" :disabled="isLocalPreview" /></el-form-item>
          <p class="window-note">每月 3 次，按缺卡记录计次。已用、占用与剩余额度在钉钉补卡页核对。</p>
          <el-form-item label="配置已核实的加班字段"><el-switch :model-value="!!sourceForm.overtime" @change="overtime" /></el-form-item>
          <template v-if="sourceForm.overtime">
            <el-form-item label="终审补偿方式的组件 ID 或别名"><el-input v-model="sourceForm.overtime.compensationComponent" /></el-form-item>
            <el-form-item label="加班费的钉钉选项值"><el-input v-model="sourceForm.overtime.payValue" /></el-form-item>
            <el-form-item label="转调休的钉钉选项值"><el-input v-model="sourceForm.overtime.timeOffValue" /></el-form-item>
            <el-form-item label="考勤核定时长字段"><el-input v-model="sourceForm.overtime.finalHoursField" /></el-form-item>
            <el-form-item label="考勤核定时长单位"><el-select v-model="sourceForm.overtime.finalUnit"><el-option value="hour" label="小时" /><el-option value="minute" label="分钟" /></el-select></el-form-item>
            <el-form-item label="核定开始时间字段（选填）"><el-input v-model="sourceForm.overtime.finalStartsAtField" /></el-form-item>
            <el-form-item label="核定结束时间字段（选填）"><el-input v-model="sourceForm.overtime.finalEndsAtField" /></el-form-item>
          </template>
        </template>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="open = false">取消</el-button>
        <el-button v-if="mode === 'override' && window?.override" :disabled="saving" @click="save(true)">恢复公司默认</el-button>
        <el-button :loading="saving" type="primary" @click="save()">保存考勤窗口</el-button>
      </template>
    </BusinessDetailDrawer>

    <BusinessDetailDrawer v-model="reminderOpen" title="缺卡提醒记录" :saving="reminderBusy">
      <p class="window-note" v-if="isLocalPreview">当前预览关闭外部提醒。</p>
      <el-alert v-if="reminderError" :title="reminderError" type="error" :closable="false" />
      <el-table :data="reminders" v-loading="reminderBusy" empty-text="暂无缺卡提醒记录">
        <el-table-column label="员工" min-width="90"><template #default="{ row }">{{ name(row.employeeId) }}</template></el-table-column>
        <el-table-column label="状态" min-width="100"><template #default="{ row }">{{ reminderLabels[row.status] || row.status }}</template></el-table-column>
        <el-table-column label="记录时间" min-width="140"><template #default="{ row }">{{ format(row.acceptedAt ?? row.createdAt) }}</template></el-table-column>
      </el-table>
      <template #footer>
        <el-button :disabled="reminderBusy" @click="reminderOpen = false">关闭</el-button>
        <el-button v-if="!isLocalPreview && window?.phase === 'reminders' && reminders.some(row => row.status === 'failed')" :loading="reminderBusy" @click="loadReminders(true)">重试未发出的提醒</el-button>
        <el-button :loading="reminderBusy" @click="loadReminders()">刷新记录</el-button>
      </template>
    </BusinessDetailDrawer>
  </section>
</template>

<style scoped>
.attendance-window { padding: 8px 0; }
.window-summary { display: flex; align-items: center; gap: 6px 12px; flex-wrap: wrap; }
.window-note { color: var(--el-text-color-secondary); font-size: .875rem; margin: 6px 0; }
.window-differences { display: grid; gap: 5px; padding-top: 6px; }
.window-differences a { color: var(--el-color-primary); }
</style>
