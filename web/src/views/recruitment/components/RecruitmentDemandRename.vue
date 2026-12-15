<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { RecruitmentDemandView } from '@/types/recruitment-demand.types';
import { recruitmentDemandsApi } from '@/api/recruitment-demands.api';
import { demandErrorMessage, demandName } from '../demand-presentation';
import { useRecruitmentLeaveGuard } from '../../talent/useRecruitmentLeaveGuard';

const props = defineProps<{ demand: RecruitmentDemandView; editable: boolean }>();
const emit = defineEmits<{ updated: [] }>();
const opened = ref(false), busy = ref(false), blocked = ref(false), error = ref('');
const currentName = ref(''), expectedRevision = ref(0), id = ref(''), baseline = ref('');
const form = reactive({ name: '', reason: '' }), errors = reactive({ name: '', reason: '' });
const available = computed(() => props.editable && !props.demand.deletedAt && props.demand.allowedActions?.includes('rename'));
const snapshot = () => JSON.stringify(form);
const leave = useRecruitmentLeaveGuard({ dirty: () => opened.value && snapshot() !== baseline.value, busy: () => busy.value,
  discard: () => { opened.value = false; } });
async function prepareToLeave() { return leave.prepareToLeave(); }
defineExpose({ prepareToLeave });
function begin() {
  if (!available.value || busy.value) return;
  id.value = props.demand.id; expectedRevision.value = props.demand.revision; currentName.value = demandName(props.demand);
  Object.assign(form, { name: currentName.value, reason: '' }); Object.assign(errors, { name: '', reason: '' });
  baseline.value = snapshot(); blocked.value = false; error.value = ''; opened.value = true;
}
async function close(done?: () => void) {
  if (await prepareToLeave()) { opened.value = false; done?.(); }
}
async function refresh() {
  if (busy.value || !opened.value) return;
  busy.value = true; error.value = '';
  try {
    const latest = await recruitmentDemandsApi.detail(id.value);
    currentName.value = demandName(latest); expectedRevision.value = latest.revision;
    if (!props.editable || !latest.allowedActions?.includes('rename')) { blocked.value = true; error.value = '当前需求无法修改名称，请返回核对状态或权限。'; return; }
    if (currentName.value === form.name.trim()) { opened.value = false; baseline.value = snapshot(); emit('updated'); return; }
    blocked.value = false;
  } catch (cause) { blocked.value = true; error.value = demandErrorMessage(cause); }
  finally { busy.value = false; }
}
async function save() {
  if (busy.value || blocked.value || !available.value) return;
  errors.name = !form.name.trim() ? '请填写新名称' : form.name.trim().length > 100 || /[\u0000-\u001f\u007f]/u.test(form.name.trim()) ? '名称须在100字以内，不能包含换行或控制字符' : '';
  errors.reason = !form.reason.trim() ? '请填写修改原因' : form.reason.trim().length > 1000 ? '修改原因须在1000字以内' : '';
  if (errors.name || errors.reason) return;
  busy.value = true; error.value = '';
  try {
    await recruitmentDemandsApi.rename(id.value, { expectedRevision: expectedRevision.value, name: form.name.trim(), reason: form.reason.trim() });
    opened.value = false; baseline.value = snapshot(); emit('updated');
  } catch (cause) { blocked.value = true; error.value = demandErrorMessage(cause); }
  finally { busy.value = false; }
}
watch(() => props.demand.id, () => { opened.value = false; });
</script>

<template>
  <el-button v-if="available" link type="primary" :disabled="busy" @click="begin">修改名称</el-button>
  <el-dialog v-model="opened" title="修改名称" width="min(480px, 94vw)" append-to-body :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" :before-close="close">
    <p class="rename-current">当前名称：{{ currentName }}</p>
    <p class="rename-help">仅调整招聘名称，原审批、人数和在办流程保留。部门、职责或人数变化需重新申请审核。</p>
    <el-form label-position="top" @submit.prevent="save">
      <el-form-item label="新名称" required :error="errors.name"><el-input v-model="form.name" aria-label="新名称" maxlength="100" :disabled="busy" @input="errors.name = ''" /></el-form-item>
      <el-form-item label="修改原因" required :error="errors.reason"><el-input v-model="form.reason" aria-label="修改原因" type="textarea" :rows="3" maxlength="1000" :disabled="busy" @input="errors.reason = ''" /></el-form-item>
    </el-form>
    <p v-if="!available" role="alert" class="rename-error">当前需求无法修改名称，请核对状态或权限。</p>
    <div v-if="error" role="alert" class="rename-error">{{ error }} <el-button link type="primary" :disabled="busy" @click="refresh">核对最新</el-button></div>
    <template #footer><el-button :disabled="busy" @click="close()">取消</el-button><el-button type="primary" :loading="busy" :disabled="blocked || !available" @click="save">保存</el-button></template>
  </el-dialog>
</template>

<style scoped>
.rename-current { margin: 0 0 8px; overflow-wrap: anywhere; }
.rename-help { margin: 0 0 18px; font-size: 13px; line-height: 1.6; color: var(--el-text-color-secondary); }
.rename-error { color: var(--el-color-danger); overflow-wrap: anywhere; font-size: 13px; }
</style>
