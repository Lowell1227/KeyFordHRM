<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { recruitmentDemandsApi } from '@/api/recruitment-demands.api';
import type { RecruitmentDemandMergePreview, RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { demandErrorMessage, demandName } from '../demand-presentation';
import { formatDate } from '@/utils/date';
import { useRecruitmentLeaveGuard } from '../../talent/useRecruitmentLeaveGuard';

const props = defineProps<{ demand: RecruitmentDemandView; disabled: boolean }>();
const emit = defineEmits<{ completed: [id: string, unmerged: boolean] }>();
const mode = ref<'merge' | 'unmerge' | null>(null);
const choices = ref<RecruitmentDemandView[]>([]);
const preview = ref<RecruitmentDemandMergePreview | null>(null);
const targetId = ref(''), reason = ref(''), error = ref(''), reasonError = ref('');
const saving = ref(false), checking = ref(false), searching = ref(false);
const revision = ref(0);
let searchEpoch = 0, checkEpoch = 0;
const label = computed(() => mode.value === 'unmerge' ? '取消归并' : '归并需求');
const hasReason = computed(() => !!reason.value.trim());
const leave = useRecruitmentLeaveGuard({
  dirty: () => !!mode.value && hasReason.value,
  busy: () => saving.value,
  discard: () => reset(),
});
defineExpose({ prepareToLeave: leave.prepareToLeave });

function reset() {
  ++searchEpoch;
  ++checkEpoch;
  mode.value = null;
  preview.value = null;
  choices.value = [];
  targetId.value = '';
  reason.value = '';
  error.value = '';
  reasonError.value = '';
  searching.value = false;
  checking.value = false;
}
watch(() => props.demand.id, reset);

async function findChoices(keyword = '') {
  if (mode.value !== 'merge') return;
  const epoch = ++searchEpoch;
  searching.value = true;
  try {
    const result = await recruitmentDemandsApi.intentOptions({ deptId: props.demand.deptId || undefined, keyword, pageSize: 20 });
    if (epoch !== searchEpoch) return;
    const selected = choices.value.find(row => row.id === targetId.value);
    const eligible = result.items.filter(row => row.id !== props.demand.id && row.sourceKind === 'local' && row.usable
      && row.approvedHeadcount === props.demand.approvedHeadcount && !row.mergedSourceId);
    choices.value = selected && !eligible.some(row => row.id === selected.id) ? [selected, ...eligible] : eligible;
  } catch (cause) {
    if (epoch === searchEpoch) error.value = demandErrorMessage(cause);
  } finally {
    if (epoch === searchEpoch) searching.value = false;
  }
}

function open(next: 'merge' | 'unmerge') {
  reset();
  revision.value = props.demand.revision;
  mode.value = next;
  if (next === 'merge') void findChoices();
}

async function inspectTarget() {
  const epoch = ++checkEpoch, id = targetId.value;
  preview.value = null;
  error.value = '';
  checking.value = Boolean(id);
  if (!id) return;
  try {
    const result = await recruitmentDemandsApi.mergePreview(props.demand.id, id);
    if (epoch === checkEpoch) preview.value = result;
  } catch (cause) {
    if (epoch === checkEpoch) error.value = demandErrorMessage(cause);
  } finally {
    if (epoch === checkEpoch) checking.value = false;
  }
}

async function close(done?: () => void) {
  if (await leave.prepareToLeave()) {
    reset();
    done?.();
  }
}

async function submit() {
  const action = mode.value, data = preview.value, trimmed = reason.value.trim();
  if (!action || saving.value || checking.value || (action === 'merge' && !data)) return;
  if (!trimmed) {
    reasonError.value = '请填写原因';
    return;
  }
  saving.value = true;
  error.value = '';
  try {
    const result = data && action === 'merge'
      ? await recruitmentDemandsApi.merge(data.source.id, { targetId: data.target.id, sourceRevision: data.source.revision,
        targetRevision: data.target.revision, occupiedCount: data.occupiedCount, reason: trimmed })
      : await recruitmentDemandsApi.unmerge(props.demand.id, { expectedRevision: revision.value, reason: trimmed });
    reset();
    emit('completed', result.id, action === 'unmerge');
  } catch (cause) {
    error.value = demandErrorMessage(cause);
    if (action === 'merge') preview.value = null;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <el-button v-if="demand.allowedActions?.includes('merge')" :disabled="disabled" link @click="open('merge')">归并需求</el-button>
  <el-button v-if="demand.allowedActions?.includes('unmerge')" :disabled="disabled" link @click="open('unmerge')">取消归并</el-button>
  <el-dialog :model-value="mode !== null" :title="label" width="min(520px, 94vw)" append-to-body
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="close">
    <el-form label-position="top" @submit.prevent="submit">
      <p class="merge-note">{{ mode === 'merge' ? '同一个招聘名额可归入主单，两张需求的办理历史均可查看。' : '取消后，两张需求将分别显示并计算名额。' }}</p>
      <template v-if="mode === 'merge'">
        <p class="merge-note">归并来源 {{ demandName(demand) }} · {{ formatDate(demand.createdAt) }}</p>
        <el-form-item label="主需求" required>
          <el-select v-model="targetId" filterable remote :remote-method="findChoices" aria-label="主需求" :loading="searching"
            :disabled="saving" placeholder="搜索同部门的获批需求" @change="inspectTarget">
            <el-option v-for="row in choices" :key="row.id" :value="row.id"
              :label="[demandName(row), row.positionName, formatDate(row.createdAt)].filter(Boolean).join(' · ')" />
          </el-select>
        </el-form-item>
        <dl v-if="preview" class="merge-totals" aria-label="归并后名额">
          <div><dt>批准</dt><dd>{{ preview.approvedHeadcount }} 人</dd></div>
          <div><dt>已占</dt><dd>{{ preview.occupiedCount }} 人</dd></div>
          <div><dt>已到岗</dt><dd>{{ preview.hiredCount }} 人</dd></div>
          <div><dt>剩余</dt><dd>{{ preview.remainingCount }} 人</dd></div>
        </dl>
      </template>
      <el-form-item v-if="mode === 'unmerge' || preview" :label="mode === 'unmerge' ? '取消原因' : '归并原因'" required :error="reasonError">
        <el-input v-model="reason" :aria-label="mode === 'unmerge' ? '取消原因' : '归并原因'" maxlength="1000" type="textarea" :rows="3"
          :disabled="saving" @input="reasonError = ''" />
      </el-form-item>
      <p v-if="error" role="alert" class="merge-error">{{ error }}
        <el-button v-if="mode === 'merge' && targetId" type="primary" link :disabled="saving || checking" @click="inspectTarget">重新核对</el-button>
      </p>
    </el-form>
    <template #footer>
      <el-button :disabled="saving" @click="close()">关闭</el-button>
      <el-button type="primary" :loading="saving || checking" :disabled="mode === 'merge' && !preview" @click="submit">{{ label }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.merge-note { margin: 0 0 12px; overflow-wrap: anywhere; line-height: 1.6; }
.merge-totals { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0 0 16px; }
.merge-totals dt { color: var(--el-text-color-secondary); }
.merge-totals dd { margin: 4px 0 0; color: var(--el-text-color-primary); font-weight: 600; }
.merge-error { color: var(--el-color-danger); overflow-wrap: anywhere; }
</style>
