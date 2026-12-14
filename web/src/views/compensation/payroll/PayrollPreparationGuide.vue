<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';
import PayrollTaskSection from './PayrollTaskSection.vue';
import { currentPreparationTask, preparationCompanyState, preparationDateTask, preparationNextState, preparationPrimary, preparationTaskCounts, preparationTopics } from './payroll-preparation';
import type { PreparationTaskItem } from './payroll-preparation';

const props = defineProps<{ companies: WorkspaceCompany[]; suspended: boolean }>();
const emit = defineEmits<{ 'open-task': [item: PreparationTaskItem]; 'show-calculation': [] }>();
const checking = computed(() => props.suspended || props.companies.some(company => company.state === 'loading'));
const primary = computed(() => checking.value ? undefined : preparationPrimary(props.companies));
const groups = computed(() => preparationTopics.map(topic => {
  const rows = checking.value ? [] : props.companies.map(company => ({ ...preparationCompanyState(company, topic.key), dateTask: topic.key === 'deductions' ? preparationDateTask(company) : undefined }));
  return { ...topic, rows,
    counts: props.suspended ? { pending: 0, complete: 0, other: ['正在核对范围'] } : preparationTaskCounts(props.companies, topic.key) };
}));
const reviews = computed(() => checking.value ? [] : props.companies.map(company => preparationCompanyState(company, 'parameters')));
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
  if (checking.value) return '正在读取本月资料。';
  if (!props.companies.length) return '请先选择已获授权的发薪公司和工资归属月。';
  if (primary.value?.key === 'parameters') return '先处理待你审核的资料，再继续核对本月准备项。';
  const index = preparationTopics.findIndex(topic => topic.key === primary.value?.key);
  return index >= 0 ? index === 0 ? '先完成第1步：设置或核对工资规则与发薪名单。' : `接着核对第${index + 1}步：${preparationTopics[index]!.title}。`
    : props.companies.every(company => preparationTopics.every(topic => preparationCompanyState(company, topic.key).decision === 'complete'))
      ? '各项准备状态如下，资料审核见下方。'
      : '请查看等待人或待核实事项。';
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
    <header v-if="!canCalculate" class="guide-start" aria-live="polite">
      <strong>{{ instruction }}</strong>
      <span v-if="primary">{{ primary.companyName }} · {{ primary.to!.label }}</span>
    </header>
    <ol class="preparation-steps">
      <li v-for="(group, index) in groups" :key="group.key" :data-testid="`preparation-step-${group.key}`">
        <PayrollTaskSection :id="`preparation-body-${group.key}`" :title="group.title" :number="index + 1" :has-rows="group.rows.length > 0" :guide-label="group.title + '办理说明'" :guide-disabled="suspended" @guide="showGuide(group.key)">
          <template #summary><PayrollTaskCounts v-if="countsKnown" :pending="group.counts.pending" :complete="group.counts.complete" :other="group.counts.other" /><span v-else-if="!checking && companies.length" class="task-meta">{{ countFeedback }}</span></template>
          <div v-for="row in group.rows" :key="row.subjectId" class="company-task payroll-task-row">
            <strong class="company-name">{{ row.companyName }}</strong><div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
            <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.dateTask" class="task-meta">在核算时填写实际发薪日；扣缴缺项回本步补齐送审。</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
            <div class="company-actions payroll-task-action"><el-button v-if="row.dateTask" type="primary" :disabled="suspended" @click="openTask(row.dateTask)">打开核算记录</el-button><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.dateTask ? '查看扣缴资料' : row.actionLabel }}</el-button><span v-if="!row.dateTask && !row.item?.to" class="task-meta no-action">—</span></div>
          </div>
        </PayrollTaskSection>
      </li>
    </ol>
    <PayrollTaskSection title="提交资料与主管审核" :has-rows="reviews.length > 0" guide-label="提交资料与主管审核办理说明" :guide-disabled="suspended" data-testid="preparation-review" @guide="showGuide('parameters')">
      <template #summary><template v-if="countsKnown"><el-tag v-if="reviewsClear" type="info" size="small">当前无待审 {{ reviews.length }}</el-tag><PayrollTaskCounts v-else :pending="reviewCounts.pending" :complete="reviewCounts.complete" :other="reviewCounts.other" /></template><span v-else-if="!checking && companies.length" class="task-meta">{{ countFeedback }}</span></template>
      <div v-for="row in reviews" :key="row.subjectId" class="company-task payroll-task-row">
        <strong class="company-name">{{ row.companyName }}</strong><div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
        <div class="company-detail"><p>{{ row.detail }}</p><p v-if="row.handler || row.countText" class="task-meta"><span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span><span v-if="row.countText">{{ row.countText }}</span></p><p v-if="row.contact" class="task-meta">{{ row.contact }}</p></div>
        <div class="company-actions payroll-task-action"><el-button v-if="row.item?.to" link type="primary" :disabled="suspended" @click="openTask(row.item)">{{ row.actionLabel }}</el-button><span v-else class="task-meta no-action">—</span></div>
      </div>
    </PayrollTaskSection>
    <footer v-if="canCalculate" class="calculation-note" data-testid="preparation-next-step"><p>{{ nextState.detail }}</p><el-button type="primary" :disabled="suspended" @click="showCalculation">下一步：工资总表</el-button></footer>
    <PayrollTaskGuideDrawer v-model="guideOpen" :title="guideTitle">
      <template v-if="guideTopic">
        <p>{{ guideActionable ? '按各公司的待办进入原页面办理。' : '以下说明适用于新增或修改资料。' }}</p>
        <dl class="guide-details"><dt>准备什么</dt><dd>{{ guideTopic.prepare }}</dd><dt>在哪填写</dt><dd>{{ guideTopic.where }}</dd><dt>完成标志</dt><dd>{{ guideTopic.done }}</dd></dl>
        <p v-for="line in guideTopic.flow || []" :key="line">{{ line }}</p>
      </template>
      <template v-else>
        <p>新增或修改的工资规则、个人工资和扣缴资料，保存草稿后需在原页面点“提交主管审核”。已提交的等待当前办理人，退回后才修改并重新提交。</p>
        <p>当前无待审仅表示没有待审单。资料是否齐全看清单；工资最终审批另行办理。</p>
      </template>
    </PayrollTaskGuideDrawer>
  </section>
