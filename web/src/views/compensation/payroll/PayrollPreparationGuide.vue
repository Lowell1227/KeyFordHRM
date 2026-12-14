<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import { currentPreparationTask, preparationCompanyState, preparationDateTask, preparationNextState, preparationOverview, preparationPrimary, preparationTopics } from './payroll-preparation';
import type { PreparationTaskItem } from './payroll-preparation';

const props = defineProps<{ companies: WorkspaceCompany[]; suspended: boolean; includeComplete: boolean }>();
const emit = defineEmits<{ 'open-task': [item: PreparationTaskItem]; 'show-calculation': [] }>();
const primary = computed(() => props.suspended ? undefined : preparationPrimary(props.companies));
const groups = computed(() => preparationTopics.map(topic => {
  const rows = props.suspended ? [] : props.companies.map(company => ({ ...preparationCompanyState(company, topic.key), dateTask: topic.key === 'deductions' ? preparationDateTask(company) : undefined }));
  return { ...topic, rows: rows.filter(row => props.includeComplete || row.decision !== 'complete'),
    completedOnly: rows.length > 0 && rows.every(row => row.decision === 'complete'),
    completeHidden: rows.length > 0 && rows.every(row => row.decision === 'complete') && !props.includeComplete,
    overview: props.suspended ? '正在核对范围' : preparationOverview(props.companies, topic.key).label };
}));
const reviews = computed(() => props.suspended ? [] : props.companies.map(company => preparationCompanyState(company, 'parameters')));
const reviewItems = computed(() => reviews.value.filter(row => props.includeComplete || row.status !== 'complete'));
const reviewOverview = computed(() => props.suspended ? '正在核对范围' : preparationOverview(props.companies, 'parameters').label);
const reviewsClear = computed(() => reviews.value.length > 0 && reviews.value.every(row => row.decision === 'complete'));
const nextState = computed(() => preparationNextState(props.suspended ? [] : props.companies));
const canCalculate = computed(() => !props.suspended && nextState.value.ready);
const firstKey = computed(() => primary.value && primary.value.key !== 'parameters' ? primary.value.key : '');
const expanded = ref('');
watch(() => [props.companies.map(row => `${row.subject.id}:${row.summary?.month ?? ''}`).join('|'), firstKey.value], () => { expanded.value = firstKey.value; }, { immediate: true });
const instruction = computed(() => {
  if (props.suspended) return '正在核对当前公司范围，请稍候。';
  if (!props.companies.length) return '请先选择已获授权的发薪公司和工资归属月。';
  if (nextState.value.ready) return '本月准备项无需重复填写，可查看已完成资料并进入第2步。';
  if (primary.value?.key === 'parameters') return '先处理待你审核的资料，再继续核对本月准备项。';
  const index = preparationTopics.findIndex(topic => topic.key === primary.value?.key);
  return index >= 0 ? index === 0 ? '先完成第1步：设置或核对工资规则与发薪名单。' : `接着核对第${index + 1}步：${preparationTopics[index]!.title}。`
    : props.companies.every(company => preparationTopics.every(topic => preparationCompanyState(company, topic.key).decision === 'complete'))
      ? '下列四项已完成，无需重复操作；资料审核状态单独核对。'
      : '当前没有需要你直接办理的准备项，请查看等待人员或待核实事项。';
});
function openTask(item: PreparationTaskItem) {
  const current = currentPreparationTask(props.companies, item, props.suspended);
  if (current) emit('open-task', current);
}
function showCalculation() { if (canCalculate.value) emit('show-calculation'); }
function tone(status: string): 'success' | 'warning' | 'info' { return status === 'complete' ? 'success' : ['blocked', 'unavailable'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <section class="preparation-guide" aria-label="本月工资资料准备清单" data-testid="payroll-preparation-guide">
    <header class="guide-start" aria-live="polite">
      <strong>{{ instruction }}</strong>
      <span v-if="primary">{{ primary.companyName }} · {{ primary.to!.label }}</span>
    </header>
    <ol class="preparation-steps">
      <li v-for="(group, index) in groups" :key="group.key" :data-testid="`preparation-step-${group.key}`">
        <button type="button" class="step-toggle" :aria-expanded="expanded === group.key" :aria-controls="`preparation-body-${group.key}`" @click="expanded = expanded === group.key ? '' : group.key">
          <span class="step-number">{{ index + 1 }}</span><strong>{{ group.title }}</strong><span class="step-overview">{{ group.overview }}</span><span class="step-chevron" aria-hidden="true">{{ expanded === group.key ? '−' : '+' }}</span>
        </button>
        <div v-if="expanded === group.key" :id="`preparation-body-${group.key}`" class="step-body">
          <div v-if="!group.completedOnly" class="step-instructions"><p><b>准备什么：</b>{{ group.prepare }}</p><p><b>在哪填写：</b>{{ group.where }}</p><p><b>完成标志：</b>{{ group.done }}</p></div>
          <p v-else-if="!group.completeHidden" class="preparation-empty">本项无需重复填写或提交；以下入口用于查看已审资料，候选可按原记录另行核对。</p>
          <div v-if="group.flow && !group.completedOnly" class="step-flow"><p v-for="line in group.flow" :key="line">{{ line }}</p></div>
          <p v-if="suspended" class="preparation-empty" role="status">正在核对当前办理范围，完成后显示各公司状态。</p>
          <p v-else-if="!companies.length" class="preparation-empty">暂无可核对的公司范围。</p>
          <p v-else-if="group.completeHidden" class="preparation-empty">本项当前无需重复办理；勾选“显示已完成的事项”可查看原资料。</p>
          <div v-for="row in group.rows" :key="row.subjectId" class="company-task">
            <div class="company-status"><strong>{{ row.companyName }}</strong><el-tag :type="tone(row.status)" size="small">{{ row.statusLabel }}</el-tag></div>
            <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.dateTask" class="task-meta">先打开原核算页面，在核算时填写实际发薪日；系统仍可能提示扣缴缺项，届时回本步补齐并提交主管审核。</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '当前办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
            <div class="company-actions"><el-button v-if="row.dateTask" type="primary" :disabled="suspended" @click="openTask(row.dateTask)">打开核算记录，核实发薪日</el-button><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.dateTask ? '查看扣缴资料' : row.actionLabel }}</el-button></div>
          </div>
        </div>
      </li>
    </ol>
    <section class="preparation-review" aria-label="提交资料与主管审核" data-testid="preparation-review">
      <header><h3>提交资料与主管审核</h3><span>{{ reviewOverview }}</span></header>
      <p v-if="reviewsClear" class="review-explanation">当前无待审事项，已有已审资料无需重复提交。新增或修改资料时才需另行送审；其他准备项是否齐全仍看上方清单。</p>
      <p v-else class="review-explanation">新增或修改的工资规则、个人工资和扣缴资料，保存草稿后需在原页面点“提交主管审核”。已提交的等待当前办理人，退回后才修改并重新提交；无待审不代表草稿已提交或其他资料已齐全。</p>
      <div v-for="row in reviewItems" :key="row.subjectId" class="company-task">
        <div class="company-status"><strong>{{ row.companyName }}</strong><el-tag :type="tone(row.status)" size="small">{{ row.statusLabel }}</el-tag></div>
        <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '当前办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
        <el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.actionLabel }}</el-button>
      </div>
    </section>
    <footer v-if="canCalculate" class="calculation-note" data-testid="preparation-next-step"><p>{{ nextState.detail }}<br>下一步进入第2步：工资总表，核对并办理工资核算。</p><el-button :disabled="suspended" @click="showCalculation">下一步：工资总表</el-button></footer>
  </section>
