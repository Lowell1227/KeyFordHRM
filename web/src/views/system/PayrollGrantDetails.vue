<script setup lang="ts">
import type { PayrollGrantRow } from '@/types/payroll-grants.types';

defineProps<{
  rows: PayrollGrantRow[];
  busy: boolean;
  loading: boolean;
  currentUserId?: string;
  blockReason: (row: PayrollGrantRow) => string;
  capabilityText: (capabilities: string[]) => string;
  formatTime: (value: string) => string;
}>();

defineEmits<{
  history: [row: PayrollGrantRow];
  edit: [row: PayrollGrantRow];
  revoke: [row: PayrollGrantRow];
}>();
</script>

<template>
  <ul class="grant-detail-list" data-testid="payroll-grant-details" aria-label="人员授权详情">
    <li v-for="row in rows" :key="row.id" class="grant-detail-row">
      <div>
        <strong>{{ row.user.name }}</strong>
        <span class="grant-detail-meta">{{ row.user.employeeNo || '工号待维护' }}</span>
      </div>
      <div>
        {{ capabilityText(row.capabilities) }}
        <p v-if="blockReason(row)" class="grant-detail-unavailable">{{ blockReason(row) }}</p>
      </div>
      <div class="grant-detail-state">
        <el-tag :type="row.revokedAt ? 'info' : 'success'" size="small">{{ row.revokedAt ? '已撤销' : '有效' }}</el-tag>
        <span class="grant-detail-meta">{{ formatTime(row.updatedAt) }}</span>
      </div>
      <div class="grant-detail-actions">
        <el-button link type="primary" :disabled="busy" @click="$emit('history', row)">记录</el-button>
        <el-button
          v-if="row.userId !== currentUserId" link type="primary" :disabled="busy || loading || !!blockReason(row)"
          @click="$emit('edit', row)"
        >{{ row.revokedAt ? '重新授权' : '调整' }}</el-button>
        <el-button v-if="!row.revokedAt" link type="danger" :disabled="busy" @click="$emit('revoke', row)">撤销</el-button>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.grant-detail-list { margin: 0; padding: 0; list-style: none; }
.grant-detail-row {
  display: grid;
  grid-template-columns: minmax(88px, 1fr) minmax(120px, 2fr) minmax(88px, 1fr) auto;
  gap: 12px;
  align-items: start;
  padding: 10px 12px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  overflow-wrap: anywhere;
}
.grant-detail-row:last-child { border-bottom: 0; }
.grant-detail-meta { display: block; margin-top: 3px; color: var(--el-text-color-secondary); font-size: 12px; }
.grant-detail-unavailable { margin: 4px 0 0; color: var(--el-color-warning-dark-2); font-size: 12px; }
.grant-detail-actions { display: flex; flex-wrap: wrap; gap: 6px 12px; }
.grant-detail-actions :deep(.el-button + .el-button) { margin-left: 0; }
@media (max-width: 768px) {
  .grant-detail-row { grid-template-columns: minmax(0, 1fr); gap: 4px; padding-inline: 0; }
  .grant-detail-state { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .grant-detail-actions :deep(.el-button) { min-height: 44px; }
}
</style>
