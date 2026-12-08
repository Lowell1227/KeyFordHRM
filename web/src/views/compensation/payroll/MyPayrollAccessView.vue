<script setup lang="ts">
import { computed } from 'vue';
import ChartCard from '@/components/common/ChartCard.vue';
import { useAuthStore } from '@/stores/auth.store';
import { payrollGrantLabels } from '@/types/payroll-grants.types';

const auth = useAuthStore();
const subjects = computed(() => {
  const access = auth.user?.payrollAccess;
  return access?.enabled ? [...access.subjects].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) : [];
});
</script>

<template>
  <section class="my-payroll" data-testid="my-payroll-access" aria-label="我的薪酬权限">
    <ChartCard :padded="false">
      <el-empty v-if="!subjects.length" description="当前没有有效的薪酬授权" />
      <table v-else class="my-payroll-table" aria-label="本人发薪公司与操作权限">
        <thead><tr><th scope="col">发薪公司</th><th scope="col">我的权限</th></tr></thead>
        <tbody>
          <tr v-for="subject in subjects" :key="subject.id" data-testid="my-payroll-subject">
            <th scope="row">{{ subject.name }}</th>
            <td>
              <ul class="my-payroll-capabilities">
                <li v-for="capability in subject.capabilities" :key="capability">
                  <el-tag effect="plain">{{ payrollGrantLabels[capability] || '权限待核对' }}</el-tag>
                </li>
              </ul>
            </td>
          </tr>
        </tbody>
      </table>
    </ChartCard>
  </section>
</template>

<style scoped>
.my-payroll { min-width: 0; }
.my-payroll-table { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 14px; }
.my-payroll-table th, .my-payroll-table td { padding: 12px 16px; text-align: left; overflow-wrap: anywhere; }
.my-payroll-table thead th { background: var(--el-fill-color-light); color: var(--el-text-color-regular); }
.my-payroll-table th:first-child { width: 32%; }
.my-payroll-table tbody tr:not(:last-child) { border-bottom: 1px solid var(--el-border-color-lighter); }
.my-payroll-capabilities { display: flex; flex-wrap: wrap; gap: 6px; padding: 0; margin: 0; list-style: none; }
.my-payroll-capabilities :deep(.el-tag) { color: var(--el-text-color-primary); }
@media (max-width: 768px) {
  .my-payroll-table th:first-child { width: 40%; }
  .my-payroll-table th, .my-payroll-table td { padding-inline: 12px; }
}
</style>
