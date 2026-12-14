<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';
import { currentPreparationTask, preparationCompanyState, preparationDateTask, preparationNextState, preparationPrimary, preparationTaskCounts, preparationTopics } from './payroll-preparation';
import type { PreparationTaskItem } from './payroll-preparation';

const props = defineProps<{ companies: WorkspaceCompany[]; suspended: boolean }>();
const emit = defineEmits<{ 'open-task': [item: PreparationTaskItem]; 'show-calculation': [] }>();
const primary = computed(() => props.suspended ? undefined : preparationPrimary(props.companies));
const groups = computed(() => preparationTopics.map(topic => {
  const rows = props.suspended ? [] : props.companies.map(company => ({ ...preparationCompanyState(company, topic.key), dateTask: topic.key === 'deductions' ? preparationDateTask(company) : undefined }));
  return { ...topic, rows,
    counts: props.suspended ? { pending: 0, complete: 0, other: ['正在核对范围'] } : preparationTaskCounts(props.companies, topic.key) };
}));
const reviews = computed(() => props.suspended ? [] : props.companies.map(company => preparationCompanyState(company, 'parameters')));
const reviewCounts = computed(() => props.suspended ? { pending: 0, complete: 0, other: ['正在核对范围'] } : preparationTaskCounts(props.companies, 'parameters'));
const reviewsClear = computed(() => reviews.value.length > 0 && reviews.value.every(row => row.decision === 'complete'));
const countsKnown = computed(() => !props.suspended && props.companies.length > 0 && props.companies.some(company => company.state === 'ready') && !props.companies.some(company => company.state === 'loading'));
const countFeedback = computed(() => props.suspended ? '正在核对范围' : props.companies.some(company => company.state === 'loading') ? '正在读取' : props.companies.length ? '待核实' : '暂无公司范围');
const nextState = computed(() => preparationNextState(props.suspended ? [] : props.companies));
const canCalculate = computed(() => !props.suspended && nextState.value.ready);
const guideOpen = ref(false), guideKey = ref('');
const guideTopic = computed(() => preparationTopics.find(topic => topic.key === guideKey.value));
const guideTitle = computed(() => (guideTopic.value?.title || '提交资料与主管审核') + '办理说明');
const guideActionable = computed(() => !props.suspended && props.companies.some(company => preparationCompanyState(company, guideKey.value).canAct));
watch(() => [props.suspended, props.companies.map(row => `${row.subject.id}:${row.summary?.month ?? ''}`).join('|')], () => { guideOpen.value = false; guideKey.value = ''; });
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
function showGuide(key: string) { if (!props.suspended) { guideKey.value = key; guideOpen.value = true; } }
function tone(status: string, decision: string): 'success' | 'warning' | 'info' { return status === 'complete' ? 'success' : decision === 'you' || ['blocked', 'unavailable'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <section class="preparation-guide" aria-label="本月工资资料准备清单" data-testid="payroll-preparation-guide">
    <header class="guide-start" aria-live="polite">
      <strong>{{ instruction }}</strong>
      <span v-if="primary">{{ primary.companyName }} · {{ primary.to!.label }}</span>
    </header>
    <ol class="preparation-steps">
      <li v-for="(group, index) in groups" :key="group.key" :data-testid="`preparation-step-${group.key}`">
        <header class="step-heading"><span class="step-number">{{ index + 1 }}</span><h3>{{ group.title }}</h3><PayrollTaskCounts v-if="countsKnown" :pending="group.counts.pending" :complete="group.counts.complete" :other="group.counts.other" /><span v-else class="task-meta">{{ countFeedback }}</span><el-button class="guide-link" link type="primary" :aria-label="group.title + '办理说明'" :disabled="suspended" @click="showGuide(group.key)">办理说明</el-button></header>
        <div :id="`preparation-body-${group.key}`" class="step-body">
          <p v-if="suspended" class="preparation-empty" role="status">正在核对当前办理范围，完成后显示各公司状态。</p>
          <p v-else-if="!companies.length" class="preparation-empty">暂无可核对的公司范围。</p>
          <div v-else class="company-columns" aria-hidden="true"><span>发薪公司</span><span>状态</span><span>事项</span><span>操作</span></div>
          <div v-for="row in group.rows" :key="row.subjectId" class="company-task">
            <strong class="company-name">{{ row.companyName }}</strong><div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
            <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.dateTask" class="task-meta">先打开原核算页面，在核算时填写实际发薪日；系统仍可能提示扣缴缺项，届时回本步补齐并提交主管审核。</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '当前办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
            <div class="company-actions"><el-button v-if="row.dateTask" type="primary" :disabled="suspended" @click="openTask(row.dateTask)">打开核算记录，核实发薪日</el-button><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.dateTask ? '查看扣缴资料' : row.actionLabel }}</el-button><span v-if="!row.dateTask && !row.item?.to" class="task-meta no-action">—</span></div>
          </div>
        </div>
      </li>
    </ol>
    <section class="preparation-review" aria-label="提交资料与主管审核" data-testid="preparation-review">
      <header><h3>提交资料与主管审核</h3><template v-if="countsKnown"><el-tag v-if="reviewsClear" type="info" size="small">当前无待审 {{ reviews.length }}</el-tag><PayrollTaskCounts v-else :pending="reviewCounts.pending" :complete="reviewCounts.complete" :other="reviewCounts.other" /></template><span v-else class="task-meta">{{ countFeedback }}</span><el-button class="guide-link" link type="primary" aria-label="提交资料与主管审核办理说明" :disabled="suspended" @click="showGuide('parameters')">办理说明</el-button></header>
      <p class="review-explanation">{{ reviewsClear ? '当前无待审，已审资料无需重复提交；其他准备项仍看上方清单。' : '无待审不代表草稿已提交或其他资料已齐全；各公司当前办理人和状态如下。' }}</p>
      <div v-if="reviews.length" class="company-columns" aria-hidden="true"><span>发薪公司</span><span>状态</span><span>事项</span><span>操作</span></div>
      <div v-for="row in reviews" :key="row.subjectId" class="company-task">
        <strong class="company-name">{{ row.companyName }}</strong><div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
        <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '当前办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
        <div class="company-actions"><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.actionLabel }}</el-button><span v-else class="task-meta no-action">—</span></div>
      </div>
    </section>
    <footer v-if="canCalculate" class="calculation-note" data-testid="preparation-next-step"><p>{{ nextState.detail }}<br>下一步进入第2步：工资总表，核对并办理工资核算。</p><el-button :disabled="suspended" @click="showCalculation">下一步：工资总表</el-button></footer>
    <PayrollTaskGuideDrawer v-model="guideOpen" :title="guideTitle">
      <template v-if="guideTopic">
        <p>{{ guideActionable ? '请处理本页标为“需要你处理”的公司；已完成资料只需查看，无需重填。' : '当前没有需要你直接填写的本项待办；以下说明供新增或修改资料时参考，已完成资料无需重填。' }}</p>
        <dl class="guide-details"><dt>准备什么</dt><dd>{{ guideTopic.prepare }}</dd><dt>在哪填写</dt><dd>{{ guideTopic.where }}</dd><dt>完成标志</dt><dd>{{ guideTopic.done }}</dd></dl>
        <p v-for="line in guideTopic.flow || []" :key="line">{{ line }}</p>
      </template>
      <template v-else>
        <p>新增或修改的工资规则、个人工资和扣缴资料，保存草稿后需在原页面点“提交主管审核”。已提交的等待当前办理人，退回后才修改并重新提交。</p>
        <p>当前无待审不代表草稿已提交、其他资料已齐全或工资已批准。已审资料无需重复提交；资料主管审核与工资最终审批分别办理。</p>
      </template>
    </PayrollTaskGuideDrawer>
  </section>