</template>

<style scoped>
.preparation-guide { min-width: 0; font-size: 13px; line-height: 21px; }
.guide-start { display: grid; gap: 3px; padding: 0 0 10px; }.guide-start > span { color: var(--el-text-color-regular); font-size: 12px; }
.preparation-steps { padding: 0; margin: 0; list-style: none; border-top: 1px solid var(--el-border-color-lighter); }
.preparation-steps > li { border-bottom: 1px solid var(--el-border-color-lighter); }
.step-toggle { display: flex; align-items: center; gap: 9px; width: 100%; min-height: 48px; padding: 10px 0; background: none; border: 0; color: var(--el-text-color-primary); font: inherit; text-align: left; cursor: pointer; }
.step-toggle:hover { background: var(--el-fill-color-light); }.step-toggle:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: -2px; }
.step-number { flex: 0 0 22px; width: 22px; height: 22px; line-height: 22px; border-radius: 50%; background: var(--el-fill-color); text-align: center; font-size: 12px; }
.step-toggle > strong { font-weight: 600; }.step-overview { margin-left: auto; color: var(--el-text-color-regular); font-size: 12px; }.step-chevron { flex: 0 0 18px; text-align: center; color: var(--el-text-color-regular); }
.step-body { padding: 0 0 12px 31px; }.step-instructions p, .step-flow p, .company-detail p, .calculation-note p { margin: 0; }.step-instructions { color: var(--el-text-color-regular); }.step-instructions b { color: var(--el-text-color-primary); font-weight: 500; }
.step-flow { margin-top: 7px; padding-left: 9px; border-left: 2px solid var(--el-color-primary-light-7); }
.company-task { display: grid; grid-template-columns: minmax(130px, .8fr) minmax(190px, 2fr) auto; gap: 12px; align-items: start; padding: 10px 0; border-bottom: 1px solid var(--el-border-color-extra-light); }
.company-task:last-child { border-bottom: 0; }.company-status { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; }.company-status strong { font-weight: 500; }.task-meta { display: flex; flex-wrap: wrap; gap: 3px 14px; font-size: 12px; color: var(--el-text-color-regular); }
.company-actions { display: grid; justify-items: start; gap: 6px; }
.company-task :deep(.el-button) { margin: 0; height: auto; min-height: 24px; white-space: normal; text-align: left; justify-self: start; }.preparation-empty { margin: 8px 0 0; color: var(--el-text-color-regular); }
.preparation-review { margin-top: 16px; }.preparation-review header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 14px; }.preparation-review h3 { margin: 0; font-size: 13px; font-weight: 600; }.preparation-review header > span { font-size: 12px; color: var(--el-text-color-regular); }.review-explanation { margin: 5px 0; color: var(--el-text-color-regular); }
.calculation-note { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--el-border-color-lighter); color: var(--el-text-color-regular); }.calculation-note :deep(.el-button) { margin: 0; flex-shrink: 0; }
.preparation-guide p, .preparation-guide strong, .preparation-guide span, .company-detail { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 1000px) { .company-task { grid-template-columns: minmax(125px, 1fr) minmax(180px, 2fr); }.company-task > :deep(.el-button), .company-actions { grid-column: 2; } }
@media (max-width: 768px) {
  .step-toggle { display: grid; grid-template-columns: 22px minmax(0,1fr) 18px; gap: 3px 9px; }.step-overview { grid-column: 2; margin-left: 0; }.step-chevron { grid-column: 3; grid-row: 1 / 3; }.step-body { padding-left: 0; }
  .company-task { display: flex; flex-direction: column; gap: 5px; padding: 10px 0; }.company-task :deep(.el-button) { min-height: 44px; max-width: 100%; }.calculation-note { align-items: flex-start; flex-direction: column; gap: 8px; }.calculation-note :deep(.el-button) { min-height: 44px; }
}
</style>
