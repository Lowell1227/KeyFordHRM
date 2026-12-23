<script setup lang="ts">
import { monthlyOriginQuery } from '@/router/payroll-return-context';
import { computed, ref, watch } from 'vue';
import type { WorkspaceCompany } from './payroll-workspace';
import PayrollTaskCounts from './PayrollTaskCounts.vue';
import PayrollTaskGuideDrawer from './PayrollTaskGuideDrawer.vue';
import PayrollTaskSection from './PayrollTaskSection.vue';
import { currentPreparationTask, preparationGroup, preparationTopics } from './payroll-preparation';
import type { PreparationTaskItem } from './payroll-preparation';

const props = defineProps<{ companies: WorkspaceCompany[]; suspended: boolean }>();
const emit = defineEmits<{ 'open-task': [item: PreparationTaskItem, group: string] }>();
const checking = computed(() => props.suspended || props.companies.some(company => company.state === 'loading'));
const sections = [...preparationTopics, { key: 'parameters', title: '提交资料与主管审核' }];
const groups = computed(() => checking.value ? [] : sections.map(topic => ({
  ...topic, ...preparationGroup(props.companies, topic.key),
})));
const visibleGroups = computed(() => groups.value.filter(group => group.rows.length));
const restrictedTopics = computed(() => groups.value.filter(group => !group.rows.length && group.restricted.length).map(group => group.title));
const countsKnown = computed(() => props.companies.some(company => company.state === 'ready'));
const guideOpen = ref(false), guideKey = ref('');
const guideTopic = computed(() => preparationTopics.find(topic => topic.key === guideKey.value));
const guideTitle = computed(() => (guideTopic.value?.title || '提交资料与主管审核') + '办理说明');
const guideActionable = computed(() => groups.value.find(group => group.key === guideKey.value)?.rows.some(row => row.canAct));
watch(() => [props.suspended, props.companies.map(row => `${row.subject.id}:${row.summary?.month ?? ''}`).join('|')], () => { guideOpen.value = false; guideKey.value = ''; });
function scheduleTarget(id: string) {
  const company = props.companies.find(row => row.subject.id === id);
  const month = company?.summary?.month;
  if (company?.state !== 'ready' || company.summary?.subjectId !== id || !month || !company.subject.capabilities.some(cap => cap === 'attendance_edit' || cap === 'attendance_seal')) return;
  return { path: '/payroll/schedules', query: {
    subjectId: id, month, ...monthlyOriginQuery(month, 'prepare', props.companies.map(row => row.subject.id)),
  } };
}
function openTask(item: PreparationTaskItem, group: string) {
  const current = currentPreparationTask(props.companies, item, props.suspended);
  if (current) emit('open-task', current, group);
}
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
            <PayrollTaskCounts v-else-if="countsKnown" :complete-label="group.key === 'roster' ? '已纳入' : undefined" :pending="group.counts.pending" :complete="group.counts.complete" :other="group.counts.other" />
            <span v-else class="task-meta">待核实</span>
          </template>
          <div v-for="row in group.rows" :key="row.subjectId" class="company-task payroll-task-row"
            tabindex="-1" :data-return-row="row.subjectId + '.' + group.key">
            <strong class="company-name">{{ row.companyName }}</strong>
            <div class="company-status"><el-tag :type="tone(row.status, row.decision)" size="small">{{ row.statusLabel }}</el-tag></div>
            <div class="company-detail">
              <p>{{ row.detail }}</p>
              <p v-if="group.key === 'attendance' && row.status === 'complete'" class="task-meta">排班与审批差异请在考勤核对中单独查看。</p>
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
              <span v-else-if="group.key !== 'attendance' || !scheduleTarget(row.subjectId)" class="task-meta no-action">—</span>
              <RouterLink v-if="group.key === 'attendance' && !suspended && scheduleTarget(row.subjectId)"
                :to="scheduleTarget(row.subjectId)!" target="_blank" rel="noopener noreferrer">月度排班</RouterLink>
              <el-button v-if="row.deductionView?.to" link type="primary" title="在新标签页打开" :disabled="suspended" @click="openTask(row.deductionView, group.key)">查看扣缴资料</el-button>
            </div>
          </div>
          <p v-if="group.restricted.length" class="task-meta">无查看权限 · {{ group.restricted.join('、') }}</p>
        </PayrollTaskSection>
      </li>
    </ol>
    <p v-if="restrictedTopics.length" class="task-meta">无查看权限 · {{ restrictedTopics.join('、') }}</p>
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
