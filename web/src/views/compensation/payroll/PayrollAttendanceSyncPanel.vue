<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import type { ConfigurationTarget } from '@/router/configuration-targets';
import type { AttendanceSyncPlan, PayrollAttendanceSyncJob, PayrollEmployee } from '@/types/payroll.types';
import { attendanceSyncDays, attendanceSyncProgress } from './payroll-attendance-review';
const props = defineProps<{ jobs: PayrollAttendanceSyncJob[]; busy: boolean; error: string; employees?: PayrollEmployee[] }>();
const emit = defineEmits<{ cancel: [PayrollAttendanceSyncJob]; retry: [PayrollAttendanceSyncJob]; refresh: []; inspect: [{ employeeId: string; workDate: string }] }>();
const current = computed(() => props.jobs[0]);
const counts = computed(() => attendanceSyncProgress(current.value));
const dayIssues = computed(() => attendanceSyncDays(current.value));
const issuePage = ref(1), issueFilter = ref('all');
const filteredDays = computed(() => dayIssues.value.filter(day => issueFilter.value === 'all' || day.kind === issueFilter.value));
const visibleDays = computed(() => filteredDays.value.slice((issuePage.value - 1) * 10, issuePage.value * 10));
watch([() => current.value?.id, issueFilter], () => { issuePage.value = 1; });
watch(() => filteredDays.value.length, () => { issuePage.value = Math.min(issuePage.value, Math.max(1, Math.ceil(filteredDays.value.length / 10))); });
const employeeName = (id: string) => props.employees?.find(person => person.id === id)?.name || '员工姓名待核对';
const planSources = { schedule: '排班计划', punch: '打卡基准', daily: '日明细', original: '原班次' } as const;
function differs(plan: AttendanceSyncPlan, source: keyof typeof planSources) {
  // The original shift is a reference only. Never choose a time to apply to payroll.
  if (source === 'original' || !plan[source]) return false;
  const times = [plan.schedule, plan.punch, plan.daily].filter(Boolean);
  return times.length > 1 && times.filter(value => value === plan[source]).length === 1;
}
const labels: Record<PayrollAttendanceSyncJob['status'], string> = { queued: '等待同步', processing: '正在同步', completed: '同步完成', blocked: '待核对', failed: '同步未完成', cancelled: '已停止' };
const time = (date: string) => new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short', hour12: false }).format(new Date(date));
const progress = computed(() => current.value?.totalCells ? Math.min(100, Math.floor(current.value.completedCells * 100 / current.value.totalCells)) : 0);
const issueSettings = new Map<string, ConfigurationTarget>([
  ['ACCESS_BLOCKED', 'payroll-access'], ['SCOPE_REQUIRED', 'payroll-standards'],
  ['CALENDAR_REQUIRED', 'payroll-rules'], ['MAPPINGS_REQUIRED', 'payroll-rules'],
  ['APPROVAL_TYPE_UNMAPPED', 'payroll-rules'], ['DAY_CONVERSION_REQUIRED', 'payroll-rules'],
  ['CONFIGURATION_REQUIRED', 'payroll-attendance'], ['IDENTITY_REQUIRED', 'payroll-attendance'],
  ['IDENTITY_UNVERIFIED', 'payroll-attendance'], ['WORKFLOW_PERMISSION_UNCONFIRMED', 'payroll-attendance'],
]);
const configurationIssues = computed(() => current.value?.issues.filter(item => !item.employeeId || !item.workDate)
  .map(item => ({ ...item, setting: issueSettings.get(item.code) })) ?? []);
