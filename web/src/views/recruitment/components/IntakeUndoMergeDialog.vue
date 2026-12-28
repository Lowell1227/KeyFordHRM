<script setup lang="ts">
import{computed,ref,watch}from'vue';
import{useAuthStore}from'@/stores/auth.store';
import{recruitmentIntakesApi}from'@/api/recruitment-intakes.api';
import type { IntakeMergeUndoInfo, IntakeUndoKind, IntakeUndoMergeRequest } from '@/types/recruitment-intake.types';
import { INTAKE_UNDO_LABELS } from '../intake-presentation';
const props = defineProps<{ modelValue: boolean; intakeId: string; label: string; enabled: boolean; kind: IntakeUndoKind }>();
const emit = defineEmits<{ 'update:modelValue': [boolean]; completed: [IntakeUndoKind]; busy: [boolean] }>();
const displayedKind = ref<IntakeUndoKind>('merge');
const undoAction = computed(() => INTAKE_UNDO_LABELS[displayedKind.value]);
const auth=useAuthStore(),plan=ref<IntakeMergeUndoInfo|null>(null),reason=ref(''),displayLabel=ref(''),sourceId=ref(''),error=ref(''),fieldError=ref(''),loading=ref(false),busy=ref(false),unknown=ref(false),intent=ref<IntakeUndoMergeRequest|null>(null);let epoch=0;
const canSubmit=computed(()=>props.enabled&&!busy.value&&!loading.value&&!!reason.value.trim()&&(unknown.value?!!intent.value:plan.value?.allowed===true));
async function load(){
 if(!props.enabled||busy.value||unknown.value)return;const token=++epoch,actor=auth.user?.id;loading.value=true;error.value='';plan.value=null;
 try{const result=await recruitmentIntakesApi.mergeUndo(props.intakeId);if(token!==epoch||actor!==auth.user?.id||!props.enabled)return;plan.value=result;displayedKind.value=result.undoKind||props.kind;sourceId.value=result.rootIntakeId;intent.value=null;}
 catch{if(token===epoch)error.value='撤销范围读取失败，请重试；未改动任何资料。';}finally{if(token===epoch)loading.value=false;}
}
watch(()=>props.modelValue,open=>{if(!open){epoch++;loading.value=false;return;}if(unknown.value&&intent.value){error.value='上次撤销结果待核实，请先核对当前显示的记录。';return;}if(sourceId.value!==props.intakeId)reason.value='';displayLabel.value=props.label;displayedKind.value=props.kind;sourceId.value=props.intakeId;fieldError.value='';void load();});
watch([()=>auth.user?.id,()=>props.enabled],()=>{epoch++;plan.value=null;reason.value='';intent.value=null;unknown.value=false;busy.value=false;loading.value=false;emit('busy',false);emit('update:modelValue',false);});
async function submit(){
 fieldError.value=reason.value.trim()?'':'请填写撤销原因';if(!canSubmit.value)return;
 const token=epoch,actor=auth.user?.id;busy.value=true;emit('busy',true);error.value='';intent.value??={requestId:crypto.randomUUID(),eventId:plan.value!.eventId!,expectedRevision:plan.value!.expectedRevision,reason:reason.value.trim()};
 try{await recruitmentIntakesApi.undoMerge(sourceId.value,intent.value);if(token!==epoch||actor!==auth.user?.id||!props.enabled)return;unknown.value=false;intent.value=null;emit('completed', displayedKind.value);emit('update:modelValue',false);}
 catch(cause){if(token!==epoch||actor!==auth.user?.id)return;const response=(cause as{response?:{status?:number;data?:{message?:string|string[]}}}).response;unknown.value=!response?.status||response.status>=500;const message=response?.data?.message;error.value=unknown.value?'结果待核实，请重试撤销；重复提交不会重复处理。':Array.isArray(message)?message.join('；'):message||'暂不能撤销，请刷新核对。';if(!unknown.value){intent.value=null;if(plan.value)plan.value.allowed=false;}}
 finally{if(token===epoch){busy.value=false;emit('busy',false);}}
}
</script>
<template>
 <el-dialog :model-value="modelValue" :title="undoAction" width="520px" class="intake-undo-dialog" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @update:model-value="value=>!busy&&emit('update:modelValue',value)">
  <p class="undo-source">{{ displayLabel }}</p>
  <p v-if="loading">正在核对后续办理记录…</p>
  <template v-else-if="plan">
    <p v-if="displayedKind === 'filing'">将这条收件恢复到入库前的状态。</p>
    <p v-else>将本次合并的 {{ plan.receiptCount }} 条投递恢复到合并前状态。</p>
    <p v-if="plan.archivesNewCandidate" class="undo-note">本次新建且未被后续业务使用的人才档案将归档，原附件保留在收件中。</p>
    <p v-else class="undo-note">解除本次新增的附件关联，人才资料和原附件继续保留。</p>
    <p class="undo-note">恢复的邮件材料另保留 30 天供重新核对。</p>
    <el-alert v-if="!plan.allowed" :title="plan.reason || '当前不能自动撤销，请刷新核对。'" type="warning" :closable="false" />
  </template>
  <el-form label-position="top" :disabled="busy||unknown||!enabled"><el-form-item label="撤销原因" required :error="fieldError"><el-input v-model="reason" type="textarea" :rows="2" maxlength="500" show-word-limit aria-label="撤销原因" placeholder="简要说明撤销原因"/></el-form-item></el-form>
  <el-alert v-if="error" :title="error" type="error" :closable="false"/>
  <template #footer><div class="undo-actions"><el-button :disabled="busy" @click="emit('update:modelValue',false)">关闭</el-button><el-button v-if="!unknown" :disabled="busy||loading" @click="load">刷新核对</el-button><el-button type="danger" :loading="busy" :disabled="!canSubmit" @click="submit">{{ unknown ? '重试撤销' : undoAction }}</el-button></div></template>
 </el-dialog>
</template>
<style scoped>
.undo-source{font-weight:600;overflow-wrap:anywhere}.undo-note{color:var(--el-text-color-regular);font-size:13px;line-height:1.7}.el-form{margin-top:16px}.undo-actions{display:flex;justify-content:flex-end;gap:8px}.undo-actions .el-button+.el-button{margin-left:0}@media(max-width:767px){.undo-actions{flex-wrap:wrap}.undo-actions .el-button{min-height:44px;flex:1}}
</style>
<style>.intake-undo-dialog{max-width:calc(100vw - 24px)}</style>
