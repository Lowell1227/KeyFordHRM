<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue';
import { useAuthStore } from '@/stores/auth.store';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import type { RecruitmentMailReview } from '@/types/recruitment-intake.types';
import { intakeError } from '../intake-presentation';
import { formatInterviewTime } from '@/views/talent/interview-time';

const props=defineProps<{classification:'uncertain'|'other';refreshKey:number}>();
const emit=defineEmits<{close:[];openIntake:[id:string];busy:[value:boolean];changed:[]}>();
const auth=useAuthStore(),rows=ref<RecruitmentMailReview[]>([]),total=ref(0),page=ref(1),loading=ref(false),busy=ref(''),error=ref('');
let epoch=0;
async function load(){
  const token=++epoch,actor=auth.user?.id;loading.value=true;error.value='';
  try{const result=await recruitmentIntakesApi.mailReviews({page:page.value,pageSize:10,classification:props.classification});if(token===epoch&&actor===auth.user?.id){const lastPage=Math.max(1,Math.ceil(result.total/10));if(page.value>lastPage){page.value=lastPage;await load();return;}rows.value=result.items;total.value=result.total;}}
  catch(cause){if(token===epoch){rows.value=[];error.value=intakeError(cause);}}
  finally{if(token===epoch)loading.value=false;}
}
async function classify(row:RecruitmentMailReview,classification:'resume'|'other'){
  if(busy.value||loading.value)return;const token=epoch,actor=auth.user?.id,scope=props.classification;busy.value=row.id;emit('busy',true);error.value='';
  try{const result=await recruitmentIntakesApi.classifyMail(row.id,row.revision,classification);if(token!==epoch||actor!==auth.user?.id)return;emit('changed');await load();if(result.intakeId&&actor===auth.user?.id&&scope===props.classification)emit('openIntake',result.intakeId);}
  catch(cause){if(token===epoch)error.value=intakeError(cause);}
  finally{busy.value='';emit('busy',false);}
}
watch(()=>[props.classification,props.refreshKey,auth.user?.id],()=>{page.value=1;void load();},{immediate:true});
onBeforeUnmount(()=>{epoch++;});
</script>

<template>
  <section aria-label="邮件分类" class="mail-review-panel" v-loading="loading">
    <header><strong>{{ classification==='other'?'其他邮件':'待确认邮件' }}<span v-if="total"> · {{ total }}</span></strong><el-button link :disabled="!!busy" @click="emit('close')">收起</el-button></header>
    <p class="hint">{{ classification==='other'?'这里只保留邮件线索；发现简历可重新加入核对。':'先确认是否为简历，再填写人才资料。原邮件不会移动或标记已读。' }}</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-button v-if="error" link :disabled="!!busy" @click="load">刷新邮件分类</el-button>
    <div class="mail-review-rows">
      <el-empty v-if="!loading&&!rows.length&&!error" :description="classification==='other'?'暂无其他邮件':'没有待确认邮件'" :image-size="40" />
      <article v-for="row in rows" :key="row.id">
        <div class="mail-review-info"><strong>{{ row.subject||'无主题邮件' }}</strong><p>{{ row.mailboxName||'招聘邮箱' }} · {{ formatInterviewTime(row.receivedAt).slice(0,16) }}</p><p v-if="row.sender">{{ row.sender }}</p><p v-if="row.attachmentNames.length">附件：{{ row.attachmentNames.join('、') }}</p><p>{{ row.classificationReason }}</p></div>
        <div class="mail-review-actions"><el-button type="primary" :loading="busy===row.id" :disabled="!!busy" @click="classify(row,'resume')">作为简历</el-button><el-button v-if="classification!=='other'" :disabled="!!busy" @click="classify(row,'other')">忽略</el-button></div>
      </article>
    </div>
    <el-pagination v-if="total>10" small layout="prev, pager, next" :total="total" :page-size="10" v-model:current-page="page" :disabled="!!busy" @current-change="load" />
  </section>
</template>

<style scoped>
.mail-review-panel{border:1px solid var(--el-border-color-light);border-radius:6px;padding:12px;margin-bottom:12px;min-width:0}
header{display:flex;justify-content:space-between;align-items:center;gap:12px}.hint,p{color:var(--el-text-color-secondary);margin:4px 0;font-size:13px;line-height:1.5}
.mail-review-rows{max-height:40vh;overflow:auto}.mail-review-rows article{display:flex;gap:16px;align-items:center;justify-content:space-between;border-top:1px solid var(--el-border-color-lighter);padding:10px 0}.mail-review-info{min-width:0;overflow-wrap:anywhere}.mail-review-actions{display:flex;flex:none;gap:8px}.mail-review-actions :deep(.el-button+.el-button){margin-left:0}
@media(max-width:768px){.mail-review-rows article{align-items:flex-start;flex-direction:column;gap:8px}.mail-review-actions{align-self:flex-end}.mail-review-rows{max-height:48vh}}
</style>
