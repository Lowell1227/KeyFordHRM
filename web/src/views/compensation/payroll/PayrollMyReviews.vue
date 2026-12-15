<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { payrollApi } from '@/api/payroll.api';
import { monthlyOriginQuery } from '@/router/payroll-return-context';
import type { PayrollSubject } from '@/types/payroll.types';
import type { WorkspaceCompany, WorkspaceStage } from './payroll-workspace';
import { approvalQueueRows } from './payroll-approval-queue';
import { canReviewPay, canReviewMaterials, canSubmitMaterials, forReviewCompanies, matchesReview, materialScope } from './payroll-material-reviews';

const props = defineProps<{ companies: WorkspaceCompany[]; month: string; stage: WorkspaceStage; refreshKey: number; suspended: boolean }>();
const auth = useAuthStore(), router = useRouter();
type Counts = { approval: number; records: number; mine: number; submitted: number; deductions: number; approvalError: number; materialError: number; mineError: number; submittedError: number; truncated: boolean };
const counts = shallowRef<Counts>();
const subjects = computed(() => props.companies.map(item => item.subject));
const approval = computed(() => subjects.value.filter(canReviewPay));
const materials = computed(() => subjects.value.filter(s => canReviewMaterials(s) || canSubmitMaterials(s)));
const reviewers = computed(() => materials.value.filter(canReviewMaterials));
const editors = computed(() => materials.value.filter(canSubmitMaterials));

watch([() => JSON.stringify(subjects.value), () => props.month, () => props.refreshKey, () => props.suspended, () => auth.token, () => auth.user?.id, () => auth.payrollAccessSequence],
  async (_, __, cleanup) => {
    counts.value = undefined;
    const actor = auth.user?.id, month = props.month;
    if (props.suspended || !actor || !subjects.value.length) return;
    let current = true;
    cleanup(() => { current = false; });
    const result: Counts = { approval: 0, records: 0, mine: 0, submitted: 0, deductions: 0, approvalError: 0, materialError: 0, mineError: 0, submittedError: 0, truncated: false };
    await forReviewCompanies(subjects.value, () => current, async subject => {
      if (canReviewPay(subject)) {
        try {
          const batches = await payrollApi.batches(subject.id, month);
          if (batches.some(b => b.subjectId !== subject.id || b.month !== month)) throw new Error();
          const rows = approvalQueueRows(subject, month, batches, actor);
          result.records += rows.length;
          result.approval += rows.filter(row => row.pendingMine).length;
        } catch { result.approvalError++; }
      }
      if (current && (canReviewMaterials(subject) || canSubmitMaterials(subject))) {
        try {
          const records = await payrollApi.parameterReleases(subject.id);
          const rows = materialScope(subject, records, month);
          if (canSubmitMaterials(subject) && records.filter(r => r.status !== 'pending').length >= 100) result.truncated = true;
          for (const row of rows) {
            const mine = matchesReview(subject, row, actor, 'mine');
            const submitted = matchesReview(subject, row, actor, 'submitted');
            if (row.kind === 'deduction') {
              if (mine || submitted && row.status === 'pending') result.deductions++;
            } else if (mine) result.mine++;
            else if (submitted) result.submitted++;
          }
        } catch {
          result.materialError++;
          if (canReviewMaterials(subject)) result.mineError++;
          if (canSubmitMaterials(subject)) result.submittedError++;
        }
      }
    });
    if (current) counts.value = result;
  }, { immediate: true });
function open(type: 'approval' | 'records' | 'mine' | 'submitted' | 'deductions') {
  const pay = type === 'approval' || type === 'records';
  const scope = pay ? approval.value : type === 'mine' ? reviewers.value : type === 'submitted' ? editors.value : materials.value;
  if (props.suspended || !scope.length) return;
  const query = { month: props.month, subjectIds: scope.map(s => s.id).join(','),
    ...monthlyOriginQuery(props.month, props.stage, subjects.value.map(s => s.id)),
    ...(pay ? { approvalScope: type === 'approval' ? 'mine' : 'records' } : { reviewScope: type === 'deductions' ? 'pending' : type, reviewKind: type === 'deductions' ? 'deductions' : 'monthly' }) };
  window.open(router.resolve({ path: pay ? '/payroll/approvals' : '/payroll/parameter-reviews', query }).href, '_blank', 'noopener,noreferrer');
}
function count(key: 'approval' | 'records' | 'mine' | 'submitted' | 'deductions', group: PayrollSubject[], failures: number | undefined) {
  return !counts.value ? '…' : failures === group.length ? '待核实' : counts.value[key];
}
</script>
<template>
  <div v-if="approval.length || materials.length" class="my-reviews" data-testid="payroll-my-reviews" aria-live="polite">
    <div v-if="approval.length" class="review-line">
      <strong>工资审批</strong><span v-if="approval.length !== companies.length">{{ approval.length }} 家</span>
      <button :disabled="suspended" @click="open('approval')">待我审批 <b>{{ count('approval', approval, counts?.approvalError) }}</b></button>
      <button :disabled="suspended" @click="open('records')">我参与的记录 <b>{{ count('records', approval, counts?.approvalError) }}</b></button>
      <span v-if="counts?.approvalError">{{ counts.approvalError }} 家待核实</span>
    </div>
    <div v-if="materials.length" class="review-line">
      <strong>工资规则与标准</strong><span v-if="materials.length !== companies.length">{{ materials.length }} 家</span>
      <button v-if="reviewers.length" :disabled="suspended" @click="open('mine')">待我审核 <b>{{ count('mine', reviewers, counts?.mineError) }}</b><span v-if="reviewers.length !== materials.length"> · {{ reviewers.length }} 家</span></button>
      <button v-if="editors.length" :disabled="suspended" @click="open('submitted')">我提交的 <b>{{ count('submitted', editors, counts?.submittedError) }}</b><span v-if="editors.length !== materials.length"> · {{ editors.length }} 家</span></button>
      <button class="deductions" :disabled="suspended" @click="open('deductions')">扣缴待审（所有发薪日） <b>{{ count('deductions', materials, counts?.materialError) }}</b></button>
      <span v-if="counts?.truncated">已办理资料每家公司最多取最近 100 条</span>
      <span v-if="counts?.materialError">{{ counts.materialError }} 家待核实</span>
    </div>
  </div>
</template>
<style scoped>
.my-reviews, .review-line { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 18px; }
.my-reviews { gap: 4px 32px; font-size: 14px; padding: 8px var(--workspace-inline-padding, 14px); }
.review-line span { color: var(--el-text-color-secondary); font-size: 13px; }
.review-line button { font: inherit; background: none; border: none; padding: 6px 0; cursor: pointer; color: var(--el-color-primary); }
.review-line button:hover { text-decoration: underline; }
.review-line button:disabled { color: var(--el-text-color-secondary); cursor: default; }
@media (max-width: 768px) { .review-line { gap: 0 14px; } .review-line button { min-height: 40px; max-width: 100%; } .review-line { width: 100%; } .review-line button:last-of-type.deductions { flex-basis: 100%; text-align: left; } }
</style>
