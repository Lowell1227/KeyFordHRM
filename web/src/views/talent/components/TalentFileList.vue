<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { talentPoolApi } from '@/api/talent-pool.api';
import { RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS, uploadApi } from '@/api/upload.api';
import type { TalentResumeFile } from '@/types/talent.types';
import { isImageFile } from '@/utils/image-compress';
import { useRecruitmentLeaveGuard } from '../useRecruitmentLeaveGuard';
import {
  TALENT_MAX_FILES,
  formatTalentFileSize,
  talentFileUploadError,
  uploadAndBindTalentFile,
  type TalentFileUploadState,
} from './talent-file-upload';

/**
 * 候选人简历文件列表（需求 §5.2/§5.3）。
 * 上传走受控通道：先 POST /storage/upload?purpose=talent-resume，再绑定到候选人；
 * 下载/预览走 /storage/download（后端校验人才库权限），前端不持有对象存储裸链。
 */

const props = withDefaults(defineProps<{
  candidateId: string;
  files: TalentResumeFile[];
  editable?: boolean;
  active?: boolean;
}>(), {
  editable: false,
  active: true,
});

const emit = defineEmits<{
  changed: [];
}>();
useRecruitmentLeaveGuard({ dirty: () => pending.value.length > 0, busy: () => uploading.value || Boolean(removing.value), discard: discardPending });
defineExpose({ previewFirst: () => props.files[0] ? preview(props.files[0]) : Promise.resolve(),
  focusFiles: () => listElement.value?.scrollIntoView({ block: 'center', behavior: 'smooth' }) });

const uploading = ref(false);
const removing = ref('');
const uploadError = ref('');
const pending = shallowRef<Array<{ file: File; state: TalentFileUploadState }>>([]);
const currentFileName = ref('');
const progress = ref<number | null>(null);
let uploadSession = 0;
const listElement = ref<HTMLElement>();
const previewUrl = ref('');
const previewVisible = ref(false);
const previewFile = shallowRef<TalentResumeFile | null>(null);
const previewBlob = shallowRef<Blob | null>(null);
const reading = ref(false);
const readMode = ref<'preview' | 'download'>('preview');
const readFile = shallowRef<TalentResumeFile | null>(null);
const readProgress = ref<number | null>(null);
const readError = ref('');
let readEpoch = 0;
let readController: AbortController | undefined;

function isImageRecord(file: TalentResumeFile): boolean {
  return file.mimeType.startsWith('image/');
}

function discardPending() {
  pending.value = [];
  uploadError.value = '';
}
watch(() => props.candidateId, () => {
  ++uploadSession;
  uploading.value = false;
  discardPending();
});
watch([() => props.candidateId, () => props.active], () => {
  cancelRead();
  previewVisible.value = false;
  releasePreview();
}, { flush: 'sync' });
watch(previewVisible, visible => {
  if (!visible) {
    if (readMode.value === 'preview') cancelRead();
    releasePreview();
  }
}, { flush: 'sync' });
onBeforeUnmount(() => { ++uploadSession; cancelRead(); releasePreview(); });

async function handleFiles(fileList: FileList | null) {
  if (uploading.value || reading.value || removing.value || !props.editable || pending.value.length) return;
  const picked = fileList ? Array.from(fileList) : [];
  if (!picked.length) return;
  const room = TALENT_MAX_FILES - props.files.length;
  if (room <= 0 || picked.length > room) {
    ElMessage.warning(`每个候选人最多 ${TALENT_MAX_FILES} 个简历文件，当前已有 ${props.files.length} 个`);
    return;
  }
  pending.value = picked.map(file => ({ file, state: {} }));
  await uploadPending();
}

async function uploadPending() {
  if (uploading.value || reading.value || removing.value || !props.editable || !pending.value.length) return;
  const session = ++uploadSession, candidateId = props.candidateId;
  const isCurrent = () => session === uploadSession && candidateId === props.candidateId && props.editable;
  uploading.value = true;
  uploadError.value = '';
  try {
    for (const item of pending.value) {
      if (!isCurrent()) return;
      currentFileName.value = item.file.name;
      progress.value = item.state.uploaded ? 100 : null;
      const bound = await uploadAndBindTalentFile(candidateId, item.file, item.state, isCurrent, percent => { progress.value = percent; });
      if (!isCurrent()) return;
      pending.value = pending.value.filter(entry => entry !== item);
      if (!bound) uploadError.value = '有文件格式或大小不符合要求，请重新选择。';
    }
  } catch (error) {
    if (isCurrent()) uploadError.value = talentFileUploadError(error);
  } finally {
    if (session === uploadSession) {
      uploading.value = false;
      currentFileName.value = '';
      progress.value = null;
      emit('changed');
    }
  }
}

function onPick(event: Event) {
  const input = event.target as HTMLInputElement;
  void handleFiles(input.files);
  input.value = '';
}

