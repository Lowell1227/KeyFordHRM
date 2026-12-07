<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import AppHeader from '@/components/layout/AppHeader.vue';
import AppSidebar from '@/components/layout/AppSidebar.vue';
import { isPerformanceWorkspacePath } from '@/router/performance-workspace';
import { useAuthStore } from '@/stores/auth.store';

const route = useRoute();
const auth = useAuthStore();
const isPerformanceWorkspace = computed(() => isPerformanceWorkspacePath(route.path));
</script>

<template>
  <el-container class="app-shell">
    <AppSidebar />
    <el-container class="app-content">
      <AppHeader />
      <div v-if="auth.user?.loginMode === 'test'" class="test-session-banner" role="status" data-testid="test-session-banner">
        测试登录 · 当前使用同一系统的数据，操作会保存。不能设置本人密码、修改人员身份权限或管理员工账号。
      </div>
      <el-main class="app-main" :class="{ 'app-main--workspace': isPerformanceWorkspace }">
        <slot />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
/* 固定视口三段式：壳层锁死一屏高、自身不滚动，
   头部固定，侧边栏与内容区各自独立滚动。 */
.app-shell {
  height: 100vh;
  flex-direction: row;
  overflow: hidden;
  background: var(--app-bg);
}

.app-content {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.app-main {
  background: var(--app-bg);
  padding: 16px 18px 18px;
  overflow: auto;
  -webkit-overflow-scrolling: touch;
  overscroll-behavior: contain;
}

.test-session-banner {
  flex-shrink: 0;
  padding: 8px 18px;
  color: var(--el-color-warning-dark-2);
  background: var(--el-color-warning-light-9);
  border-bottom: 1px solid var(--el-color-warning-light-5);
  font-size: 13px;
  line-height: 1.6;
}

.app-main--workspace {
  padding: 0;
  overflow: hidden;
}

@media (max-width: 1180px) {
  .app-main {
    padding: 14px;
  }
}

@media (max-width: 768px) {
  .app-shell {
    flex-direction: column;
    height: 100dvh;
    min-height: 100dvh;
    overflow: hidden;
  }

  .app-content {
    min-height: 0;
    overflow: hidden;
  }

  .app-main {
    flex: 1;
    min-height: 0;
    padding: 10px;
    overflow: auto;
  }


  .app-main--workspace {
    padding: 0;
    overflow: hidden;
  }
}
</style>
