<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import type { ConfigurationTarget } from '@/router/configuration-targets';
import type { PayrollAttendanceSyncJob, PayrollEmployee } from '@/types/payroll.types';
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
const employeeName = (id: string) => props.employees?.find(person => person.id === id)?.name ?? id;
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
const configurationIssues = computed(() => current.value?.issues.filter(item => !('employeeId' in item) || !('workDate' in item))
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
      <ul class="sync-days">
        <li v-for="day in visibleDays" :key="`${day.employeeId}:${day.workDate}`">
          <div class="sync-day-heading"><strong>{{ employeeName(day.employeeId) }}</strong><span>{{ day.workDate }}</span><el-tag size="small" :type="day.kind === 'fetch' ? 'info' : 'warning'">{{ day.kind === 'fetch' ? '待补取' : '待核对' }}</el-tag></div>
          <p v-for="(issue, index) in day.issues" :key="`${issue.code}:${index}`">{{ issue.message }}<code v-if="issue.mappingKey">{{ issue.mappingKey }}</code><ConfigurationLink v-if="issueSettings.get(issue.code)" :setting="issueSettings.get(issue.code)!" :subject-id="current.subjectId" :month="current.month" /></p>
          <el-button link type="primary" :disabled="busy" @click="emit('inspect', day)">核对当日依据</el-button>
        </li>
      </ul>
      <el-pagination v-if="filteredDays.length > 10" v-model:current-page="issuePage" :page-size="10" :total="filteredDays.length" layout="prev, pager, next" :pager-count="5" small />
    </template>
    <div class="sync-actions"><el-button v-if="current.canCancel" :disabled="busy" @click="emit('cancel', current)">停止同步</el-button><el-button v-if="current.canRetry" type="primary" :disabled="busy" @click="emit('retry', current)">补取未完成人日</el-button><el-button :disabled="busy" @click="emit('refresh')">刷新状态</el-button></div>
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
.sync-days { list-style: none; padding: 0; }
.sync-days li { padding: 12px 0; border-bottom: 1px solid var(--el-border-color-lighter); overflow-wrap: anywhere; }
.sync-days p { margin: 6px 0; font-size: 13px; }
</style>