async function removeFile(file: TalentResumeFile) {
  if (!props.editable || uploading.value || reading.value || removing.value) return;
  uploadError.value = '';
  removing.value = file.id;
  try {
    try {
      await ElMessageBox.confirm(`移除「${file.fileName}」？`, '移除简历文件', {
        confirmButtonText: '移除', cancelButtonText: '取消', type: 'warning',
      });
    } catch { return; }
    await talentPoolApi.unbindFile(props.candidateId, file.id);
    ElMessage.success('已移除'); emit('changed');
  } catch { uploadError.value = '简历移除失败，请重试。'; }
  finally { removing.value = ''; }
}

function downloadUrl(file: TalentResumeFile): string {
  return `/storage/download?key=${encodeURIComponent(file.objectKey)}`;
}

function isPreviewable(file: TalentResumeFile): boolean {
  return file.mimeType === 'application/pdf' || isImageRecord(file);
}

function releasePreview() {
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  previewUrl.value = '';
  previewBlob.value = null;
  previewFile.value = null;
}

function cancelRead() {
  ++readEpoch;
  readController?.abort();
  readController = undefined;
  reading.value = false;
  readProgress.value = null;
  readError.value = '';
}

async function preview(file: TalentResumeFile) {
  if (!props.active || reading.value || uploading.value || removing.value) return;
  if (!isPreviewable(file)) return download(file);
  releasePreview();
  previewFile.value = file;
  previewVisible.value = true;
  await loadAttachment(file, 'preview');
}

async function download(file: TalentResumeFile) {
  if (!props.active || reading.value || uploading.value || removing.value) return;
  if (previewFile.value?.id === file.id && previewBlob.value) {
    saveDownload(previewBlob.value, file.fileName);
    return;
  }
  await loadAttachment(file, 'download');
}

