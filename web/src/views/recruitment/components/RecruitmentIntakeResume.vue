<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { recruitmentIntakesApi } from '@/api/recruitment-intakes.api';
import type { IntakeFile } from '@/types/recruitment-intake.types';

const props = defineProps<{ intakeId: string; files: IntakeFile[]; bodyText?: string; active: boolean }>();
const emit = defineEmits<{ select: [fileId: string] }>();
const selectedId = ref(''), url = ref(''), loading = ref(false), error = ref(''), downloading = ref(false);
const selected = computed(() => props.files.find(file => file.id === selectedId.value));
const kind = computed(() => selected.value?.mimeType === 'application/pdf' ? 'pdf'
  : ['image/png', 'image/jpeg'].includes(selected.value?.mimeType || '') ? 'image' : 'download');
let epoch = 0;
function release() { if (url.value) URL.revokeObjectURL(url.value); url.value = ''; }
watch([() => props.intakeId, () => props.files.map(file => file.id).join('|')], ([id], previous) => {
  if (id !== previous?.[0] || selectedId.value === 'body' && !props.bodyText || !props.files.some(file => file.id === selectedId.value) && selectedId.value !== 'body') {
    selectedId.value = props.files[0]?.id || 'body';
  }
}, { immediate: true });
async function load() {
  const token = ++epoch, file = selected.value; release(); error.value = ''; loading.value = false;
  if (!props.active || !file || kind.value === 'download') return;
  loading.value = true;
  try {
    const blob = await recruitmentIntakesApi.file(props.intakeId, file.id);
    if (token !== epoch || !props.active) return;
    if (!blob.size || blob.type && ![file.mimeType, 'application/octet-stream'].includes(blob.type)) throw new Error('Invalid preview material');
    url.value = URL.createObjectURL(new Blob([blob], { type: file.mimeType }));
  } catch { if (token === epoch) error.value = '简历预览未加载，请重试或下载查看。'; }
  finally { if (token === epoch) loading.value = false; }
}
watch([() => props.intakeId, selectedId, () => props.active], load, { immediate: true });
watch(selectedId, value => emit('select', value), { immediate: true });
async function download() {
  const file = selected.value, id = props.intakeId, token = epoch;
  if (!props.active || !file || downloading.value) return;
  downloading.value = true;
  try {
    const blob = await recruitmentIntakesApi.file(id, file.id);
    if (token !== epoch || !props.active) return;
    const objectUrl = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = objectUrl; link.download = file.fileName; link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  } catch { if (token === epoch) error.value = '附件暂不可下载，请重试。'; }
  finally { downloading.value = false; }
}
onBeforeUnmount(() => { ++epoch; release(); });
</script>

<template>
  <div class="intake-resume">
    <div v-if="files.length" class="resume-toolbar">
      <el-select v-model="selectedId" aria-label="预览附件" :fit-input-width="true">
        <el-option v-for="file in files" :key="file.id" :value="file.id" :label="file.fileName" />
        <el-option v-if="bodyText" value="body" label="邮件正文" />
      </el-select>
      <el-button v-if="selected" link type="primary" :loading="downloading" @click="download">下载</el-button>
    </div>
    <div v-if="error" role="alert" class="preview-error">{{ error }} <el-button v-if="kind !== 'download'" link type="primary" @click="load">重试预览</el-button></div>
    <div v-loading="loading" class="resume-surface" :aria-busy="loading">
      <iframe v-if="url && kind === 'pdf'" :src="url + '#toolbar=1&navpanes=0&view=FitH'" title="简历PDF预览" referrerpolicy="no-referrer" />
      <el-image v-else-if="url && kind === 'image'" :src="url" :alt="selected?.fileName" :preview-src-list="[url]" preview-teleported @error="error = '图片未能显示，请重试或下载查看。'" />
      <div v-else-if="selected && kind === 'download'" class="preview-empty"><strong>Word简历请下载查看</strong><el-button type="primary" plain :loading="downloading" @click="download">下载简历</el-button></div>
      <div v-else-if="selectedId === 'body' && bodyText" role="region" aria-label="邮件正文" class="resume-text">{{ bodyText }}</div>
      <div v-else-if="!loading && !error" class="preview-empty">暂无简历附件或正文，请补充简历。</div>
    </div>
  </div>
</template>

<style scoped>
.intake-resume { min-width: 0; }
.resume-toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
.resume-toolbar .el-select { flex: 1; min-width: 0; }
.resume-surface { height: clamp(260px, 50vh, 570px); overflow: auto; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; background: var(--el-fill-color-extra-light); }
.resume-surface iframe { width: 100%; height: 100%; border: 0; background: #fff; }
.resume-surface :deep(.el-image), .resume-surface :deep(.el-image__inner) { display: block; max-width: 100%; height: auto; margin: auto; background: #fff; cursor: zoom-in; }
.resume-text { padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 14px; line-height: 1.7; color: var(--el-text-color-primary); }
.preview-empty { min-height: 220px; display: flex; flex-direction: column; justify-content: center; align-items: center; gap: 16px; padding: 20px; text-align: center; color: var(--el-text-color-secondary); }
.preview-error { padding: 8px 0; color: var(--el-color-danger); font-size: 13px; }
@media (max-width: 768px) { .resume-surface { height: clamp(280px, 56vh, 600px); } }
</style>
