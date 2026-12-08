<script setup lang="ts">
import {computed} from 'vue';
import {ElMessageBox} from 'element-plus';
import type {RecruitmentIntake} from '@/types/recruitment-intake.types';
import {TALENT_SOURCE_CHANNELS,TALENT_SOURCE_LABELS} from '@/types/talent.types';
import {useIntakeFilingCheck,filingIdentity} from '../useIntakeFilingCheck';
import {intakeListName,intakeListTime,intakeHasMaterial} from '../intake-presentation';
import RecruitmentIntakeResume from './RecruitmentIntakeResume.vue';
import IntakeMailAttachments from './IntakeMailAttachments.vue';
const props=defineProps<{modelValue:boolean;rows:RecruitmentIntake[];enabled:boolean}>();
const emit=defineEmits<{'update:modelValue':[boolean];completed:[number];busy:[boolean];inspect:[string]}>();
const flow=useIntakeFilingCheck(props,{busy:value=>emit('busy',value),completed:count=>{emit('completed',count);emit('update:modelValue',false);}});
const {rows,check,loading,busy,error,result,blocked,needsRefresh,unknown,active,activeIndex,view,preview,selectedFileId,newPerson,progress,fields,fieldErrors,identityStale,dirty,creationReady,wantsNew,primaryLabel}=flow;
const target=computed(()=>check.value?.matches.find(row=>row.id===check.value?.matchedCandidateId));
const title=computed(()=>view.value==='identity'?'核对身份':view.value==='material'?'补充简历':'入库检查');
const retryCheck=computed(()=>!!error.value&&!check.value&&!needsRefresh.value&&!unknown.value&&!blocked.value);
const primaryDisabled=computed(()=>!props.enabled||blocked.value||busy.value||loading.value||identityStale.value||(!check.value&&!needsRefresh.value&&!unknown.value&&!retryCheck.value));
function primaryAction(){if(retryCheck.value){void flow.refresh();return;}const id=view.value==='summary'?check.value?.uneditableSourceIds?.[0]:null;if(id){emit('update:modelValue',false);emit('inspect',id);}else void flow.primaryAction();}
async function close(done?:()=>void){
 if(busy.value)return;
 if(dirty.value){try{await ElMessageBox.confirm('填写尚未保存，关闭后将放弃这些内容。','尚未保存',{confirmButtonText:'放弃填写',cancelButtonText:'继续填写',type:'warning',closeOnClickModal:false});}catch{return;}}
 emit('update:modelValue',false);done?.();
}
function alternative(action:string){if(busy.value||unknown.value||dirty.value||blocked.value||needsRefresh.value)return;if(action==='identify')void flow.identify(true);else if(action==='material')view.value='material';else flow.editIdentity();}

