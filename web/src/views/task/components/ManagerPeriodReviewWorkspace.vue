<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { periodReviewsApi } from '@/api/period-reviews.api';
import { useTaskWriteGuard } from '@/composables/useTaskWriteGuard';
import type { PeriodReviewDetail } from '@/types/api.types';
import type { PerfGrade } from '@/types/enums';
import PerformanceFormWorkspace from './PerformanceFormWorkspace.vue';
import PeriodReviewIndicatorContext from './PeriodReviewIndicatorContext.vue';
import PeriodReviewProgressReference from './PeriodReviewProgressReference.vue';
import PeriodReviewToolbar from './PeriodReviewToolbar.vue';
import PeriodReviewAttachments from './PeriodReviewAttachments.vue';
import { usePeriodReviewLeaveGuard } from './use-period-review-leave-guard';

interface ManagerFormItem {
  indicatorVersionItemId: string;
  managerScore: number | null;
  managerComment: string;
}

const props = defineProps<{ periodId: string; taskId?: string; readOnly?: boolean }>();
const emit = defineEmits<{ submitted: []; returned: [] }>();
const detail = ref<PeriodReviewDetail>();
const writeGuard = useTaskWriteGuard(() => props.taskId ?? detail.value?.period.taskId, () => props.periodId);
const { blocked: writeBlocked, notice: writeNotice, ended: writeEnded, preventBlockedInteraction } = writeGuard;
const loading = ref(false);
const error = ref('');
const saving = ref(false);
const submitting = ref(false);
const returning = ref(false);
const formDisabled = computed(() => writeBlocked.value || submitting.value || returning.value);
const draftVersion = ref(0);
const selectedIndex = ref(0);
const formItems = reactive<ManagerFormItem[]>([]);
const validationErrors = reactive<Record<string, string>>({});
const managerGrade = ref<PerfGrade | null>(null);
const managerGradeError = ref('');
const gradeOptions: PerfGrade[] = ['A', 'B', 'C', 'D'];
const formSnapshot = () => JSON.stringify({ managerGrade: managerGrade.value, indicators: formItems });
const { markSaved } = usePeriodReviewLeaveGuard(formSnapshot, () => saving.value || submitting.value || returning.value);
let reviewLoadSequence = 0;
const lastAction = ref<{ taskId: string; periodId: string; label: string; action: 'returned' | 'submitted' }>();

const canEdit = computed(() => !props.readOnly && Boolean(!loading.value && detail.value?.period.id === props.periodId && detail.value?.permissions.canEditManager));
function periodLabel(period: PeriodReviewDetail['period']): string {
  if (period.periodType === 'cycle') return '整周期';
  const [year, month] = period.periodKey.split('-');
  return `${year}年${Number(month)}月`;
}
const actionNotice = computed(() => {
  const action = lastAction.value;
  const current = detail.value;
  if (!action || !current || action.taskId !== current.period.taskId) return '';
  const outcome = `${action.label}${action.action === 'returned' ? '已退回员工补充' : '评分已提交'}`;
  if (action.periodId !== current.period.id) return `${outcome}；${canEdit.value ? '已切换至' : '当前查看'}${periodLabel(current.period)}评分。`;
  return `${outcome}${action.action === 'returned' ? '，等待员工重新提交' : ''}。`;
});
const employeeSubmitted = computed(() => Boolean(detail.value?.period.employeeSubmittedAt));
const periodTitle = computed(() => {
  const period = detail.value?.period;
  if (!period) return '直属上级评分';
  if (period.periodType === 'cycle') return '整周期直属上级评分';
  const [year, month] = period.periodKey.split('-');
  return `${year}年${Number(month)}月直属上级月度评分`;
});
const followUpName = computed(() => detail.value?.period.periodType === 'cycle' ? '整周期自评' : '月度自评');
const scoreRequiredCount = computed(() => detail.value?.indicators.filter((item) => item.isScoreRequired).length ?? 0);
const scoreExcludedCount = computed(() => (detail.value?.indicators.length ?? 0) - scoreRequiredCount.value);
const completedCount = computed(() => formItems.filter((item, index) => (
  detail.value?.indicators[index]?.isScoreRequired && item.managerScore != null
)).length);
const scoreProgressText = computed(() => (
  `评分完成 ${completedCount.value}/${scoreRequiredCount.value}${scoreExcludedCount.value > 0 ? ` · 不参与评分 ${scoreExcludedCount.value}项` : ''}`
));
const scoreProgressHint = computed(() => (
  scoreExcludedCount.value > 0
    ? `共${detail.value?.indicators.length ?? 0}项；${scoreRequiredCount.value}项参与评分，${scoreExcludedCount.value}项零权重不参与评分。是否评分与正常/受阻状态无关。`
    : '直属上级说明选填；分差和低分只提醒，不阻止提交'
));
const selfScoreTotal = computed(() => {
  if (detail.value?.period.selfScoreTotal != null) return detail.value.period.selfScoreTotal;
  if (!detail.value || detail.value.indicators.some((item) => item.isScoreRequired && item.selfScore == null)) return null;
  return weightedTotal(detail.value.indicators.map((item) => item.selfScore));
});
const managerScoreTotal = computed(() => {
  if (!detail.value || formItems.length !== detail.value.indicators.length) return null;
  if (formItems.some((item, index) => detail.value?.indicators[index]?.isScoreRequired && item.managerScore == null)) return null;
  return weightedTotal(formItems.map((item) => item.managerScore));
});

