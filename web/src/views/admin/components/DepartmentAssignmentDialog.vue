<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { AxiosError } from 'axios';
import { employeeArchivesApi } from '@/api/employee-archives.api';
import type { Department } from '@/types/api.types';

type Member = { id: string; name: string };
type Assignment = { departmentId: string; userIds: string[] };
type RecheckReason = 'unknown' | 'conflict' | 'forbidden';

const props = defineProps<{
  modelValue: boolean;
  members: Member[];
  departments: Department[];
  initialDepartmentId?: string;
  canAssign: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  saved: [result: Assignment & { submitted: number }];
  recheck: [result: Assignment & { reason: RecheckReason }];
}>();

const step = ref<'choose' | 'review' | 'saving' | 'closed'>('closed');
const people = ref<Member[]>([]);
const departmentId = ref('');
const reviewedName = ref('');
const fieldError = ref('');
const blocked = ref<{ reason: RecheckReason; message: string } | null>(null);
const saving = computed(() => step.value === 'saving');
const choosing = computed(() => step.value === 'choose' || (step.value === 'closed' && !reviewedName.value));
const assignment = computed(() => ({
  departmentId: departmentId.value,
  userIds: people.value.map(person => person.id),
}));

// The parent's flattened list can still contain the original child arrays.
const roots = computed(() => {
  const children = new Set(props.departments.flatMap(item => item.children?.map(child => child.id) ?? []));
  return props.departments.filter(item => !children.has(item.id));
});
const treeProps = {
  label: 'name', children: 'children',
  disabled: (item: Record<string, unknown>) => item.isActive === false,
};
function findTarget(items: Department[], parent = ''): string {
  for (const item of items) {
    const path = item.fullPath || (parent ? parent + ' / ' + item.name : item.name);
    if (item.id === departmentId.value) return item.isActive === false ? '' : path;
    const child = item.children && findTarget(item.children, path);
    if (child) return child;
  }
  return '';
}
const target = computed(() => departmentId.value && findTarget(roots.value));

function checkScope() {
  if (blocked.value) return false;
  if (!props.canAssign) {
    blocked.value = { reason: 'forbidden', message: '没有更新部门归属的权限，请联系管理员核对授权。' };
  } else if (people.value.length !== props.members.length ||
    people.value.some((person, index) => person.id !== props.members[index]?.id || person.name !== props.members[index]?.name) ||
    (step.value === 'review' && reviewedName.value !== target.value)) {
    blocked.value = { reason: 'conflict', message: '人员或目标部门已变化，未保存。请返回列表核对。' };
  }
  return !blocked.value;
}

function back() {
  if (step.value !== 'review' || !checkScope()) return;
  step.value = 'choose';
  reviewedName.value = '';
}

function review() {
  if (step.value !== 'choose' || !checkScope() || !target.value) return;
  reviewedName.value = target.value;
  fieldError.value = '';
  step.value = 'review';
}

watch(() => props.modelValue, open => {
  if (!open || saving.value) return;
  people.value = props.members.map(({ id, name }) => ({ id, name }));
  departmentId.value = props.initialDepartmentId ?? '';
  step.value = 'choose';
  reviewedName.value = '';
  blocked.value = null;
  fieldError.value = '';
  if (!checkScope()) return;
  const ids = assignment.value.userIds;
  if (!ids.length || ids.length > 100 || ids.some(id => !id) || new Set(ids).size !== ids.length) {
    blocked.value = { reason: 'conflict', message: '请返回列表选择 1 至 100 名不重复的员工。' };
  } else if (departmentId.value && !target.value) {
    departmentId.value = '';
    fieldError.value = '原目标部门已不可用，请重新选择。';
  } else if (departmentId.value) {
    review();
  }
}, { immediate: true });

watch([() => props.canAssign, () => props.members, target], () => {
  if (props.modelValue && !saving.value && step.value !== 'closed') checkScope();
}, { deep: true });

function close() {
  if (saving.value || step.value === 'closed') return;
  step.value = 'closed';
  emit('update:modelValue', false);
  if (blocked.value) emit('recheck', { ...assignment.value, reason: blocked.value.reason });
}