function upload(event:Event){const input=event.target as HTMLInputElement,file=input.files?.[0];if(file)void flow.upload(file);input.value='';}
</script>
<template>
 <el-dialog :model-value="modelValue" :title="title" width="600px" class="intake-filing-dialog" :close-on-click-modal="false" :close-on-press-escape="!busy" :show-close="!busy" :before-close="close">
  <p v-if="loading&&!busy" role="status" class="filing-note">正在检索人才库并检查身份…</p>
  <p v-if="progress" role="status" class="filing-progress">{{ progress }}</p>
  <template v-if="active">
   <div class="filing-person"><div><strong>{{ check?.identities.find(row=>row.id===active?.id)?.name||'待核对简历' }}</strong><p>{{ active.positionName||'岗位待确认' }} · {{ rows.length }} 条投递</p></div><el-button v-if="intakeHasMaterial(active)" link type="primary" :disabled="busy||unknown" @click="preview=!preview">{{ preview?'收起简历':'查看简历' }}</el-button></div>
   <template v-if="view==='summary'&&check">
    <p class="filing-result" :class="{'is-warning':['review','conflict'].includes(check.kind)}" role="status">{{ newPerson?'已核实为其他人，准备新建人才':check.message }}</p>
    <div v-if="target" class="filing-match"><div><strong>人才库 · {{ target.name }}</strong><el-tag size="small" effect="plain">已有人才</el-tag></div><p>手机号 {{ target.phoneMasked }}<template v-if="target.reason==='email'"> · 个人邮箱 {{ target.emailMasked }}</template></p><p>匹配依据：姓名、{{ target.reason==='phone'?'手机号':'个人邮箱' }}一致</p></div>
    <template v-if="wantsNew"><div class="filing-match"><p>姓名 {{ filingIdentity(rows[0]).name||'待补全' }}</p><p>手机号 {{ check.identities[0]?.phoneMasked||'待补全' }}</p><p>来源 {{ TALENT_SOURCE_LABELS[rows[0].sourceChannel as keyof typeof TALENT_SOURCE_LABELS]||'待核实' }}</p></div><p v-if="!creationReady" class="filing-note">请先补齐手机号和本次投递的实际来源，再新建人才。</p></template>
    <template v-if="check.kind==='review'&&!newPerson"><ul class="filing-candidates" aria-label="相关疑似人才"><li v-for="match in check.matches" :key="match.id"><strong>{{ match.name }}</strong><span>{{ match.phoneMasked }}<template v-if="match.reason==='email'"> · {{ match.emailMasked }}</template></span><small>{{ match.reason==='name'?'仅姓名相似，尚未确认身份':match.compatible?'联系方式匹配，仍需排除其他同人档案':'联系方式有命中，但身份存在差异' }}</small></li></ul><el-button v-if="check.canCreate&&!check.limited" link :disabled="busy||unknown" @click="newPerson=true">已核实不是以上人才，另建人才</el-button></template>
    <p v-if="check.kind==='existing'" class="filing-note">保留本次投递及简历，追加到该档案；原人才资料保持不变。</p>
    <p v-if="wantsNew&&creationReady" class="filing-note">以本页核对的身份信息建档；原简历及完整识别结果保留，其他资料可在人才详情完善。</p>
    <p v-if="check.kind==='unidentified'" class="filing-note">识别或补全当前简历后，本页自动重新检查。</p>
   </template>
   <template v-if="view!=='summary'">
    <el-select v-if="rows.length>1" :model-value="activeIndex" aria-label="核对哪份投递" :disabled="busy||unknown||dirty" @change="value=>flow.selectRow(Number(value))"><el-option v-for="(row,index) in rows" :key="row.id" :value="index" :label="'第 '+(index+1)+' 份 · '+intakeListTime(row).text"/></el-select>
    <el-form v-if="view==='identity'" label-position="top" :disabled="busy||unknown||blocked">
     <div class="filing-fields"><el-form-item label="姓名" :error="fieldErrors.name"><el-input v-model="fields.name" maxlength="50" aria-label="核对姓名"/></el-form-item><el-form-item label="手机号" :error="fieldErrors.phone"><el-input v-model="fields.phone" maxlength="20" aria-label="核对手机号"/></el-form-item></div>
     <el-form-item label="个人邮箱" :error="fieldErrors.email"><el-input v-model="fields.email" maxlength="100" aria-label="核对个人邮箱"/></el-form-item>
     <el-form-item label="本次投递的实际来源" :error="fieldErrors.sourceChannel"><el-select v-model="fields.sourceChannel" clearable placeholder="核实后选择实际来源" aria-label="核对来源"><el-option v-for="source in TALENT_SOURCE_CHANNELS" :key="source" :label="TALENT_SOURCE_LABELS[source]" :value="source"/></el-select></el-form-item>
    </el-form>
    <el-alert v-if="identityStale" title="投递已更新，填写已保留；请核对原简历及最新记录后再保存。" type="warning" :closable="false"><p>最新姓名：{{ filingIdentity(active).name||'未填写' }}；手机号：{{ check?.identities.find(row=>row.id===active?.id)?.phoneMasked||'待核对' }}</p><el-button link @click="flow.acceptLatestVersion">已核对，保留填写</el-button></el-alert>
    <div v-if="view==='material'" class="filing-material"><label class="filing-upload"><span>上传简历（单份不超过20MB）</span><input type="file" accept=".pdf,.doc,.docx,.png,.jpg,.jpeg" :disabled="busy||unknown||blocked||needsRefresh||dirty" aria-label="补充简历文件" @change="upload"></label><IntakeMailAttachments v-if="active.transport==='email'" :intake-id="active.id" :revision="active.revision" :disabled="busy||unknown||blocked||needsRefresh||dirty" @extract="flow.extract"/></div>
    <div class="filing-subactions"><el-dropdown trigger="click" @command="alternative"><el-button link :disabled="busy||unknown||dirty||blocked||needsRefresh">其他方式</el-button><template #dropdown><el-dropdown-menu><el-dropdown-item v-if="view==='identity'&&intakeHasMaterial(active)" command="identify">{{ active.parseStatus==='succeeded'?'重新识别简历':'识别简历' }}</el-dropdown-item><el-dropdown-item v-if="view==='identity'" command="material">补充简历</el-dropdown-item><el-dropdown-item v-if="view==='material'" command="identity">手工填写</el-dropdown-item></el-dropdown-menu></template></el-dropdown></div>
   </template>
   <el-collapse v-if="view==='summary'" class="filing-receipts"><el-collapse-item :title="'本次投递 '+rows.length+' 条'" name="receipts"><ul><li v-for="(row,index) in rows" :key="row.id"><div><strong>{{ intakeListName(row).text }}</strong><p>{{ intakeListTime(row).text }} · {{ row.mail?.mailboxName||'手工登记' }}</p></div><el-button link type="primary" :disabled="busy||unknown" @click="flow.selectRow(index);flow.editIdentity()">核对这份</el-button></li></ul></el-collapse-item></el-collapse>
   <div v-if="preview" class="filing-preview"><RecruitmentIntakeResume :intake-id="active.id" :files="active.files" :body-text="active.mail?.bodyText" :active="preview" @select="selectedFileId=$event"/></div>
  </template>
  <el-alert v-if="result" :title="result" type="success" :closable="false"/>
  <el-alert v-if="error" :title="error" type="error" :closable="false" class="filing-error"/>
  <template #footer><div class="filing-footer"><el-button v-if="view!=='summary'" link :disabled="busy||unknown||dirty" @click="view='summary'">返回</el-button><el-button type="primary" :loading="busy" :disabled="primaryDisabled" @click="primaryAction">{{ retryCheck?'重试检查':view==='summary'&&check?.uneditableSourceIds?.length?'查看关联记录':primaryLabel }}</el-button></div></template>
 </el-dialog>
