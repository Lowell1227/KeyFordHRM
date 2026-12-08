<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import { talentPoolApi } from '@/api/talent-pool.api';
import { useAuthStore } from '@/stores/auth.store';
import type { IntakeMergeCheck,IntakeMergeRequest, RecruitmentIntake } from '@/types/recruitment-intake.types';
import { intakeCanMerge,intakeListName, intakeListTime } from '../intake-presentation';

const props=defineProps<{modelValue:boolean;rows:RecruitmentIntake[];enabled:boolean}>();
const emit=defineEmits<{'update:modelValue':[boolean];completed:[number];newTalent:[RecruitmentIntake[]];busy:[boolean]}>();
const auth=useAuthStore(), selectedRows=ref<RecruitmentIntake[]>([]),target=ref(''),confirmed=ref(false),busy=ref(false),unknown=ref(false),error=ref(''),searchError=ref(''),searching=ref(false);
const options=ref<Array<{id:string;name:string;phone?:string;reason?:string}>>([]),intent=ref<IntakeMergeRequest|null>(null);
const stale=ref(false);
const checking=ref(false),checkError=ref(''),sourceCheck=ref<IntakeMergeCheck|null>(null),targetCheck=ref<IntakeMergeCheck|null>(null),checkedTarget=ref('');let checkEpoch=0,requestedCheck='';
let epoch=0,searchEpoch=0;
const canCreate=computed(()=>props.enabled&&sourceCheck.value?.allowed===true&&!checking.value&&!checkError.value&&!busy.value&&!unknown.value&&!stale.value&&confirmed.value);
const canSubmit=computed(()=>props.enabled&&confirmed.value&&!!target.value&&!busy.value&&!stale.value&&!checking.value&&!checkError.value&&sourceCheck.value?.allowed===true&&targetCheck.value?.allowed===true&&checkedTarget.value===target.value);
const identityLabels=computed(()=>new Map((sourceCheck.value?.identities||[]).map(person=>[person.id,`${person.name||'姓名未核对'} · ${person.phoneMasked} · ${person.emailMasked}`])));
async function checkIdentity(){
  if(!props.modelValue||!props.enabled||unknown.value||!selectedRows.value.length)return;
  const references=selectedRows.value.map(row=>({id:row.id,expectedRevision:row.revision})),chosen=target.value,key=epoch+':'+JSON.stringify(references)+':'+chosen;
  if(checking.value&&requestedCheck===key)return;
  requestedCheck=key;const token=++checkEpoch,actor=auth.user?.id;checking.value=true;checkError.value='';sourceCheck.value=null;targetCheck.value=null;confirmed.value=false;
  try{const [source,selected]=await Promise.all([recruitmentIntakesApi.checkMerge({intakes:references}),chosen?recruitmentIntakesApi.checkMerge({intakes:references,existingCandidateId:chosen}):Promise.resolve(null)]);if(token!==checkEpoch||actor!==auth.user?.id||!props.enabled)return;const valid=(value:IntakeMergeCheck|null)=>!!value&&typeof value.allowed==='boolean'&&Array.isArray(value.issues)&&Array.isArray(value.identities);if(!valid(source)||chosen&&!valid(selected))throw new Error('Invalid identity response');sourceCheck.value=source;targetCheck.value=selected;checkedTarget.value=chosen;}
  catch(cause){if(token!==checkEpoch)return;const response=(cause as {response?:{status?:number;data?:{message?:string}}}).response;checkError.value=response?.data?.message||'身份核对未完成，请重试。';if(response?.status===409)stale.value=true;}
  finally{if(token===checkEpoch)checking.value=false;}
}
watch(target,()=>{void checkIdentity();});
async function refreshRows(){
  if(busy.value||unknown.value||!props.enabled)return;
  const token=epoch,actor=auth.user?.id;busy.value=true;emit('busy',true);
  try{
    const latest=await Promise.all(selectedRows.value.map(row=>recruitmentIntakesApi.detail(row.id)));
    if(token!==epoch||actor!==auth.user?.id)return;
    if(latest.some(row=>!intakeCanMerge(row)))throw new Error('部分投递已办结、删除、清理或正在解析，请关闭后重新选择待处理收件。');
    selectedRows.value=latest;stale.value=false;confirmed.value=false;intent.value=null;error.value='投递已刷新，请重新核实为同一人后合并。';await checkIdentity();
  }catch(cause){if(token===epoch)error.value=(cause as Error).message||'刷新未完成，请稍后重试。';}
  finally{if(token===epoch){busy.value=false;emit('busy',false);}}
}
async function search(keyword=''){
  const token=++searchEpoch,actor=auth.user?.id;searching.value=true;searchError.value='';
  try{
    const result=await talentPoolApi.list({keyword,page:1,pageSize:20});
    if(token!==searchEpoch||actor!==auth.user?.id||!props.enabled)return;
    const matches=selectedRows.value.flatMap(row=>row.candidateMatches||[]).map(row=>({...row,reason:row.reason==='phone'?'手机号匹配':'个人邮箱匹配'}));
    const current=options.value.filter(row=>row.id===target.value);
    options.value=[...current,...matches,...result.items].filter((row,index,all)=>all.findIndex(item=>item.id===row.id)===index);
  }catch{if(token===searchEpoch)searchError.value='人才搜索失败，请重试；已选人才保留。';}
  finally{if(token===searchEpoch)searching.value=false;}
}
watch(()=>props.modelValue,open=>{
  if(!open)return;
  if(unknown.value&&intent.value)return;
  epoch++;selectedRows.value=JSON.parse(JSON.stringify(props.rows));confirmed.value=false;error.value='';intent.value=null;stale.value=false;
  const matches=[...new Map(props.rows.flatMap(row=>row.candidateMatches||[]).map(row=>[row.id,row])).values()];
  target.value=matches.length===1?matches[0].id:'';options.value=matches.map(row=>({...row,reason:row.reason==='phone'?'手机号匹配':'个人邮箱匹配'}));
  void search();
  void checkIdentity();
});
watch([()=>auth.user?.id,()=>props.enabled],()=>{epoch++;searchEpoch++;checkEpoch++;checking.value=false;sourceCheck.value=null;targetCheck.value=null;busy.value=false;emit('busy',false);intent.value=null;unknown.value=false;target.value='';selectedRows.value=[];emit('update:modelValue',false);});
async function submit(){
  if(!canSubmit.value)return;
  const token=epoch,actor=auth.user?.id;busy.value=true;emit('busy',true);error.value='';
  intent.value??={requestId:crypto.randomUUID(),existingCandidateId:target.value,samePersonConfirmed:true,intakes:selectedRows.value.map(row=>({id:row.id,expectedRevision:row.revision}))};
  try{
    await recruitmentIntakesApi.merge(intent.value);
    if(token!==epoch||actor!==auth.user?.id||!props.enabled)return;
    unknown.value=false;intent.value=null;emit('completed',selectedRows.value.length);emit('update:modelValue',false);
  }catch(cause){
    if(token!==epoch||actor!==auth.user?.id)return;
    const response=(cause as {response?:{status?:number;data?:{message?:string|string[]}}}).response;
    unknown.value=!response?.status||response.status>=500;
    stale.value=response?.status===409;
    const message=response?.data?.message;
    error.value=unknown.value?'结果待核实，请重试合并核对结果；重复点击不会重复入库。':Array.isArray(message)?message.join('；'):message||'合并未完成，请重新核对所选收件和人才。';
    if(!unknown.value)intent.value=null;
  }finally{if(token===epoch){busy.value=false;emit('busy',false);}}
}
function createTalent(){
  if(!canCreate.value)return;
  emit('newTalent',selectedRows.value);emit('update:modelValue',false);
}
</script>