function saveDownload(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function loadAttachment(file: TalentResumeFile, mode: 'preview' | 'download') {
  if (!props.active || reading.value || uploading.value || removing.value) return;
  const token = ++readEpoch;
  const controller = new AbortController();
  readController = controller;
  readFile.value = file;
  readMode.value = mode;
  reading.value = true;
  readError.value = '';
  readProgress.value = null;
  try {
    const blob = await uploadApi.download(downloadUrl(file), RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS, {
      signal: controller.signal,
      onDownloadProgress: event => {
        if (token === readEpoch && file.fileSize > 0) {
          readProgress.value = Math.min(100, Math.floor(event.loaded / file.fileSize * 100));
        }
      },
    });
    if (token !== readEpoch || !props.active) return;
    if (!blob.size || (file.fileSize > 0 && blob.size !== file.fileSize)) {
      readError.value = '附件读取不完整，请重试。';
      return;
    }
    if (blob.type && ![file.mimeType, 'application/octet-stream'].includes(blob.type)) {
      readError.value = '附件返回的格式异常，请重试。';
      return;
    }
    const material = new Blob([blob], { type: file.mimeType });
    if (mode === 'preview') {
      previewBlob.value = material;
      previewUrl.value = URL.createObjectURL(material);
    } else saveDownload(material, file.fileName);
  } catch {
    if (token === readEpoch) readError.value = '附件读取失败，请检查网络后重试。';
  } finally {
    if (token === readEpoch) {
      reading.value = false;
      readController = undefined;
    }
  }
}
</script>

<template>
  <div ref="listElement" class="talent-file-list">
    <el-alert v-if="uploadError" :title="uploadError" type="error" :closable="false" />
    <div v-if="uploading" class="talent-file-list__transfer" role="status">
      <span>正在上传 {{ currentFileName }}<template v-if="progress === 100">，等待服务器接收并保存，大附件可能需要数分钟</template></span>
      <el-progress v-if="progress !== null && progress < 100" :percentage="progress" />
    </div>
    <div v-else-if="pending.length && editable" class="talent-file-list__transfer">
      <span v-for="item in pending" :key="item.file.name + item.file.size">{{ item.file.name }}</span>
      <div><el-button size="small" type="primary" :disabled="reading" @click="uploadPending">重试上传</el-button>
        <el-button size="small" @click="discardPending">取消待传</el-button></div>
    </div>
    <div v-if="readMode === 'download' && reading" class="talent-file-list__transfer" role="status">
      <span>正在读取附件 {{ readFile?.fileName }}，较大文件可能需要几分钟</span>
      <el-progress v-if="readProgress !== null" :percentage="readProgress" />
      <div><el-button size="small" @click="cancelRead">取消读取</el-button></div>
    </div>
    <div v-else-if="readMode === 'download' && readError" class="talent-file-list__transfer" role="alert">
      <span>{{ readError }}</span>
      <div><el-button size="small" type="primary" @click="readFile && download(readFile)">重试下载</el-button></div>
    </div>
    <div v-for="file in files" :key="file.id" class="talent-file-list__item">
      <el-icon class="talent-file-list__icon" :class="{ 'is-image': isImageRecord(file) }">
        <component :is="isImageRecord(file) ? 'Picture' : 'Document'" />
      </el-icon>
      <div class="talent-file-list__meta">
        <span class="talent-file-list__name" :title="file.fileName">{{ file.fileName }}</span>
        <span class="talent-file-list__size">{{ formatTalentFileSize(file.fileSize) }}</span>
      </div>
      <div class="talent-file-list__actions">
        <el-button v-if="isPreviewable(file)" link type="primary" :disabled="reading || uploading || Boolean(removing)" @click="preview(file)">预览</el-button>
        <el-button link type="primary" :disabled="reading || uploading || Boolean(removing)" @click="download(file)">下载</el-button>
        <el-button v-if="editable" link type="danger" :disabled="reading || uploading || Boolean(removing)" @click="removeFile(file)">移除</el-button>
      </div>
    </div>
    <p v-if="!files.length" class="talent-file-list__empty">暂无简历文件</p>
    <div v-if="editable" class="talent-file-list__upload">
      <input id="talent-file-input" type="file" class="talent-file-list__input" multiple :disabled="uploading || reading || pending.length > 0"
        accept=".pdf,.doc,.docx,image/*" @change="onPick" />
      <input id="talent-camera-input" type="file" class="talent-file-list__input" accept="image/*" capture="environment" :disabled="uploading || reading || pending.length > 0"
        @change="onPick" />
      <label for="talent-file-input" class="el-button el-button--default talent-file-list__pick" :class="{ 'is-disabled': uploading || reading || pending.length }" :aria-disabled="uploading || reading || pending.length > 0">
        <el-icon><Plus /></el-icon><span>添加文件</span>
      </label>
      <label for="talent-camera-input" class="el-button el-button--primary talent-file-list__pick is-camera"
        :class="{ 'is-disabled': uploading || reading || pending.length }" :aria-disabled="uploading || reading || pending.length > 0">
        <el-icon><Camera /></el-icon><span>拍照上传</span>
      </label>
      <span class="talent-file-list__hint">简历或作品集，支持 PDF/DOC/DOCX/JPG/PNG，单个 ≤20MB，最多 {{ TALENT_MAX_FILES }} 个；照片自动压缩后上传</span>
    </div>
    <el-dialog v-model="previewVisible" :title="previewFile?.fileName || '附件预览'" append-to-body width="min(92vw, 1050px)" class="talent-file-preview-dialog">
      <div v-if="reading" class="talent-file-list__transfer" role="status">
        <span>正在读取附件，较大文件可能需要几分钟</span>
        <el-progress v-if="readProgress !== null" :percentage="readProgress" />
      </div>
      <div v-else-if="readError" class="talent-file-list__transfer" role="alert">
        <span>{{ readError }}</span>
        <div><el-button type="primary" size="small" @click="previewFile && loadAttachment(previewFile, 'preview')">重试预览</el-button></div>
      </div>
      <iframe v-else-if="previewUrl && previewFile?.mimeType === 'application/pdf'" :src="previewUrl + '#toolbar=1&navpanes=0&view=FitH'" class="talent-file-list__preview-pdf" title="作品集PDF预览" />
      <img v-else-if="previewUrl" :src="previewUrl" class="talent-file-list__preview-image" :alt="previewFile?.fileName" />
      <template #footer>
        <el-button v-if="previewBlob && previewFile" type="primary" @click="download(previewFile)">下载附件</el-button>
        <el-button @click="previewVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.talent-file-list {
  display: grid;
  gap: 8px;
}
.talent-file-list__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 6px;
}
.talent-file-list__icon {
  flex: 0 0 auto;
  font-size: 20px;
  color: var(--el-color-primary);
}
.talent-file-list__icon.is-image { color: var(--el-color-success); }
.talent-file-list__meta {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.talent-file-list__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
}
.talent-file-list__size {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.talent-file-list__actions {
  flex: 0 0 auto;
}
.talent-file-list__upload {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.talent-file-list__transfer {
  display: grid;
  gap: 8px;
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 13px;
}
.talent-file-list__input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  overflow: hidden;
}
.talent-file-list__pick {
  cursor: pointer;
  margin-left: 0;
}
.talent-file-list__pick.is-disabled {
  opacity: 0.6;
  pointer-events: none;
}
.talent-file-list__hint {
  flex-basis: 100%;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.talent-file-list__preview-image {
  max-width: 100%;
  display: block;
  margin: 0 auto;
}
.talent-file-list__preview-pdf {
  width: 100%;
  height: clamp(280px, 64vh, 760px);
  border: 0;
  display: block;
}
</style>
