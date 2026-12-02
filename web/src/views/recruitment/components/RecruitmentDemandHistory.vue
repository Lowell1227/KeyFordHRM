<script setup lang="ts">
import { computed } from 'vue';
import type { RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { demandHistory, demandSteps } from '../demand-history';
import { formatDateTime } from '@/utils/date';

const props = defineProps<{ demand: RecruitmentDemandView }>();
const steps = computed(() => demandSteps(props.demand));
const history = computed(() => demandHistory(props.demand.events));
</script>

<template>
  <section aria-label="需求办理进度" class="demand-process">
    <ol class="demand-process__steps">
      <li v-for="step in steps" :key="step.title" :data-state="step.state" :aria-current="step.state === 'current' ? 'step' : undefined">
        <span class="demand-process__dot" aria-hidden="true" />
        <strong>{{ step.title }}</strong>
        <span>{{ step.description }}</span>
      </li>
    </ol>
    <el-collapse>
      <el-collapse-item title="办理记录" name="history">
        <ol v-if="history.length" class="demand-process__history" aria-label="需求时间线">
          <li v-for="event in history" :key="event.id">
            <header><strong>{{ event.title }}</strong><span>{{ event.actorName }}</span></header>
            <time :datetime="event.createdAt">{{ formatDateTime(event.createdAt) }}</time>
            <p v-for="detail in event.details" :key="detail">{{ detail }}</p>
          </li>
        </ol>
        <p v-else class="demand-process__empty">暂无办理记录</p>
      </el-collapse-item>
    </el-collapse>
  </section>
</template>

<style scoped>
.demand-process { margin: 18px 0; }
.demand-process__steps { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); padding: 0; margin: 0 0 14px; list-style: none; }
.demand-process__steps li { display: grid; gap: 5px; position: relative; color: var(--el-text-color-secondary); min-width: 0; padding-right: 8px; font-size: 12px; }
.demand-process__steps li::before { content: ''; position: absolute; top: 6px; left: 14px; right: 0; height: 1px; background: var(--el-border-color); }
.demand-process__steps li:last-child::before { display: none; }
.demand-process__steps strong { font-weight: 500; font-size: 13px; }
.demand-process__dot { width: 11px; height: 11px; border-radius: 50%; background: var(--el-fill-color-darker); border: 1px solid var(--el-border-color); z-index: 1; }
.demand-process__steps [data-state='done'] { color: var(--el-text-color-regular); }
.demand-process__steps [data-state='done'] .demand-process__dot { background: var(--el-color-success); border-color: var(--el-color-success); }
.demand-process__steps [data-state='current'] { color: var(--el-color-primary); }
.demand-process__steps [data-state='current'] .demand-process__dot { background: var(--el-color-primary); border-color: var(--el-color-primary); }
.demand-process__steps [data-state='stopped'] { color: var(--el-color-warning-dark-2); }
.demand-process__steps [data-state='stopped'] .demand-process__dot { background: var(--el-color-warning); }
.demand-process__history { list-style: none; margin: 8px 0; padding-left: 14px; border-left: 1px solid var(--el-border-color); }
.demand-process__history li { position: relative; padding: 0 0 20px 8px; overflow-wrap: anywhere; }
.demand-process__history li::before { content: ''; width: 7px; height: 7px; border-radius: 50%; background: var(--el-border-color-darker); position: absolute; left: -18px; top: 6px; }
.demand-process__history header { display: flex; flex-wrap: wrap; gap: 8px; font-size: 13px; }
.demand-process__history header strong { font-weight: 500; }
.demand-process__history header span, time, .demand-process__empty { color: var(--el-text-color-secondary); }
time { display: block; font-size: 12px; margin-top: 3px; }
.demand-process__history p { margin: 6px 0 0; font-size: 13px; white-space: pre-wrap; }
</style>