function weightedTotal(scores: Array<number | null>): number {
  const weighted = scores.reduce<number>((sum, score, index) => {
    const indicator = detail.value?.indicators[index];
    return indicator?.isScoreRequired ? sum + (score ?? 0) * indicator.weight : sum;
  }, 0);
  const weight = detail.value?.indicators.reduce((sum, indicator) => (
    indicator.isScoreRequired ? sum + indicator.weight : sum
  ), 0) ?? 0;
  return weight > 0 ? Math.round((weighted / weight) * 100) / 100 : 0;
}

function replaceForm(next: PeriodReviewDetail) {
  detail.value = next;
  draftVersion.value = next.period.draftVersion;
  managerGrade.value = next.period.managerGrade;
  managerGradeError.value = '';
  selectedIndex.value = 0;
  formItems.splice(0, formItems.length, ...next.indicators.map((item) => ({
    indicatorVersionItemId: item.indicatorVersionItemId,
    managerScore: item.managerScore,
    managerComment: item.managerComment ?? '',
  })));
  for (const key of Object.keys(validationErrors)) delete validationErrors[key];
  markSaved();
}

async function loadReview() {
  const sequence = ++reviewLoadSequence;
  const context = writeGuard.capture();
  const periodId = props.periodId;
  const taskId = props.taskId;
  loading.value = true;
  error.value = '';
  try {
    const next = await periodReviewsApi.findOne(periodId);
    if (!context.isCurrent() || sequence !== reviewLoadSequence || periodId !== props.periodId || taskId !== props.taskId) return;
    if (next.period.id !== periodId || (taskId && next.period.taskId !== taskId)) {
      detail.value = undefined;
      error.value = '该月份不属于当前员工的绩效任务';
      return;
    }
    loading.value = false;
    replaceForm(next);
  } catch (loadError) {
    if (!context.isCurrent() || sequence !== reviewLoadSequence) return;
    await writeGuard.handleFailure(loadError, context);
    if (!context.isCurrent() || sequence !== reviewLoadSequence) return;
    const candidate = loadError as { message?: string; response?: { data?: { message?: string } } };
    error.value = candidate.response?.data?.message || candidate.message || '直属上级评分加载失败';
  } finally {
    if (context.isCurrent() && sequence === reviewLoadSequence) loading.value = false;
  }
}

function bodyItems() {
  return formItems.map((item, index) => ({
    indicatorVersionItemId: item.indicatorVersionItemId,
    managerScore: detail.value?.indicators[index]?.isScoreRequired ? item.managerScore : null,
    managerComment: item.managerComment.trim() || null,
  }));
}