</script>
<template>
  <el-alert v-if="error" :title="error" type="error" :closable="false">
    <ConfigurationLink v-if="error === '真实钉钉考勤同步尚未开放，预览仅使用虚构数据'" setting="payroll-attendance" />
  </el-alert>
  <template v-if="current">
    <div class="sync-status"><strong>{{ labels[current.status] }}</strong><span>已覆盖 {{ counts.covered }} / 应取 {{ counts.total }} 人日</span></div>
    <el-progress :percentage="progress" :status="current.status === 'completed' ? 'success' : ['blocked', 'failed'].includes(current.status) ? 'warning' : undefined" />
    <div class="sync-counts"><span>待补取 {{ counts.fetch }} 人日</span><span>待核对 {{ counts.review }} 人日</span></div>
    <p class="sync-updated">更新于 {{ time(current.updatedAt) }}</p>
    <ul v-if="configurationIssues.length" class="sync-issues">
      <li v-for="(issue, index) in configurationIssues" :key="`${issue.code}:${index}`">
        {{ issue.message }} <ConfigurationLink v-if="issue.setting" :setting="issue.setting" :subject-id="current.subjectId" :month="current.month" />
        <code v-if="issue.mappingKey">{{ issue.mappingKey }}</code>
      </li>
    </ul>
    <template v-if="dayIssues.length">
      <el-select v-model="issueFilter" aria-label="同步问题类别" class="sync-filter"><el-option value="all" label="全部待办人日" /><el-option value="fetch" label="待补取" /><el-option value="review" label="待核对" /></el-select>
      <ul v-if="visibleDays.length" class="sync-days">
        <li v-for="day in visibleDays" :key="`${day.employeeId}:${day.workDate}`">
          <div class="sync-day-heading">
            <strong>{{ employeeName(day.employeeId) }}</strong>
            <span>{{ day.workDate }}</span>
            <el-tag size="small" :type="day.kind === 'fetch' ? 'info' : 'warning'">{{ day.kind === 'fetch' ? '待补取' : '待核对' }}</el-tag>
          </div>
          <div class="sync-day-notes">
            <p v-for="(issue, index) in day.issues" :key="`${issue.code}:${index}`">
              {{ issue.message }}
              <code v-if="issue.mappingKey">{{ issue.mappingKey }}</code>
              <ConfigurationLink v-if="issueSettings.get(issue.code)" :setting="issueSettings.get(issue.code)!" :subject-id="current.subjectId" :month="current.month" />
            </p>
          </div>
          <details v-if="day.plans.length" class="sync-plan">
            <summary>对照计划时刻</summary>
            <div class="sync-plan-table">
              <table aria-label="计划时刻对照">
                <thead>
                  <tr>
                    <th scope="col">来源</th>
                    <th v-for="(plan, index) in day.plans" :key="index" scope="col">{{ plan.checkType === 'OnDuty' ? '上班' : '下班' }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(label, key) in planSources" :key="key">
                    <th scope="row">{{ label }}</th>
                    <td v-for="(plan, index) in day.plans" :key="index" :class="{ 'plan-difference': differs(plan, key) }">
                      {{ plan[key] || '—' }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p>计划时刻为北京时间，不能据此判定迟到或早退。</p>
          </details>
          <el-button class="sync-inspect" link type="primary" :disabled="busy" @click="emit('inspect', day)">核对当日依据</el-button>
        </li>
      </ul>
      <p v-else class="sync-updated">当前筛选下暂无待办人日</p>
      <el-pagination v-if="filteredDays.length > 10" v-model:current-page="issuePage" :page-size="10" :total="filteredDays.length" layout="prev, pager, next" :pager-count="5" small />
    </template>
    <div class="sync-actions">
      <el-button v-if="current.canCancel" :disabled="busy" @click="emit('cancel', current)">停止同步</el-button>
      <el-button v-if="current.canRetry" type="primary" :disabled="busy" @click="emit('retry', current)">
        {{ counts.review && !counts.fetch ? '更正后重新同步' : '补取未完成人日' }}
      </el-button>
      <el-button :disabled="busy" @click="emit('refresh')">刷新状态</el-button>
    </div>
    <el-collapse v-if="jobs.length > 1"><el-collapse-item title="历史同步"><div v-for="job in jobs.slice(1)" :key="job.id" class="sync-history"><span>{{ time(job.createdAt) }}</span><span>{{ labels[job.status] }}</span><span>{{ job.completedCells }} / {{ job.totalCells }} 人日</span></div></el-collapse-item></el-collapse>
  </template>
  <el-empty v-else-if="!error" :description="busy ? '正在读取同步状态' : '尚无同步记录'" />
</template>
<style scoped>
.sync-status, .sync-actions, .sync-history { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.sync-status { justify-content: space-between; margin: 16px 0; }
.sync-updated { color: var(--el-text-color-secondary); font-size: 12px; }
.sync-actions { margin: 18px 0; }
.sync-actions .el-button { margin: 0; }
.sync-issues { padding-left: 20px; overflow-wrap: anywhere; }
.sync-issues li { margin: 8px 0; }
code { display: block; padding: 4px 0; font-size: 12px; }
.sync-history { padding: 8px 0; border-bottom: 1px solid var(--el-border-color-lighter); font-size: 12px; }
.sync-counts, .sync-day-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
.sync-counts { margin-top: 12px; font-size: 13px; }
.sync-filter { width: 200px; max-width: 100%; }
.sync-days { list-style: none; padding: 0; margin: 8px 0; }
.sync-days li {
  display: grid; grid-template-columns: minmax(0, 1fr) auto;
  padding: 10px 0; border-bottom: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere;
}
.sync-day-heading { grid-area: 1 / 1; font-size: 14px; }
.sync-day-notes { grid-column: 1 / -1; }
.sync-days p { margin: 5px 0; font-size: 13px; line-height: 1.5; }
.sync-inspect { grid-column: 2; grid-row: 1; justify-self: end; align-self: start; }
.sync-plan { grid-column: 1 / -1; font-size: 13px; }
.sync-plan summary { width: fit-content; cursor: pointer; color: var(--el-color-primary); line-height: 26px; }
.sync-plan p { color: var(--el-text-color-regular); }
.sync-plan-table { overflow-x: auto; }
.sync-plan table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sync-plan th, .sync-plan td { text-align: left; border-bottom: 1px solid var(--el-border-color-lighter); padding: 5px 8px; }
.sync-plan th { font-weight: 500; color: var(--el-text-color-regular); }
.sync-plan thead { background: var(--el-fill-color-light); }
.sync-plan .plan-difference { background: var(--el-color-warning-light-9); color: #874500; font-weight: 600; }
@media (max-width: 768px) {
  .sync-day-heading { gap: 8px; grid-column: 1 / -1; }
  .sync-inspect { grid-row: 3; min-height: 44px; }
  .sync-plan { grid-row: 3; }
  .sync-plan summary { line-height: 44px; }
  .sync-actions .el-button { min-height: 44px; }
}
</style>
