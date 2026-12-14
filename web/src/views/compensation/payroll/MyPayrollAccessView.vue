<script setup lang="ts">
import { computed } from 'vue';
import ChartCard from '@/components/common/ChartCard.vue';
import { routes } from '@/router/routes';
import { useAuthStore } from '@/stores/auth.store';
import { payrollGrantLabels } from '@/types/payroll-grants.types';
import type { PayrollSubject } from '@/types/payroll.types';

const auth = useAuthStore();
const entryPaths = ['/payroll/monthly', '/payroll/attendance', '/payroll/standards',
  '/payroll/deductions', '/payroll/parameter-reviews', '/payroll/approvals', '/payroll/results'];
const entries = routes.filter(route => entryPaths.includes(route.path) && route.meta?.payrollOnly && route.meta.navigation);
const subjects = computed(() => {
  const access = auth.user?.payrollAccess;
  return access?.enabled ? [...access.subjects].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) : [];
});
function availableEntries(subject: PayrollSubject) {
  return entries.filter(entry => entry.meta?.payrollCapabilities?.some(capability => subject.capabilities.includes(capability)));
}
</script>

<template>
  <section class="my-payroll" data-testid="my-payroll-access" aria-label="我的薪酬权限">
    <ChartCard :padded="false">
      <el-empty v-if="!subjects.length" description="当前没有有效的薪酬授权">
        <p>如需办理工资，请联系管理员核对发薪公司和办理权限。</p>
      </el-empty>
      <table v-else class="my-payroll-table" aria-label="本人发薪公司与操作权限">
        <thead><tr><th scope="col">发薪公司</th><th scope="col">我的权限与办理入口</th></tr></thead>
        <tbody>
          <tr v-for="subject in subjects" :key="subject.id" data-testid="my-payroll-subject">
            <th scope="row">{{ subject.name }}</th>
            <td>
              <ul class="my-payroll-capabilities">
                <li v-for="capability in subject.capabilities" :key="capability">
                  <el-tag effect="plain">{{ payrollGrantLabels[capability] || '权限待核对' }}</el-tag>
                </li>
              </ul>
              <ul v-if="availableEntries(subject).length" class="my-payroll-entries" aria-label="可办理入口">
                <li v-for="entry in availableEntries(subject)" :key="entry.path">
                  <router-link :to="{ path: entry.path, query: { subjectId: subject.id } }">{{ entry.meta?.navigation?.label }}</router-link>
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
.my-payroll-entries { display: flex; flex-wrap: wrap; gap: 2px 14px; margin: 8px 0 0; padding: 0; list-style: none; }
.my-payroll-entries a { display: inline-flex; align-items: center; min-height: 30px; color: var(--el-color-primary); }
@media (max-width: 768px) {
  .my-payroll-table th:first-child { width: 32%; }
  .my-payroll-table th, .my-payroll-table td { padding-inline: 12px; }
  .my-payroll-entries { gap: 0 10px; }
  .my-payroll-entries a { min-height: 44px; }
}
</style>
