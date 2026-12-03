<script setup lang="ts">
import {onBeforeUnmount,ref,watch} from 'vue';
import {useAuthStore} from '@/stores/auth.store';
import {recruitmentIntakesApi} from '@/api/recruitment-intakes.api';
import {intakeError} from '../intake-presentation';
const props=defineProps<{intakeId:string;revision:number;disabled:boolean}>(),emit=defineEmits<{extract:[partId:string]}>(),auth=useAuthStore();
const opened=ref(false),loading=ref(false),error=ref(''),items=ref<Array<{id:string;fileName:string;mimeType:string}>>([]);let epoch=0;
async function toggle(){if(props.disabled||loading.value)return;if(opened.value){opened.value=false;return;}opened.value=true;loading.value=true;error.value='';items.value=[];const token=++epoch,id=props.intakeId,revision=props.revision,actor=auth.user?.id;
 try{const result=await recruitmentIntakesApi.mailAttachments(id);if(token!==epoch||id!==props.intakeId||actor!==auth.user?.id)return;if(result.revision!==revision)throw Error('stale');items.value=result.items;}
 catch(cause){if(token===epoch)error.value=(cause as Error)?.message==='stale'?'收件已更新，请刷新记录后重试。':intakeError(cause);}
 finally{if(token===epoch)loading.value=false;}
}
watch(()=>[props.intakeId,props.revision,auth.user?.id],()=>{epoch++;opened.value=false;loading.value=false;error.value='';items.value=[];});onBeforeUnmount(()=>{epoch++;});
</script>
<template>
 <el-button :disabled="disabled" :loading="loading" @click="toggle">提取附件</el-button>
 <section v-if="opened" role="region" aria-label="原邮件附件" class="original-attachments">
  <p>选择原邮件中的一份附件提取，单份上限20MB；也可直接上传附件。</p>
  <el-alert v-if="error" :title="error" type="warning" :closable="false"/>
  <p v-if="!loading&&!error&&!items.length">原邮件没有可提取的PDF、Word或图片附件，请从本机上传。</p>
  <div v-for="part in items" :key="part.id"><span :title="part.fileName">{{ part.fileName }}</span><el-button link type="primary" :disabled="disabled||loading||!!error" :aria-label="'提取 '+part.fileName" @click="emit('extract',part.id)">提取</el-button></div>
 </section>
</template>
<style scoped>.original-attachments{flex-basis:100%;min-width:0;border:1px solid var(--el-border-color-light);border-radius:6px;padding:10px 12px;font-size:13px}.original-attachments p{margin:0 0 8px;color:var(--el-text-color-secondary);line-height:1.6}.original-attachments>div{display:flex;justify-content:space-between;gap:12px;align-items:center;padding:6px 0}.original-attachments span{min-width:0;overflow-wrap:anywhere}</style>
