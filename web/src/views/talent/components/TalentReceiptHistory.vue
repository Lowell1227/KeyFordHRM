<script setup lang="ts">
import { ref,watch } from 'vue';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import type { RecruitmentIntake } from '@/types/recruitment-intake.types';
import { TALENT_SOURCE_LABELS } from '@/types/talent.types';
import { intakeListTime,intakeListState } from '@/views/recruitment/intake-presentation';
const props=defineProps<{candidateId:string;enabled:boolean}>();
const expanded=ref(false),rows=ref<RecruitmentIntake[]>([]),total=ref(0),page=ref(1),loading=ref(false),error=ref('');let epoch=0;
async function load(){
  const id=props.candidateId,token=++epoch;if(!expanded.value||!props.enabled)return;
  loading.value=true;error.value='';rows.value=[];
  try{const result=await recruitmentIntakesApi.list({candidateId:id,page:page.value,pageSize:5});if(token===epoch&&props.enabled&&id===props.candidateId){rows.value=result.items;total.value=result.total;}}
  catch{if(token===epoch)error.value='投递记录读取失败，请重试。';}finally{if(token===epoch)loading.value=false;}
}
watch([()=>props.candidateId,()=>props.enabled],()=>{epoch++;expanded.value=false;rows.value=[];total.value=0;page.value=1;error.value='';loading.value=false;});
watch(expanded,value=>{if(value)void load();});
</script>
<template>
  <el-collapse v-if="enabled" class="talent-receipt-history" @change="value=>expanded=Array.isArray(value)&&value.includes('receipts')"><el-collapse-item title="投递记录" name="receipts"><section aria-label="人才投递记录" v-loading="loading">
    <p class="receipt-note">每次投递分别保留，归入同一人才；不同岗位的应聘独立办理。</p>
    <el-alert v-if="error" :title="error" type="error" :closable="false"><el-button link @click="load">重试</el-button></el-alert>
    <p v-else-if="!loading&&!rows.length">暂无投递记录。</p>
    <ol v-else class="receipt-list"><li v-for="row in rows" :key="row.id"><div class="receipt-heading"><strong>{{ intakeListTime(row).text }}</strong><el-tag :type="intakeListState(row).type" effect="plain">{{ intakeListState(row).label }}</el-tag></div><p>{{ row.positionName || '未指定岗位' }} · {{ TALENT_SOURCE_LABELS[row.sourceChannel as keyof typeof TALENT_SOURCE_LABELS] || '渠道待核实' }} · {{ row.mail?.mailboxName || (row.transport==='email'?'邮件':'手工登记') }}</p><p v-if="row.mail?.subject" class="receipt-subject">{{ row.mail.subject }}</p><div class="receipt-links"><router-link :aria-label="row.files.length?'查看投递与简历（'+row.files.length+'份）':'查看投递记录'" :to="{path:'/recruitment/intakes',query:{intakeId:row.id}}">查看投递<span v-if="row.files.length">与简历（{{ row.files.length }}份）</span></router-link><span v-if="row.deletedAt">收件已删除，人才投递记录保留</span></div></li></ol>
    <el-pagination v-if="total>5" v-model:current-page="page" :page-size="5" :total="total" layout="prev, pager, next" small @current-change="load"/>
  </section></el-collapse-item></el-collapse>
</template>
<style scoped>
.talent-receipt-history{margin-top:20px}.receipt-note,.receipt-subject,.receipt-links span{font-size:13px;color:var(--el-text-color-regular);line-height:1.6}.receipt-list{list-style:none;padding:0;margin:8px 0}.receipt-list li{padding:12px 0;overflow-wrap:anywhere}.receipt-list li+li{border-top:1px solid var(--el-border-color-lighter)}.receipt-heading{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.receipt-list p{margin:6px 0;line-height:1.6}.receipt-links{display:flex;gap:10px;flex-wrap:wrap}.receipt-links a{color:var(--el-color-primary);text-underline-offset:3px}@media(max-width:767px){.receipt-links a{display:inline-flex;min-height:44px;align-items:center}}
</style>