</template>

<style scoped>
.preparation-guide { min-width: 0; font-size: 13px; line-height: 21px; }
.guide-start { display: grid; gap: 3px; padding: 0 0 10px; }.guide-start > span { color: var(--el-text-color-regular); font-size: 12px; }
.preparation-steps { padding: 0; margin: 0; list-style: none; }
.guide-details { margin: 12px 0; }.guide-details dt { margin-top: 12px; font-weight: 600; }.guide-details dd { margin: 4px 0 0; line-height: 22px; }
.company-detail p, .calculation-note p { margin: 0; }
.task-meta { display: flex; flex-wrap: wrap; gap: 3px 14px; font-size: 12px; color: var(--el-text-color-regular); }
.calculation-note { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-top: 16px; padding: 12px 14px; border: 1px solid var(--el-color-primary-light-7); border-radius: 6px; background: var(--el-color-primary-light-9); color: var(--el-text-color-regular); }.calculation-note :deep(.el-button) { min-height: 40px; margin: 0; flex-shrink: 0; font-weight: 600; }
.preparation-guide p, .preparation-guide strong, .preparation-guide span, .company-detail { min-width: 0; overflow-wrap: anywhere; }
@media (max-width: 768px) {
  .calculation-note { align-items: stretch; flex-direction: column; gap: 10px; }.calculation-note :deep(.el-button) { width: 100%; min-height: 44px; }
}
</style>
