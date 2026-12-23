<script setup lang="ts">
import { computed } from 'vue';
import { useRouter } from 'vue-router';
import { ArrowLeft, Refresh } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth.store';
import { canReturnToMonthly, monthlyReturnTarget } from '@/router/payroll-return-context';
import type { PayrollSubject } from '@/types/payroll.types';
const props = defineProps<{ subjects: PayrollSubject[]; disabled?: boolean; hideMonth?: boolean; returnToCurrentCompany?: boolean }>();
const subject = defineModel<string>('subject', { required: true });
const month = defineModel<string>('month', { required: true });
const auth = useAuthStore(), router = useRouter();
const returnSession = computed(() => ({ userId: auth.user?.id ?? null, expiresAt: auth.expiresAt, access: auth.user?.payrollAccess }));
const returnTarget = computed(() => {
  const saved = monthlyReturnTarget(returnSession.value);
  if (saved) return saved;
  const period = /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(month.value) ? month.value : '';
  if (props.returnToCurrentCompany && period && props.subjects.some(item => item.id === subject.value)) {
    return { path: '/payroll/monthly', query: { subjectId: subject.value, month: period, stage: 'prepare' } };
  }
  return { path: '/payroll/monthly', query: { subjectIds: '', ...(period ? { month: period } : {}) } };
});
const canReturn = computed(() => canReturnToMonthly(returnSession.value));
defineEmits<{ refresh: [] }>();
</script>
<template>
  <div class="payroll-scope">
    <el-select v-model="subject" aria-label="发薪公司" placeholder="选择发薪公司" :disabled="disabled" class="subject-select">
      <el-option v-for="item in subjects" :key="item.id" :label="item.name" :value="item.id" />
    </el-select>
    <el-date-picker v-if="!hideMonth" v-model="month" type="month" value-format="YYYY-MM" format="YYYY年MM月" aria-label="工资归属月" :clearable="false" :disabled="disabled" />
    <el-tooltip content="刷新授权和数据"><el-button :icon="Refresh" aria-label="刷新" :disabled="disabled" @click="$emit('refresh')" /></el-tooltip>
    <slot />
    <el-button v-if="canReturn" :icon="ArrowLeft" :disabled="disabled" @click="router.push(returnTarget)">返回月度工资</el-button>
  </div>
</template>
<style scoped>
.payroll-scope { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; min-width: 0; }
.payroll-scope-panel { padding: 12px 16px; }
.payroll-scope-panel :deep(.el-button + .el-button) { margin-left: 0; }
.subject-select { width: 260px; max-width: 100%; }
.payroll-scope :deep(.el-date-editor) { width: 180px; max-width: 100%; }
@media(max-width:768px) { .subject-select { width: 100%; } }
</style>