<template>
  <el-dialog :model-value="modelValue" title="合并入库" width="560px" class="intake-merge-dialog" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" @update:model-value="value=>!busy&&emit('update:modelValue',value)">
    <p class="merge-summary">将 {{ selectedRows.length }} 条投递归入同一人才，保留各次来源和简历。</p>
    <ul class="merge-receipts" aria-label="所选投递"><li v-for="row in selectedRows" :key="row.id"><strong>{{ intakeListName(row).text }}</strong><span>{{ row.positionName || '岗位待确认' }} · {{ intakeListTime(row).text }} · {{ row.mail?.mailboxName || '手工登记' }}</span><span v-if="identityLabels.has(row.id)">身份核对：{{ identityLabels.get(row.id) }}</span></li></ul>
    <el-alert v-if="checking" title="正在核对姓名及个人联系方式…" type="info" :closable="false"/>
    <el-alert v-else-if="checkError" :title="checkError" type="error" :closable="false"><el-button link @click="checkIdentity">重试核对</el-button></el-alert>
    <el-alert v-else-if="sourceCheck&&!sourceCheck.allowed" :title="sourceCheck.issues[0]||'身份尚未核实，暂不能合并。'" type="error" :closable="false"><p>请关闭后逐份核对，再重新选择。</p></el-alert>
    <el-alert v-else-if="targetCheck&&!targetCheck.allowed" :title="targetCheck.issues[0]||'所选人才身份尚未核实。'" type="error" :closable="false"/>
    <p v-else-if="sourceCheck?.allowed" class="merge-note">{{ target?'所选人才及投递身份核对通过。':'投递身份核对通过，请选择已有的人才或新建人才。' }}</p>
    <el-form label-position="top" :disabled="busy||unknown||!enabled">
      <el-form-item label="归入人才" required><el-select v-model="target" filterable remote :remote-method="search" :loading="searching" placeholder="搜索姓名、手机号，选择已有的人才" aria-label="归入人才" @visible-change="value=>value&&search()"><el-option v-for="option in options" :key="option.id" :value="option.id" :label="[option.name,option.phone?'尾号 '+option.phone.slice(-4):option.reason].filter(Boolean).join(' · ')"/></el-select><p v-if="searchError" class="merge-error" role="alert">{{ searchError }} <el-button link @click="search()">重试搜索</el-button></p></el-form-item>
      <el-checkbox v-model="confirmed" :disabled="checking||!sourceCheck?.allowed" aria-label="已核实为同一人">已核实为同一人</el-checkbox>
    </el-form>
    <p class="merge-note">原人才资料、跟进和应聘不变。不同简历保留在投递记录，相同内容不重复加入人才主附件。</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" class="merge-feedback"><el-button v-if="stale" link :disabled="busy" @click="refreshRows">刷新所选投递</el-button></el-alert>
    <template #footer><div class="merge-actions"><el-button :disabled="busy" @click="emit('update:modelValue',false)">关闭</el-button><el-button :disabled="!canCreate" @click="createTalent">新建人才</el-button><el-button type="primary" :loading="busy" :disabled="!canSubmit" @click="submit">{{ unknown?'重试合并':'合并入库' }}</el-button></div></template>
  </el-dialog>
</template>

<style scoped>
.merge-summary{margin:0 0 12px;line-height:1.6;color:var(--el-text-color-primary)}
.merge-receipts{list-style:none;margin:0 0 20px;padding:0;max-height:240px;overflow:auto;border-block:1px solid var(--el-border-color-lighter)}
.merge-receipts li{padding:10px 0;display:grid;gap:4px;overflow-wrap:anywhere}.merge-receipts li+li{border-top:1px solid var(--el-border-color-lighter)}
.merge-receipts span,.merge-note{font-size:13px;line-height:1.6;color:var(--el-text-color-regular)}
.el-select{width:100%}.merge-error{color:var(--el-color-danger);margin:8px 0 0}.merge-feedback{margin-top:12px}.merge-actions{display:flex;justify-content:flex-end;gap:8px}.merge-actions .el-button+.el-button{margin-left:0}
@media(max-width:767px){.merge-actions{flex-wrap:wrap}.merge-actions .el-button{min-height:44px;flex:1}.merge-receipts{max-height:30vh}}
</style>
<style>.intake-merge-dialog{max-width:calc(100vw - 24px)}</style>
