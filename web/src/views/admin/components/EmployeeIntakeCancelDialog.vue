<script setup lang="ts">
import { ref } from 'vue';

defineProps<{ busy: boolean }>();
const emit = defineEmits<{ close: []; submit: [reason: string] }>();
const options = ['候选人放弃', '未按期到岗', '录入有误', '其他'];
const category = ref('');
const description = ref('');
const error = ref('');

function submit() {
  const detail = description.value.trim();
  if (!category.value) {
    error.value = '请选择取消原因';
  } else if (category.value === '其他' && !detail) {
    error.value = '请填写具体原因';
  } else {
    error.value = '';
    emit('submit', category.value === '其他' ? `其他：${detail}` : category.value);
  }
}
</script>

<template>
  <el-dialog :model-value="true" title="取消本次入职" width="min(420px, 92vw)" append-to-body
    :show-close="!busy" :close-on-click-modal="false" :close-on-press-escape="!busy"
    @update:model-value="!$event && !busy && emit('close')">
    <el-form label-position="top" :disabled="busy" @submit.prevent="submit">
      <el-form-item label="取消原因" required :error="!category ? error : ''">
        <el-radio-group v-model="category" aria-label="取消原因" @change="error = ''">
          <el-radio v-for="option in options" :key="option" :value="option">{{ option }}</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item v-if="category === '其他'" label="具体原因" required :error="error">
        <el-input v-model="description" type="textarea" :rows="2" maxlength="497" @input="error = ''" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="busy" @click="emit('close')">返回</el-button>
      <el-button type="danger" :loading="busy" @click="submit">确认取消</el-button>
    </template>
  </el-dialog>
</template>
