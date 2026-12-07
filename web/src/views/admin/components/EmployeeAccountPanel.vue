<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth.store';
import { usersApi } from '@/api/users.api';
import type { EmployeeAccountAccess } from '@/types/api.types';
import { formatDateTime } from '@/utils/date';
import { accountAccessLabels as stateLabels } from '@/utils/account-access';

const props = defineProps<{ userId: string; userName: string }>();
const emit = defineEmits<{ changed: []; busy: [value: boolean] }>();
const auth = useAuthStore();
const canManage = computed(() => auth.user?.loginMode === 'formal' && auth.user.canManageEmployeeAccounts === true);
const account = ref<EmployeeAccountAccess | null>(null);
const loading = ref(false), saving = ref(false), error = ref('');
const action = ref<'enabled' | 'paused' | 'reset' | null>(null);
const reason = ref(''), reasonError = ref('');
const bindingLabels = { unbound: '未关联', enabled: '已关联·启用', disabled: '已关联·停用' };
const actionLabels: Record<string, string> = {
  initialize_employee_account_delivery: '调整初始开通范围',
  enable_employee_account: '开通正式登录', pause_employee_account: '暂停正式登录', require_employee_password_reset: '要求本人重新设密',
  enable: '开通正式登录', enabled: '开通正式登录', pause: '暂停正式登录', paused: '暂停正式登录',
  password_reset: '重置本人密码', reset_password: '重置本人密码', password_set: '本人设置密码', password_change: '本人修改密码',
};
let requestId = 0;

