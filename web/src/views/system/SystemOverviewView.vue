<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { Refresh } from '@element-plus/icons-vue';
import { cyclesApi } from '@/api/cycles.api';
import ConfigurationStatusPanel from './ConfigurationStatusPanel.vue';

const productVersion = '0.9.3';

type NotificationStatus = 'loading' | 'enabled' | 'disabled' | 'unavailable' | 'error';
const notificationStatus = ref<NotificationStatus>('loading');
const notificationRuntime = computed(() => ({
  loading: { label: '读取中', note: '正在读取钉钉工作通知状态。' },
  enabled: { label: '已启用', note: '系统报告平台与业务开关已开启，不代表已实际发送；具体发送按各业务通知策略执行。' },
  disabled: { label: '业务开关已关闭', note: '系统报告平台配置可用，业务开关关闭，暂不外发钉钉工作通知。' },
  unavailable: { label: '平台不可用或未启用', note: '平台可用性取决于部署开关及凭据，当前不能外发钉钉工作通知。' },
  error: { label: '读取失败', note: '暂时无法确认运行状态，请重新读取。' },
}[notificationStatus.value]));
let notificationGeneration = 0;
let disposed = false;

async function loadNotificationSettings() {
  if (disposed) return;
  const generation = ++notificationGeneration;
  notificationStatus.value = 'loading';
  try {
    const settings = await cyclesApi.getDingtalkNotificationSettings();
    if (disposed || generation !== notificationGeneration) return;
    if (typeof settings?.available !== 'boolean'
      || typeof settings?.enabled !== 'boolean'
      || typeof settings?.effectiveEnabled !== 'boolean'
      || settings.effectiveEnabled !== (settings.available && settings.enabled)) {
      throw new Error('Invalid notification settings');
    }
    notificationStatus.value = !settings.available ? 'unavailable'
      : settings.effectiveEnabled ? 'enabled' : 'disabled';
  } catch {
    if (!disposed && generation === notificationGeneration) notificationStatus.value = 'error';
  }
}

onMounted(loadNotificationSettings);
onBeforeUnmount(() => {
  disposed = true;
  notificationGeneration++;
});
</script>

<template>
  <main class="system-overview" data-testid="system-overview">
    <div class="overview-meta">版本 {{ productVersion }}</div>
    <ConfigurationStatusPanel />
    <section class="notification-runtime" aria-label="钉钉工作通知业务开关">
      <h2>钉钉工作通知</h2>
      <span class="runtime-label">业务外发</span>
      <span
        class="status-tag"
        :class="`status-tag--${notificationStatus}`"
        role="status"
        aria-live="polite"
        :aria-busy="notificationStatus === 'loading'"
        data-testid="dingtalk-notification-runtime"
      >{{ notificationRuntime.label }}</span>
      <button
        type="button"
        class="retry-button"
        aria-label="重新读取钉钉通知状态"
        title="重新读取钉钉通知状态"
        :disabled="notificationStatus === 'loading'"
        @click="loadNotificationSettings"
      ><Refresh aria-hidden="true" /></button>
      <p class="runtime-note">{{ notificationRuntime.note }}</p>
    </section>
  </main>
</template>

<style scoped>
.system-overview { min-width: 0; padding: 24px; box-sizing: border-box; color: var(--el-text-color-primary); }
.overview-meta { margin-bottom: 12px; text-align: right; font-size: 12px; color: var(--el-text-color-regular); }
.notification-runtime { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-top: 8px; padding-top: 16px; border-top: 1px solid var(--el-border-color-light); }
h2 { margin: 0; font-size: 14px; }
.runtime-label, .runtime-note { color: var(--el-text-color-regular); font-size: 13px; }
.runtime-note { flex-basis: 100%; margin: 0; line-height: 1.6; overflow-wrap: anywhere; }
.status-tag { padding: 2px 6px; font-size: 12px; border-radius: 4px; background: var(--el-fill-color-light); color: var(--el-text-color-regular); }
.status-tag--enabled { color: var(--el-color-success-dark-2); background: var(--el-color-success-light-9); }
.status-tag--error, .status-tag--unavailable { color: var(--el-color-warning-dark-2); background: var(--el-color-warning-light-9); }
.retry-button { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 7px; border: 1px solid var(--el-border-color); border-radius: 4px; background: var(--el-bg-color); color: var(--el-text-color-regular); cursor: pointer; }
.retry-button svg { width: 16px; height: 16px; }
.retry-button:hover:not(:disabled), .retry-button:focus-visible { color: var(--el-color-primary); border-color: var(--el-color-primary); }
.retry-button:disabled { cursor: wait; opacity: .5; }
@media (max-width: 768px) {
  .system-overview { padding: 16px; }
  .retry-button { width: 40px; height: 40px; }
}
</style>