function handleFailure(error: unknown) {
  const { status, data } = (error as AxiosError<{ code?: number; message?: string }>)?.response ?? {};
  const message = typeof data?.message === 'string' ? data.message : '';
  step.value = 'review';
  if (status === 403 || status === 401 || data?.code === 4003) {
    blocked.value = { reason: 'forbidden', message: '没有更新部门归属的权限，未保存。请联系管理员核对授权。' };
  } else if (status === 409 || status === 404 || data?.code === 4009 || data?.code === 4004) {
    // Missing employees also arrive as HTTP 400 with the conflict business code.
    blocked.value = { reason: 'conflict', message: '未保存：' + (message || '人员或部门状态已变化，请返回列表核对。') };
  } else if (status === 400 || status === 422) {
    back();
    fieldError.value = '未保存：' + (message || '请核对所选人员和目标部门。');
  } else {
    blocked.value = { reason: 'unknown', message: '更新结果未知，请先核对员工当前部门，不要重复更新。' };
  }
}

async function save() {
  if (!props.modelValue || step.value !== 'review' || !checkScope()) return;
  const request = assignment.value;
  step.value = 'saving';
  let submitted: number;
  try {
    const result = await employeeArchivesApi.submitDepartmentAssignments(request.userIds, request.departmentId);
    submitted = result.submitted;
    if (!Number.isInteger(submitted) || submitted < 0 || submitted > request.userIds.length) {
      return handleFailure(null);
    }
  } catch (error) {
    return handleFailure(error);
  }
  step.value = 'closed';
  emit('update:modelValue', false);
  emit('saved', { ...request, submitted });
}
</script>

<template>
  <el-dialog
    :model-value="modelValue" :title="choosing ? '批量归属部门' : '核对部门归属'"
    width="480px" destroy-on-close data-testid="department-assignment-dialog"
    :close-on-click-modal="false" :close-on-press-escape="!saving" :show-close="!saving" :before-close="close"
  >
    <div class="assignment-content">
      <p v-if="blocked" class="assignment-error" role="alert">{{ blocked.message }}</p>
      <template v-if="blocked?.reason !== 'forbidden'">
        <div v-if="choosing && !blocked">
          <label for="assignment-department">目标部门</label>
          <el-tree-select
            id="assignment-department" v-model="departmentId" :data="roots" node-key="id" :props="treeProps"
            check-strictly filterable placeholder="请选择目标部门" style="width: 100%" @change="fieldError = ''"
          />
          <p v-if="fieldError" class="assignment-error" role="alert">{{ fieldError }}</p>
          <p v-else-if="!roots.length" class="assignment-error" role="alert">暂无可选部门，请返回列表重新加载。</p>
        </div>
        <div v-else-if="reviewedName">
          <p>目标部门：<strong>{{ reviewedName }}</strong></p>
          <p v-if="!blocked">部门归属更新后立即生效。</p>
        </div>
        <div>
          <strong>已选员工（{{ people.length }} 人）</strong>
          <p class="assignment-names">{{ people.map(person => person.name).join('、') }}</p>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="assignment-actions">
        <el-button v-if="blocked" type="primary" @click="close">返回列表核对</el-button>
        <template v-else>
          <el-button :disabled="saving" @click="close">取消</el-button>
          <el-button v-if="choosing" type="primary" :disabled="!target" @click="review">核对归属</el-button>
          <template v-else>
            <el-button :disabled="saving" @click="back">返回修改</el-button>
            <el-button type="primary" :loading="saving" :disabled="saving" @click="save">立即更新 {{ people.length }} 人</el-button>
          </template>
        </template>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.assignment-content { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; line-height: 1.6; overflow-wrap: anywhere; }
.assignment-content label { display: block; margin-bottom: 6px; }
.assignment-content p { margin: 0; }
.assignment-content p + p, .assignment-content .assignment-names, .assignment-content .el-select + p { margin-top: 6px; }
.assignment-error { color: #b42318; }
.assignment-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.assignment-actions .el-button { margin: 0; }
@media (max-width: 768px) {
  .assignment-actions .el-button { min-height: 44px; padding-inline: 12px; }
  .assignment-content :deep(.el-select__wrapper) { min-height: 44px; }
}
</style>