</template>
<style scoped>
.filing-person{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:18px;overflow-wrap:anywhere}.filing-person strong{font-size:18px}.filing-person p,.filing-note,.filing-match p,.filing-receipts p{margin:5px 0;color:var(--el-text-color-regular);font-size:13px;line-height:1.7}.filing-result{font-weight:600;color:var(--el-color-primary);margin:0 0 16px}.filing-result.is-warning{color:var(--el-color-warning-dark-2)}.filing-match{border:1px solid var(--el-border-color-light);padding:12px 16px;border-radius:6px;margin-bottom:14px}.filing-match>div{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.filing-candidates{list-style:none;padding:0;border:1px solid var(--el-border-color-light);border-radius:6px;margin:0 0 12px}.filing-candidates li{display:grid;grid-template-columns:1fr auto;gap:4px 12px;padding:10px 14px;overflow-wrap:anywhere}.filing-candidates li+li{border-top:1px solid var(--el-border-color-lighter)}.filing-candidates span,.filing-candidates small{font-size:13px;color:var(--el-text-color-regular)}.filing-candidates small{grid-column:1/-1}.filing-fields{display:grid;grid-template-columns:1fr 1fr;gap:16px}.el-select{width:100%}.el-form{margin-top:16px}.filing-subactions,.filing-material{display:flex;gap:12px;flex-wrap:wrap;align-items:center}.filing-upload{display:grid;gap:6px;color:var(--el-text-color-regular);font-size:13px}.filing-upload input{max-width:100%}.filing-preview{margin-top:16px;min-width:0}.filing-progress{color:var(--el-color-primary);margin:0 0 16px}.filing-receipts{margin-top:16px}.filing-receipts ul{list-style:none;margin:0;padding:0}.filing-receipts li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;overflow-wrap:anywhere}.filing-footer{display:flex;justify-content:flex-end;align-items:center;gap:10px}.filing-footer .el-button+.el-button{margin-left:0}.filing-error{margin-top:12px}@media(max-width:767px){.filing-fields{grid-template-columns:1fr;gap:0}.filing-footer>.el-button{min-height:44px}.filing-footer{flex-wrap:wrap}.filing-person strong{font-size:18px}.filing-candidates li{grid-template-columns:1fr}.filing-receipts li{align-items:flex-start}}
</style>
<style>.intake-filing-dialog{max-width:calc(100vw - 24px);max-height:90dvh;display:flex;flex-direction:column;margin-top:5dvh}.intake-filing-dialog>.el-dialog__body{overflow:auto;min-height:0}.intake-filing-dialog>.el-dialog__footer{flex-shrink:0}</style>