</template>

<style scoped>
.preparation-guide { min-width: 0; font-size: 13px; line-height: 21px; }
.guide-start { display: grid; gap: 3px; padding: 0 0 10px; }.guide-start > span { color: var(--el-text-color-regular); font-size: 12px; }
.preparation-steps { padding: 0; margin: 0; list-style: none; border-top: 1px solid var(--el-border-color-lighter); }
.preparation-steps > li { border-bottom: 1px solid var(--el-border-color-lighter); }
.step-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 7px 9px; min-height: 42px; padding: 9px 0 5px; }.step-heading h3 { margin: 0; font-size: 13px; font-weight: 600; }
.guide-link { margin-left: auto; }.guide-details { margin: 12px 0; }.guide-details dt { margin-top: 12px; font-weight: 600; }.guide-details dd { margin: 4px 0 0; line-height: 22px; }
.step-number { flex: 0 0 22px; width: 22px; height: 22px; line-height: 22px; border-radius: 50%; background: var(--el-fill-color); text-align: center; font-size: 12px; }
.step-body { padding: 0 0 8px; }.company-detail p, .calculation-note p { margin: 0; }
.company-task, .company-columns { display: grid; grid-template-columns: minmax(105px,.9fr) minmax(120px,1fr) minmax(180px,2fr) minmax(115px,.9fr); gap: 12px; align-items: start; }.company-task { padding: 9px 0; border-bottom: 1px solid var(--el-border-color-extra-light); }.company-columns { padding: 6px 0 2px; font-size: 12px; color: var(--el-text-color-secondary); }
.company-task:last-child { border-bottom: 0; }.company-name { font-weight: 500; }.company-status { min-width: 0; }.company-status :deep(.el-tag) { height: auto; min-height: 22px; white-space: normal; }.task-meta { display: flex; flex-wrap: wrap; gap: 3px 14px; font-size: 12px; color: var(--el-text-color-regular); }
.company-actions { display: grid; justify-items: start; gap: 6px; }
.company-task :deep(.el-button) { margin: 0; height: auto; min-height: 24px; white-space: normal; text-align: left; justify-self: start; }.preparation-empty { margin: 8px 0 0; color: var(--el-text-color-regular); }
.preparation-review { margin-top: 16px; }.preparation-review header { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 14px; }.preparation-review h3 { margin: 0; font-size: 13px; font-weight: 600; }.preparation-review header > span { font-size: 12px; color: var(--el-text-color-regular); }.review-explanation { margin: 5px 0; color: var(--el-text-color-regular); }
.calculation-note { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--el-border-color-lighter); color: var(--el-text-color-regular); }.calculation-note :deep(.el-button) { margin: 0; flex-shrink: 0; }
.preparation-guide p, .preparation-guide strong, .preparation-guide span, .company-detail { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 1100px) { .company-columns { display: none; }.company-task { grid-template-columns: minmax(0,1fr) minmax(0,1fr); gap: 5px 12px; }.company-detail { grid-column: 1 / -1; }.company-actions { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 5px 12px; } }
@media (max-width: 768px) {
  .guide-link { min-height: 44px; }.company-task { padding: 9px 0; }.company-task :deep(.el-button) { min-height: 44px; max-width: 100%; }.company-actions .no-action { display: none; }.calculation-note { align-items: flex-start; flex-direction: column; gap: 8px; }.calculation-note :deep(.el-button) { min-height: 44px; }
}
</style>
