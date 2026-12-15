<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';
import PayrollTaskSection from './PayrollTaskSection.vue';
import PayrollNextStep from './PayrollNextStep.vue';
import { currentPreparationTask, preparationCompanyState, preparationNextState, preparationTaskCounts, preparationTopics } from './payroll-preparation';
import type { PreparationTaskItem } from './payroll-preparation';

const props = defineProps<{ companies: WorkspaceCompany[]; suspended: boolean }>();
const emit = defineEmits<{ 'open-task': [item: PreparationTaskItem, group: string]; 'show-calculation': [] }>();
const checking = computed(() => props.suspended || props.companies.some(company => company.state === 'loading'));
const sections = [...preparationTopics, { key: 'parameters', title: '提交资料与主管审核' }];
const groups = computed(() => checking.value ? [] : sections.map(topic => {
  const states = props.companies.map(company => preparationCompanyState(company, topic.key));
  const rows = states.filter(row => row.status !== 'restricted');
  return { ...topic, rows,
    restricted: states.filter(row => row.status === 'restricted').map(row => row.companyName),
    reviewsClear: topic.key === 'parameters' && rows.length > 0 && rows.every(row => row.decision === 'complete'),
    counts: preparationTaskCounts(props.companies, topic.key) };
}));
const visibleGroups = computed(() => groups.value.filter(group => group.rows.length));
const restrictedTopics = computed(() => groups.value.filter(group => !group.rows.length && group.restricted.length).map(group => group.title));
const countsKnown = computed(() => props.companies.some(company => company.state === 'ready'));
const nextState = computed(() => preparationNextState(props.suspended ? [] : props.companies));
const canCalculate = computed(() => !props.suspended && nextState.value.ready);
const guideOpen = ref(false), guideKey = ref('');
const guideTopic = computed(() => preparationTopics.find(topic => topic.key === guideKey.value));
const guideTitle = computed(() => (guideTopic.value?.title || '提交资料与主管审核') + '办理说明');
const guideActionable = computed(() => !props.suspended && props.companies.some(company => preparationCompanyState(company, guideKey.value).canAct));
watch(() => [props.suspended, props.companies.map(row => `${row.subject.id}:${row.summary?.month ?? ''}`).join('|')], () => { guideOpen.value = false; guideKey.value = ''; });
function openTask(item: PreparationTaskItem, group: string) {
  const current = currentPreparationTask(props.companies, item, props.suspended);
  if (current) emit('open-task', current, group);
}
function showCalculation() { if (canCalculate.value) emit('show-calculation'); }
function showGuide(key: string) { if (!props.suspended) { guideKey.value = key; guideOpen.value = true; } }
function tone(status: string, decision: string): 'success' | 'warning' | 'info' { return status === 'complete' ? 'success' : decision === 'you' || ['blocked', 'unavailable'].includes(status) ? 'warning' : 'info'; }
</script>

<template>
  <section class="preparation-guide" aria-label="本月工资资料准备清单" data-testid="payroll-preparation-guide">
    <p v-if="checking" class="task-meta" aria-live="polite">{{ suspended ? '正在核对范围' : '正在读取' }}</p>
    <p v-else-if="!companies.length" class="task-meta">请先选择已获授权的发薪公司。</p>
    <ol v-else class="preparation-steps">
      <li v-for="(group, index) in visibleGroups" :key="group.key" :data-testid="group.key === 'parameters' ? 'preparation-review' : `preparation-step-${group.key}`">
        <PayrollTaskSection :id="group.key === 'parameters' ? undefined : `preparation-body-${group.key}`" :title="group.title" :number="index + 1" :has-rows="true" :guide-label="group.title + '办理说明'" :guide-disabled="suspended" @guide="showGuide(group.key)">
          <template #summary>
            <el-tag v-if="group.reviewsClear" type="info" size="small">{{ group.rows.length }} 家公司无待审资料</el-tag>
            <PayrollTaskCounts v-else-if="countsKnown" :pending="group.counts.pending" :complete="group.counts.complete" :other="group.counts.other" />
            <span v-else class="task-meta">待核实</span>
          </template>
          <div v-for="row in group.rows" :key="row.subjectId" class="company-task payroll-task-row"
            tabindex="-1" :data-return-row="row.subjectId + '.' + group.key">
            <strong class="company-name">{{ row.companyName }}</strong>
            <div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
            <div class="company-detail">
              <p>{{ row.detail }}</p>
              <p v-if="row.handler || row.countText" class="task-meta">
                <span v-if="row.handler">{{ row.decision === 'waiting' ? '等待' : '办理人' }}：{{ row.handler }}</span>
                <span v-if="row.countText">{{ row.countText }}</span>
              </p>
              <p v-if="row.contact" class="task-meta">{{ row.contact }}</p>
            </div>
            <div class="company-actions payroll-task-action">
              <el-button v-if="row.item?.to" :key="row.item.id" :link="row.item.key !== 'calculation' || !row.canAct" type="primary"
                :title="row.item.to.query.panel === 'roster' ? '查看本月发薪名单' : '在新标签页打开'"
                :disabled="suspended" @click="openTask(row.item, group.key)">{{ row.actionLabel }}</el-button>
              <span v-else class="task-meta no-action">—</span>
              <el-button v-if="row.deductionView?.to" link type="primary" title="在新标签页打开" :disabled="suspended" @click="openTask(row.deductionView, group.key)">查看扣缴资料</el-button>
            </div>
          </div>
          <p v-if="group.restricted.length" class="task-meta">无查看权限 · {{ group.restricted.join('、') }}</p>
        </PayrollTaskSection>
      </li>
    </ol>
    <p v-if="restrictedTopics.length" class="task-meta">无查看权限 · {{ restrictedTopics.join('、') }}</p>
    <PayrollNextStep v-if="canCalculate" :message="nextState.detail" label="下一步：工资总表" :disabled="suspended" data-testid="preparation-next-step" @advance="showCalculation" />
    <PayrollTaskGuideDrawer v-model="guideOpen" :title="guideTitle">
      <template v-if="guideTopic">
        <p>{{ guideActionable ? '按公司选择待办事项。' : '以下说明适用于新增或修改资料。' }}</p>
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
.preparation-steps { padding: 0; margin: 0; list-style: none; }
.guide-details { margin: 12px 0; }.guide-details dt { margin-top: 12px; font-weight: 600; }.guide-details dd { margin: 4px 0 0; line-height: 22px; }
.company-detail p { margin: 0; }
.task-meta { display: flex; flex-wrap: wrap; gap: 3px 14px; font-size: 12px; color: var(--el-text-color-regular); }
.preparation-guide p, .preparation-guide strong, .preparation-guide span, .company-detail { min-width: 0; overflow-wrap: anywhere; }
</style>
