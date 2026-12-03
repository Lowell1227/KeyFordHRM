<script setup lang="ts">
import type { User } from '@/types/api.types';
import DirectReportsPopover from './DirectReportsPopover.vue';

defineProps<{
  user: User;
  permissionLabel: string;
  dingtalkLabel: string;
  canEdit: boolean;
  canReset?: boolean;
}>();
const emit = defineEmits<{ settings: []; password: [] }>();
</script>

<template>
  <el-popover trigger="click" placement="bottom-end" :width="280" :popper-style="{ maxWidth: 'calc(100vw - 24px)' }">
    <template #reference><el-button link type="primary" :aria-label="`${user.name}的更多操作`">更多</el-button></template>
    <section class="personnel-more" :aria-label="`${user.name}的账号与关系`">
      <strong>{{ user.name }} · 账号与关系</strong>
      <dl>
        <div><dt>系统权限</dt><dd>{{ permissionLabel }}<span v-if="user.canViewAll"> · 全量只读</span></dd></div>
        <div><dt>钉钉登录</dt><dd>{{ dingtalkLabel }}</dd></div>
        <div><dt>直属下属</dt><dd><DirectReportsPopover :user-id="user.id" :user-name="user.name" :count="user.directReportCount" /></dd></div>
      </dl>
      <div v-if="canEdit || canReset" class="personnel-more__commands">
        <el-button v-if="canEdit" link type="primary" @click="emit('settings')">人员设置</el-button>
        <el-button v-if="canReset" link type="primary" @click="emit('password')">重置密码</el-button>
      </div>
    </section>
  </el-popover>
</template>

<style scoped>
.personnel-more { overflow-wrap: anywhere; }
.personnel-more dl { margin: 12px 0 0; }
.personnel-more dl > div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 8px; padding: 5px 0; }
.personnel-more dt { color: var(--el-text-color-secondary); }
.personnel-more dd { margin: 0; }
.personnel-more__commands { display: flex; flex-wrap: wrap; gap: 8px; border-top: 1px solid var(--el-border-color-lighter); margin-top: 10px; padding-top: 10px; }
</style>