function errorMessage(cause: unknown): string {
  const message = (cause as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(message) ? message.join('；') : message || '账号信息未更新，请重试。';
}

async function load() {
  const request = ++requestId;
  account.value = null;
  error.value = '';
  if (!canManage.value || !props.userId) return;
  loading.value = true;
  try {
    const result = await usersApi.getAccountAccess(props.userId);
    if (request === requestId) account.value = result;
  } catch (cause) { if (request === requestId) error.value = errorMessage(cause); }
  finally { if (request === requestId) loading.value = false; }
}

function beginAction(next: 'enabled' | 'paused' | 'reset') {
  action.value = next;
  reason.value = reasonError.value = error.value = '';
}

async function confirmAction() {
  if (!canManage.value || !account.value || !action.value || loading.value || saving.value) return;
  reasonError.value = action.value !== 'enabled' && !reason.value.trim() ? action.value === 'reset' ? '请填写重置原因' : '请填写暂停原因' : '';
  if (reasonError.value) return;
  saving.value = true; error.value = '';
  emit('busy', true);
  const userId = props.userId;
  try {
    const body = { version: account.value.version, reason: reason.value.trim() };
    if (action.value === 'reset') await usersApi.resetAccountPassword(userId, body);
    else await usersApi.updateAccountAccess(userId, { ...body, state: action.value });
    if (props.userId !== userId) return;
    action.value = null; reason.value = '';
    emit('changed');
    await load();
    ElMessage.success('账号设置已更新');
  } catch (cause) { if (props.userId === userId) error.value = errorMessage(cause); }
  finally { saving.value = false; emit('busy', false); }
}

watch(() => props.userId, () => { action.value = null; reason.value = ''; void load(); }, { immediate: true });
</script>

<template>
  <section class="employee-account-panel" aria-label="员工账号管理" v-loading="loading">
    <h3>员工账号</h3>
    <p v-if="!canManage" class="account-hint">当前登录无员工账号管理权限。测试登录不能办理账号开通、暂停或重置。</p>
    <template v-else>
      <el-alert v-if="error" :title="error" type="error" :closable="false" class="account-error">
        <el-button link :disabled="saving" @click="load">刷新账号信息</el-button>
      </el-alert>
      <dl v-if="account" class="account-facts">
        <div><dt>正式登录</dt><dd>{{ account.state ? stateLabels[account.state] : '待核定' }}</dd></div>
        <div><dt>本人密码</dt><dd>{{ account.personalPasswordConfigured ? '已设置' : '未设置' }}</dd></div>
        <div><dt>钉钉关联</dt><dd>{{ bindingLabels[account.bindingState] }}</dd></div>
        <div><dt>最近登录</dt><dd>{{ account.lastLoginAt ? formatDateTime(account.lastLoginAt) : '暂无记录' }}</dd></div>
      </dl>
      <template v-if="account">
        <p class="account-hint">开通后使用本人钉钉或本人密码正式登录。暂停会保留本人密码、业务数据和权限，恢复开通后可继续使用。</p>
        <div v-if="!action" class="account-actions">
          <el-button v-if="account.state !== 'enabled'" type="primary" :disabled="saving" @click="beginAction('enabled')">{{ account.state === 'paused' ? '恢复正式登录' : '开通正式登录' }}</el-button>
          <el-button v-else :disabled="saving" @click="beginAction('paused')">暂停正式登录</el-button>
          <el-button v-if="account.state === 'enabled' && account.personalPasswordConfigured" :disabled="saving" @click="beginAction('reset')">重置本人密码</el-button>
        </div>
        <el-form v-else class="account-confirm" label-position="top" @submit.prevent="confirmAction">
          <p v-if="action === 'reset'">将清除 {{ userName }} 的本人密码并撤销现有登录。正式账号不会获得通用密码；需由员工本人重新钉钉验证后设密。</p>
          <p v-else-if="action === 'paused'">暂停 {{ userName }} 的正式登录并撤销现有登录，之后可使用测试登录。本人密码、业务数据和权限均保留。</p>
          <p v-else>为 {{ userName }} {{ account.state === 'paused' ? '恢复' : '开通' }}正式登录，并撤销原有登录。员工可使用本人钉钉{{ account.personalPasswordConfigured ? '或原本人密码' : '，验证后设置本人密码' }}。</p>
          <el-form-item :label="action === 'reset' ? '重置原因（必填）' : action === 'paused' ? '暂停原因（必填）' : '操作原因（选填）'" :error="reasonError">
            <el-input v-model="reason" type="textarea" :rows="2" :maxlength="500" :disabled="saving" />
          </el-form-item>
          <div class="account-actions">
            <el-button :disabled="saving" @click="action = null">取消操作</el-button>
            <el-button type="primary" native-type="submit" :loading="saving">{{ action === 'reset' ? '清除本人密码' : action === 'paused' ? '暂停正式登录' : account.state === 'paused' ? '恢复正式登录' : '开通正式登录' }}</el-button>
          </div>
        </el-form>
        <h4>操作记录</h4>
        <el-table :data="account.events" size="small" max-height="260" empty-text="暂无账号操作记录">
          <el-table-column label="时间" min-width="150"><template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template></el-table-column>
          <el-table-column prop="operatorName" label="操作人" min-width="90" />
          <el-table-column label="操作" min-width="130"><template #default="{ row }">{{ actionLabels[row.action] ?? '账号设置变更' }}</template></el-table-column>
          <el-table-column label="状态变化" min-width="150"><template #default="{ row }">{{ row.fromState ? stateLabels[row.fromState as keyof typeof stateLabels] : '未设置' }} → {{ row.toState ? stateLabels[row.toState as keyof typeof stateLabels] : '未设置' }}</template></el-table-column>
          <el-table-column prop="reason" label="原因" min-width="140" show-overflow-tooltip />
        </el-table>
      </template>
    </template>
  </section>
</template>

<style scoped>
.employee-account-panel { margin-top: 20px; }
h3 { margin: 0 0 14px; font-size: 15px; }
h4 { margin: 22px 0 10px; font-size: 14px; }
.account-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0; }
.account-facts div { display: flex; flex-wrap: wrap; gap: 8px; }
.account-facts dt, .account-hint { color: var(--el-text-color-secondary); }
.account-facts dd { margin: 0; overflow-wrap: anywhere; }
.account-hint, .account-confirm p { font-size: 13px; line-height: 1.7; }
.account-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.account-actions .el-button { margin-left: 0; }
.account-error { margin-bottom: 12px; }
.account-confirm { background: var(--el-fill-color-light); padding: 12px; margin-top: 14px; }
@media (max-width: 480px) { .account-facts { grid-template-columns: 1fr; } }
</style>
