<script setup lang="ts">
import {computed} from 'vue';
import {Loading} from '@element-plus/icons-vue';
import type {MailboxReadProgress} from '@/types/recruitment-intake.types';
import {formatInterviewTime} from '@/views/talent/interview-time';
const props=defineProps<{name:string;reading:boolean;progress:MailboxReadProgress|null;lastSyncedAt:string|null}>();
const emit=defineEmits<{read:[];refresh:[]}>();
const title=computed(()=>props.reading ? props.progress?.phase==='importing'?'正在处理邮件':'正在读取邮件'
  : props.progress?.status==='completed'?'本批读取完成':props.progress?.status==='partial'?'本批部分失败':props.progress?.status==='interrupted'?'上次读取已中断':props.progress?.status==='failed'?'读取未完成':props.lastSyncedAt?'已有读取记录':'尚未读取');
const retry=computed(()=>!!props.progress&&['partial','failed','interrupted'].includes(props.progress.status));
</script>

<template>
  <section class="mailbox-progress" aria-label="邮箱读取进度" :aria-busy="reading">
    <header><div><strong>{{ name }}</strong><span class="status"><el-icon v-if="reading" class="is-loading"><Loading /></el-icon>{{ title }}</span><span v-if="progress?.total!==null&&progress?.total!==undefined" class="muted">已处理 {{ progress.processed }} / {{ progress.total }} 封</span></div><div class="actions"><el-button v-if="!reading&&(retry||progress?.hasMore)" size="small" type="primary" plain @click="emit('read')">{{ retry?'重试读取':'继续读取' }}</el-button><el-button link @click="emit('refresh')">刷新状态</el-button></div></header>
    <div v-if="progress" class="counts" aria-live="polite"><span>新增简历 {{ progress.synced }} 份</span><span>待确认 {{ progress.pendingConfirmation }} 封</span><span>其他邮件 {{ progress.ignored }} 封</span><span>跳过重复 {{ progress.skipped }} 项</span><span :class="{failed:progress.failed>0}">失败 {{ progress.failed }} 项</span></div>
    <p v-if="reading&&!progress?.total" class="muted">本批最多读取10封，正在等待邮箱返回结果。</p>
    <p v-else-if="retry" class="muted">已导入资料会保留；重试时自动跳过已有记录。</p>
    <p v-else-if="progress?.hasMore" class="muted">还有后续邮件，可继续读取。</p>
    <p class="muted">{{ lastSyncedAt?'上次成功读取：'+formatInterviewTime(lastSyncedAt).slice(0,16)+'（北京时间）':'尚无成功读取记录' }}</p>
  </section>
</template>

<style scoped>
.mailbox-progress{padding:10px 12px;margin-bottom:10px;border:1px solid var(--el-border-color-light);border-radius:6px;font-size:13px}
header,header>div,.status,.counts,.actions{display:flex;align-items:center;gap:10px;flex-wrap:wrap}header{justify-content:space-between}.status{gap:4px}.counts{margin-top:8px;gap:8px 18px}.muted{color:var(--el-text-color-secondary);font-size:12px}p{margin:6px 0 0}.failed{color:var(--el-color-danger)}
@media(max-width:768px){header{align-items:flex-start}.actions{margin-left:auto}}
</style>
