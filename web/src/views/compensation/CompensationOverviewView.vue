<script setup lang="ts">
import { computed } from 'vue';
import ConfigurationLink from '@/components/common/ConfigurationLink.vue';
import { useAuthStore } from '@/stores/auth.store';

const auth = useAuthStore();
const payrollEnabled = computed(() => auth.user?.payrollAccess?.enabled === true);
</script>

<template>
  <main class="overview-page" data-testid="compensation-overview">
    <header class="overview-hero">
      <div>
        <p class="eyebrow">当前账号的薪酬权限</p>
        <p class="hero-copy">
          系统管理员可查看启用设置。薪酬业务按发薪公司和办理职责授权，对应菜单在授权后显示。
        </p>
      </div>
      <el-tag :type="payrollEnabled ? 'success' : 'info'">{{ payrollEnabled ? '薪酬模块已启用' : '薪酬模块未启用' }}</el-tag>
      <ConfigurationLink setting="payroll-access" label="查看启用与授权" />
    </header>

    <section class="boundary-card boundary-card--notice">
      <h2>薪酬办理入口</h2>
      <ul>
        <li>薪酬经办、复核和审批人员进入「薪酬」下各自授权的菜单。</li>
        <li>员工通过「工作台 → 我的工资条」查看本人的已发布工资条。</li>
      </ul>
    </section>
  </main>
</template>

<style scoped>
.overview-page {
  min-height: 100%;
  padding: 28px;
  box-sizing: border-box;
  color: #202b4d;
}

.overview-hero,
.boundary-card {
  border: 1px solid #e4e9f2;
  border-radius: 12px;
  background: #fff;
}

.overview-hero {
  padding: 28px 30px;
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 24px;
  box-shadow: 0 6px 22px rgb(42 61 105 / 6%);
}

.eyebrow {
  margin: 0 0 8px;
  color: #6c7a9c;
  font-size: 13px;
}

h2,
p {
  margin-top: 0;
}

h2 {
  margin-bottom: 12px;
  font-size: 17px;
}

.hero-copy,
.boundary-card li {
  color: #5f6984;
  font-size: 14px;
  line-height: 1.8;
}

.hero-copy {
  max-width: 720px;
  margin-bottom: 0;
}

.boundary-card {
  padding: 22px 24px;
}

.boundary-card--notice {
  margin-top: 18px;
  border-color: #d9e5ff;
  background: #f6f9ff;
}

ul {
  margin: 0;
  padding-left: 20px;
}

li + li {
  margin-top: 8px;
}

@media (max-width: 768px) {
  .overview-page {
    padding: 16px;
  }

  .overview-hero {
    padding: 22px 20px;
  }

}
</style>