function newIdempotencyKey(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    const value = character === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function useSelfScore(index: number) {
  const selfScore = detail.value?.indicators[index]?.selfScore;
  if (selfScore == null) return;
  formItems[index].managerScore = selfScore;
  delete validationErrors[formItems[index].indicatorVersionItemId];
}

function warningFor(index: number): string[] {
  const managerScore = formItems[index]?.managerScore;
  const selfScore = detail.value?.indicators[index]?.selfScore;
  if (managerScore == null) return [];
  return [
    managerScore < 60 ? '直属上级评分低于60分，请确认评价依据' : '',
    selfScore != null && Math.abs(managerScore - selfScore) >= 10 ? `与员工自评分相差${Math.abs(managerScore - selfScore)}分` : '',
  ].filter(Boolean);
}

function validate(): boolean {
  for (const key of Object.keys(validationErrors)) delete validationErrors[key];
  managerGradeError.value = managerGrade.value ? '' : '请选择本月直属上级评分等级';
  formItems.forEach((item, index) => {
    if (detail.value?.indicators[index]?.isScoreRequired && item.managerScore == null) {
      validationErrors[item.indicatorVersionItemId] = '请填写0-100分的直属上级评分';
    }
  });
  const firstInvalid = formItems.findIndex((item) => validationErrors[item.indicatorVersionItemId]);
  if (firstInvalid >= 0) selectedIndex.value = firstInvalid;
  return firstInvalid < 0 && !managerGradeError.value;
}

async function saveDraft() {
  if (!canEdit.value || writeBlocked.value || saving.value || returning.value || submitting.value) return;
  const context = writeGuard.capture();
  const savedSnapshot = formSnapshot();
  saving.value = true;
  try {
    const result = await periodReviewsApi.saveManagerDraft(props.periodId, {
      expectedVersion: draftVersion.value,
      managerGrade: managerGrade.value,
      indicators: bodyItems(),
    });
    if (!context.isCurrent()) return;
    draftVersion.value = result.draftVersion;
    markSaved(savedSnapshot);
    ElMessage.success('直属上级评分草稿已保存');
  } catch (error) {
    if (!(await writeGuard.handleFailure(error, context)) && context.isCurrent()) ElMessage.error('评分草稿尚未保存，当前页面输入仍保留');
  } finally {
    if (context.isCurrent()) saving.value = false;
  }
}

async function returnReview() {
  if (!canEdit.value || writeBlocked.value || saving.value || returning.value || submitting.value || !detail.value) return;
  const context = writeGuard.capture();
  const current = detail.value;
  const action = { taskId: current.period.taskId, periodId: current.period.id, label: periodLabel(current.period), action: 'returned' as const };
  let reason = '';
  try {
    const result = await ElMessageBox.prompt(`${current.context.cycleName} · ${action.label}。可填写需要员工补充的内容；不填写也可退回。`, `退回${followUpName.value}`, {
      confirmButtonText: '确认退回', cancelButtonText: '取消', inputType: 'textarea', inputPlaceholder: '选填退回原因',
    });
    reason = result.value;
  } catch {
    return;
  }
  if (!context.isCurrent() || detail.value !== current || !canEdit.value || writeBlocked.value) return;
  returning.value = true;
  try {
    await periodReviewsApi.returnManagerReview(action.periodId, {
      expectedVersion: draftVersion.value,
      idempotencyKey: newIdempotencyKey(),
      reason: reason.trim() || null,
    });
    if (!context.isCurrent()) return;
    ElMessage.success(`${current.context.cycleName} · ${action.label}已退回员工补充`);
    if (detail.value !== current || props.periodId !== action.periodId) return;
    lastAction.value = action;
    await loadReview();
    emit('returned');
  } catch (error) {
    if (!(await writeGuard.handleFailure(error, context)) && context.isCurrent()) ElMessage.error('退回未完成，当前页面输入仍保留');
  } finally {
    if (context.isCurrent()) returning.value = false;
  }
}

async function submitReview() {
  if (!canEdit.value || writeBlocked.value || saving.value || returning.value || submitting.value || !validate() || !detail.value) return;
  const context = writeGuard.capture();
  const current = detail.value;
  const action = { taskId: current.period.taskId, periodId: current.period.id, label: periodLabel(current.period), action: 'submitted' as const };
  const selectedGrade = managerGrade.value;
  if (!selectedGrade) return;
  const submittedSnapshot = formSnapshot();
  submitting.value = true;
  try {
    const result = await periodReviewsApi.submitManagerReview(action.periodId, {
      expectedVersion: draftVersion.value,
      idempotencyKey: newIdempotencyKey(),
      managerGrade: selectedGrade,
      indicators: bodyItems(),
    });
    if (!context.isCurrent()) return;
    ElMessage.success(`${current.context.cycleName} · ${action.label}评分已提交`);
    if (detail.value !== current || props.periodId !== action.periodId) return;
    lastAction.value = action;
    draftVersion.value = result.draftVersion;
    if (detail.value) {
      detail.value.period.status = result.status;
      detail.value.period.managerGrade = selectedGrade;
      detail.value.period.managerScoreTotal = managerScoreTotal.value;
      detail.value.permissions.canEditManager = false;
      detail.value.context.statusLabel = '评分已完成';
    }
    markSaved(submittedSnapshot);
    emit('submitted');
  } catch (error) {
    if (!(await writeGuard.handleFailure(error, context)) && context.isCurrent()) ElMessage.error('评分尚未提交，当前页面输入仍保留');
  } finally {
    if (context.isCurrent()) submitting.value = false;
  }
}

watch(() => [props.periodId, props.taskId], () => {
  saving.value = false;
  submitting.value = false;
  returning.value = false;
  void loadReview();
}, { immediate: true });
</script>

<template>
  <section class="manager-review" data-testid="manager-period-review-workspace">
    <el-skeleton v-if="loading" animated :rows="10" />
    <el-result v-else-if="error" icon="error" title="直属上级评分加载失败" :sub-title="error">
      <template #extra><el-button @click="loadReview">重新加载</el-button></template>
    </el-result>
    <template v-else-if="detail">
      <el-alert v-if="writeNotice" data-testid="manager-period-write-notice" :title="writeNotice" type="warning" :closable="false" show-icon />
      <a v-if="writeEnded" data-testid="manager-period-saved-records" :href="`/tasks/${detail.period.taskId}?stage=self-eval&periodId=${periodId}`" target="_blank" rel="noopener noreferrer">另页查看已保存记录</a>
      <fieldset class="manager-review__preserved-form" data-testid="manager-period-preserved-form" :disabled="formDisabled" @click.capture="preventBlockedInteraction" @keydown.capture="preventBlockedInteraction">
      <p v-if="actionNotice" class="manager-review__notice" role="status" data-testid="manager-period-action-notice">{{ actionNotice }}</p>
      <PeriodReviewToolbar
        :title="periodTitle"
        :cycle-name="detail.context.cycleName"
        :status-label="detail.context.statusLabel.replace(/主管/g, '直属上级')"
        :due-text="`直属上级评分截止 ${new Date(detail.period.managerDueAt).toLocaleString('zh-CN', { hour12: false })}`"
        :progress-text="scoreProgressText"
        :progress-hint="scoreProgressHint"
        :show-actions="canEdit"
        toolbar-test-id="manager-review-period-bar"
        actions-test-id="manager-review-actions"
      >
        <template #actions>
          <el-button :loading="returning" :disabled="saving || submitting" @mousedown.prevent @click="returnReview">退回员工补充</el-button>
          <el-button :loading="saving" :disabled="returning || submitting" @mousedown.prevent @click="saveDraft">保存草稿</el-button>
          <el-button type="primary" :loading="submitting" :disabled="saving || returning" @mousedown.prevent @click="submitReview">提交评分</el-button>
        </template>
      </PeriodReviewToolbar>

      <div class="manager-review__totals" data-testid="manager-review-totals">
        <div class="manager-review__total-card">
          <div class="manager-review__metric">
            <span>
              自评总分
              <i class="manager-review__help" tabindex="0" aria-label="自评总分计算说明" title="按有效权重自动计算">?</i>
            </span>
            <strong data-testid="manager-review-self-total">{{ selfScoreTotal ?? '--' }}</strong>
          </div>
          <div class="manager-review__readonly-grade">
            <span>员工自评等级</span>
            <strong data-testid="manager-review-self-grade">{{ detail.period.selfGrade ?? '--' }}</strong>
          </div>
        </div>
        <div class="manager-review__total-card" data-testid="manager-review-overall-grade">
          <div class="manager-review__metric">
            <span>直属上级总分</span>
            <strong data-testid="manager-review-manager-total">{{ managerScoreTotal ?? '--' }}</strong>
          </div>
          <div class="manager-review__grade-field">
            <span>
              本月直属上级等级 <b>*</b>
              <i class="manager-review__help" tabindex="0" aria-label="直属上级等级填写说明" title="等级与分数分别填写，不自动换算">?</i>
            </span>
            <div v-if="canEdit" class="manager-review__grade-options">
              <button
                v-for="grade in gradeOptions"
                :key="grade"
                type="button"
                :aria-label="`直属上级等级 ${grade}`"
                :class="{ 'is-active': managerGrade === grade }"
                :disabled="!canEdit"
                @click="managerGrade = grade; managerGradeError = ''"
              >{{ grade }}</button>
            </div>
            <strong v-else class="manager-review__grade-result">{{ managerGrade ?? '--' }}</strong>
          </div>
          <em v-if="managerGradeError" data-testid="manager-review-grade-error">{{ managerGradeError }}</em>
        </div>
      </div>

      <PeriodReviewAttachments
        :period-id="detail.period.id"
        :attachments="detail.period.attachments ?? []"
        :editable="false"
        :period-noun="detail.period.periodType === 'cycle' ? '本期' : '本月'"
      />

      <el-alert
        v-if="!employeeSubmitted"
        title="员工尚未提交月度自评，直属上级评分暂未开放"
        type="info"
        :closable="false"
        show-icon
      />

      <PerformanceFormWorkspace
        v-else
        :show-reference="false"
        workspace-test-id="manager-review-form-workspace"
      >
        <template #main>
          <div class="manager-review__goals">
            <article
              v-for="(indicator, index) in detail.indicators"
              :key="indicator.indicatorVersionItemId"
              class="manager-score-card"
              :class="{ 'is-selected': selectedIndex === index }"
              data-testid="manager-review-goal-card"
              @click="selectedIndex = index"
            >
              <header>
                <span>{{ index + 1 }}</span>
                <div><h3>{{ indicator.name }}</h3><p>{{ indicator.description || '暂无目标说明' }}</p></div>
                <b>权重 {{ Math.round(indicator.weight * 100) }}%</b>
              </header>
              <PeriodReviewIndicatorContext :indicator="indicator" />
              <div class="manager-score-card__employee">
                <div><span>员工完成度</span><strong>{{ indicator.progress ?? '--' }}{{ indicator.progress == null ? '' : '%' }}</strong></div>
                <div><span>员工自评分</span><strong>{{ indicator.selfScore ?? '--' }}{{ indicator.selfScore == null ? '' : '分' }}</strong></div>
                <div><span>状态</span><strong>{{ indicator.healthStatus === 'on_track' ? '正常推进' : indicator.healthStatus === 'at_risk' ? '存在风险' : indicator.healthStatus === 'blocked' ? '当前受阻' : indicator.healthStatus === 'completed' ? '已经完成' : '本月未更新' }}</strong></div>
                <div class="is-wide"><span>描述</span><strong>{{ indicator.employeeComment || '员工未填写描述' }}</strong></div>
              </div>
              <PeriodReviewProgressReference :indicator="indicator" :period="detail.period" :can-sync="false" collapsed />
              <div v-if="canEdit" class="manager-score-card__form">
                <div v-if="indicator.isScoreRequired" class="manager-score-card__score-group" data-testid="manager-review-score-group">
                  <span>直属上级评分 <b>*</b></span>
                  <div class="manager-score-card__score-controls">
                    <el-input-number v-model="formItems[index].managerScore" :min="0" :max="100" :controls="false" aria-label="直属上级评分" placeholder="0-100" @change="delete validationErrors[indicator.indicatorVersionItemId]" />
                    <el-button :disabled="indicator.selfScore == null" @click.stop="useSelfScore(index)">同意自评</el-button>
                  </div>
                  <em v-if="validationErrors[indicator.indicatorVersionItemId]">{{ validationErrors[indicator.indicatorVersionItemId] }}</em>
                </div>
                <div v-else class="manager-score-card__exempt">不参与评分</div>
                <label class="is-comment" data-testid="manager-review-comment-field">
                  <span>直属上级说明 <i>选填</i></span>
                  <el-input v-model="formItems[index].managerComment" type="textarea" :rows="2" placeholder="填写评价依据或反馈建议" />
                </label>
              </div>
              <div v-else class="manager-score-card__result" data-testid="manager-review-score-result">
                <div>
                  <span>直属上级评分</span>
                  <strong v-if="indicator.isScoreRequired">{{ formItems[index].managerScore ?? '--' }}{{ formItems[index].managerScore == null ? '' : '分' }}</strong>
                  <strong v-else>不参与评分</strong>
                </div>
                <div class="is-wide">
                  <span>直属上级说明</span>
                  <strong>{{ formItems[index].managerComment || '未填写' }}</strong>
                </div>
              </div>
              <div v-if="warningFor(index).length" class="manager-score-card__warnings">
                <span v-for="warning in warningFor(index)" :key="warning">{{ warning }}</span>
              </div>
            </article>
          </div>
        </template>
      </PerformanceFormWorkspace>
      </fieldset>
    </template>
  </section>
</template>

<style scoped>
.manager-review { min-width: 0; display: grid; gap: 14px; }
.manager-review__preserved-form { min-width: 0; margin: 0; padding: 0; border: 0; display: grid; gap: 14px; }
.manager-review__notice { margin: 0; padding: 10px 14px; border-radius: 8px; background: #edf4ff; color: #426095; font-size: 13px; overflow-wrap: anywhere; }
.manager-review__totals { display: grid; grid-template-columns: repeat(2, minmax(260px, 1fr)); gap: 12px; }
.manager-review__total-card { min-width: 0; display: grid; gap: 8px; padding: 12px 15px; border: 1px solid #e5eaf2; border-radius: 10px; background: #fff; }
.manager-review__metric,
.manager-review__readonly-grade,
.manager-review__grade-field { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.manager-review__totals span { color: #697487; font-size: 12px; }
.manager-review__metric strong { color: #202a3d; font-size: 22px; }
.manager-review__readonly-grade strong { color: #4f67d8; font-size: 15px; }
.manager-review__grade-field span b { color: #e85353; }
.manager-review__grade-options { display: grid; grid-template-columns: repeat(4, 38px); gap: 6px; }
.manager-review__grade-options button { height: 30px; border: 1px solid #dfe4ec; border-radius: 7px; background: #fff; color: #596579; font-weight: 700; cursor: pointer; }
.manager-review__grade-options button.is-active { border-color: #6076db; background: #eef2ff; color: #4f67d8; }
.manager-review__grade-options button:disabled { cursor: default; opacity: .75; }
.manager-review__grade-result { min-width: 38px; padding: 5px 11px; border-radius: 7px; background: #eef2ff; color: #4f67d8; font-size: 15px; text-align: center; }
.manager-review__metric span,
.manager-review__grade-field span { display: inline-flex; align-items: center; gap: 5px; }
.manager-review__help { display: inline-grid; width: 15px; height: 15px; place-items: center; border: 1px solid #cbd3df; border-radius: 50%; color: #8c98aa; font-size: 10px; font-style: normal; line-height: 1; cursor: help; }
.manager-review__help:focus-visible { outline: 2px solid #9cadf2; outline-offset: 2px; }
.manager-review__totals em { color: #e64f4f; font-size: 11px; font-style: normal; }
.manager-review__goals { display: grid; gap: 12px; }
.manager-score-card { overflow: hidden; border: 1px solid #e5eaf2; border-radius: 13px; background: #fff; }
.manager-score-card.is-selected { border-color: #bdc8f8; box-shadow: 0 3px 12px rgb(79 103 216 / 9%); }
.manager-score-card > header { display: grid; grid-template-columns: 28px minmax(0, 1fr) auto; gap: 10px; padding: 14px 15px 11px; border-bottom: 1px solid #edf0f5; }
.manager-score-card > header > span { width: 27px; height: 27px; display: grid; place-items: center; border-radius: 7px; background: #eef2ff; color: #5169d8; font-size: 12px; font-weight: 700; }
.manager-score-card h3, .manager-score-card p { margin: 0; }
.manager-score-card h3 { font-size: 15px; }
.manager-score-card p { margin-top: 4px; color: #8993a5; font-size: 11px; }
.manager-score-card > header b { padding: 4px 8px; border-radius: 5px; background: #f4f6f9; color: #6c778a; font-size: 11px; font-weight: 500; }
.manager-score-card__employee { display: grid; grid-template-columns: 150px 150px minmax(0, 1fr); gap: 12px; padding: 12px 15px; background: #f8fafc; }
.manager-score-card__employee > div { min-width: 0; display: grid; gap: 4px; }
.manager-score-card__employee .is-wide { grid-column: 1 / -1; }
.manager-score-card__employee span, .manager-score-card__form label > span { color: #7f899b; font-size: 11px; }
.manager-score-card__employee strong { overflow: hidden; color: #394559; font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
.manager-score-card__employee .is-wide strong { overflow: visible; overflow-wrap: anywhere; white-space: pre-wrap; }
.manager-score-card__form { display: grid; grid-template-columns: minmax(240px, .55fr) minmax(320px, 1.45fr); align-items: start; gap: 16px; padding: 14px 15px 16px; }
.manager-score-card__form label { min-width: 0; display: grid; gap: 6px; }
.manager-score-card__form label > span b, .manager-score-card__score-group > span b { color: #e85353; }
.manager-score-card__form label > span i { color: #a1a8b4; font-style: normal; }
.manager-score-card__score-group { min-width: 0; display: grid; align-content: start; gap: 6px; }
.manager-score-card__score-group > span { color: #7f899b; font-size: 11px; }
.manager-score-card__score-controls { display: grid; grid-template-columns: minmax(110px, 1fr) auto; gap: 8px; }
.manager-score-card__form :deep(.el-input-number) { width: 100%; }
.manager-score-card__form :deep(.el-input-number .el-input__inner) { text-align: left; }
.manager-score-card__form em, .manager-score-card__score-group em { color: #e64f4f; font-size: 11px; font-style: normal; }
.manager-score-card__exempt { align-self: center; color: #667085; font-size: 13px; font-weight: 600; }
.manager-score-card__result { display: grid; grid-template-columns: minmax(180px, .4fr) minmax(0, 1.6fr); gap: 16px; padding: 13px 15px 15px; border-top: 1px solid #edf0f5; background: #fff; }
.manager-score-card__result > div { min-width: 0; display: grid; gap: 5px; }
.manager-score-card__result span { color: #7f899b; font-size: 11px; }
.manager-score-card__result strong { overflow-wrap: anywhere; color: #394559; font-size: 13px; font-weight: 600; }
.manager-score-card__warnings { display: flex; gap: 8px; padding: 0 15px 13px; }
.manager-score-card__warnings span { padding: 5px 8px; border-radius: 5px; background: #fff4e5; color: #a56a0a; font-size: 11px; }
@media (max-width: 767px) {
  .manager-review { padding-bottom: 112px; }
  .manager-review__totals { grid-template-columns: minmax(0, 1fr); }
  .manager-review__grade-field { align-items: flex-start; flex-direction: column; }
  .manager-review__grade-options { width: 100%; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .manager-score-card > header { grid-template-columns: 27px minmax(0, 1fr); padding: 12px; }
  .manager-score-card > header b { grid-column: 2; justify-self: start; }
  .manager-score-card__employee, .manager-score-card__form, .manager-score-card__result { grid-template-columns: minmax(0, 1fr); padding-right: 12px; padding-left: 12px; }
  .manager-score-card__employee .is-wide { grid-column: 1; }
  .manager-score-card__score-controls { grid-template-columns: minmax(0, 1fr) auto; }
  .manager-score-card__warnings { flex-direction: column; padding-right: 12px; padding-left: 12px; }
}
</style>
