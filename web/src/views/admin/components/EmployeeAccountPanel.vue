<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import { useAuthStore } from '@/stores/auth.store';
import { usersApi } from '@/api/users.api';
import type { EmployeeAccountAccess, EmployeeDingtalkBindingPreview } from '@/types/api.types';
import { formatDateTime } from '@/utils/date';
import { accountAccessLabels as stateLabels } from '@/utils/account-access';

const props = defineProps<{ userId: string; userName: string }>();
const emit = defineEmits<{ changed: []; busy: [value: boolean]; dirty: [value: boolean] }>();
const auth = useAuthStore();
const canManage = computed(() => auth.user?.loginMode === 'formal' && auth.user.canManageEmployeeAccounts === true);
const account = ref<EmployeeAccountAccess | null>(null);
const loading = ref(false), saving = ref(false), error = ref('');
const action = ref<'enabled' | 'paused' | 'reset' | null>(null);
const reason = ref(''), reasonError = ref('');
const bindingOpen = ref(false), bindingMobile = ref(''), bindingReason = ref(''), bindingConfirmed = ref(false);
const bindingFinding = ref(false), bindingError = ref(''), bindingMobileError = ref(''), bindingReasonError = ref(''), bindingConfirmedError = ref('');
const bindingCandidate = ref<EmployeeDingtalkBindingPreview | null>(null);
const bindingNeedsRefresh = ref(false), bindingExpired = ref(false);
const bindingDifference = computed(() => bindingCandidate.value && (!bindingCandidate.value.nameMatches || bindingCandidate.value.phoneComparison !== 'matched'));
const bindingReady = computed(() => account.value?.bindingState === 'enabled');
const bindingLabels = { unbound: '未关联', enabled: '已关联·启用', disabled: '已关联·停用' };
const actionLabels: Record<string, string> = {
  initialize_employee_account_delivery: '调整初始开通范围',
  bind_and_enable_employee_account: '关联钉钉并开通',
  enable_employee_account: '开通正式登录', pause_employee_account: '暂停正式登录', require_employee_password_reset: '要求本人重新设密',
  enable: '开通正式登录', enabled: '开通正式登录', pause: '暂停正式登录', paused: '暂停正式登录',
  password_reset: '重置本人密码', reset_password: '重置本人密码', password_set: '本人设置密码', password_change: '本人修改密码',
};
let requestId = 0;
let bindingRequestId = 0;
let disposed = false;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;

function context() { return { userId: props.userId, actorId: auth.user?.id, token: auth.token }; }
function isCurrent(value: ReturnType<typeof context>) {
  return !disposed && canManage.value && props.userId === value.userId && auth.user?.id === value.actorId && auth.token === value.token;
}

function clearCandidate() {
  ++bindingRequestId;
  clearTimeout(expiryTimer);
  bindingCandidate.value = null; bindingConfirmed.value = false; bindingExpired.value = false;
  bindingConfirmedError.value = bindingReasonError.value = '';
}

function resetBinding() {
  clearCandidate(); bindingOpen.value = false;
  bindingMobile.value = bindingReason.value = bindingError.value = bindingMobileError.value = '';
  bindingNeedsRefresh.value = false;
}

function cancelBinding() {
  if (saving.value || bindingFinding.value) return;
  resetBinding();
}

function beginBinding() {
  if (!canManage.value || !account.value || bindingReady.value || saving.value || loading.value) return;
  action.value = null; bindingOpen.value = true;
  bindingError.value = error.value = '';
}

async function findBinding() {
  if (!canManage.value || !account.value || !bindingOpen.value || bindingReady.value || loading.value || saving.value || bindingFinding.value || bindingNeedsRefresh.value) return;
  bindingMobileError.value = bindingMobile.value.trim() && !/^1\d{10}$/.test(bindingMobile.value.trim()) ? '请输入11位手机号，或留空使用档案手机号' : '';
  if (bindingMobileError.value) return;
  clearCandidate(); bindingError.value = '';
  const request = bindingRequestId, current = context(), version = account.value.version;
  bindingFinding.value = true;
  try {
    const mobile = bindingMobile.value.trim();
    const result = await usersApi.previewDingtalkBinding(current.userId, { version, ...(mobile ? { mobile } : {}) });
    if (!isCurrent(current) || request !== bindingRequestId || account.value?.version !== version) return;
    bindingCandidate.value = result;
    const remaining = Date.parse(result.expiresAt) - Date.now();
    bindingExpired.value = !Number.isFinite(remaining) || remaining <= 0;
    if (!bindingExpired.value) expiryTimer = setTimeout(() => { bindingExpired.value = true; bindingConfirmed.value = false; }, remaining);
  } catch (cause) {
    if (isCurrent(current) && request === bindingRequestId) {
      bindingError.value = errorMessage(cause);
      if ([403, 409].includes((cause as { response?: { status?: number } }).response?.status ?? 0)) {
        bindingNeedsRefresh.value = true; bindingError.value += ' 请刷新账号信息后重新查找并核对。';
      }
    }
  } finally { if (isCurrent(current)) bindingFinding.value = false; }
}

async function confirmBinding() {
  if (!canManage.value || !account.value || !bindingOpen.value || loading.value || saving.value || bindingFinding.value || bindingNeedsRefresh.value) return;
  const candidate = bindingCandidate.value;
  if (!candidate || !Number.isFinite(Date.parse(candidate.expiresAt)) || Date.parse(candidate.expiresAt) <= Date.now()) {
    bindingError.value = '核验已过期或失效，请重新查找并核对。'; clearCandidate(); return;
  }
  bindingConfirmedError.value = !bindingConfirmed.value ? '请先核对并勾选本人身份' : '';
  bindingReasonError.value = bindingDifference.value && !bindingReason.value.trim() ? '请填写差异原因' : '';
  if (bindingConfirmedError.value || bindingReasonError.value) return;
  const current = context(), request = bindingRequestId;
  saving.value = true; bindingError.value = '';
  try {
    await usersApi.confirmDingtalkBinding(current.userId, { proof: candidate.proof, confirmed: true, ...(bindingReason.value.trim() ? { reason: bindingReason.value.trim() } : {}) });
    if (!isCurrent(current) || request !== bindingRequestId) return;
    resetBinding(); emit('changed');
    await load();
    if (isCurrent(current)) ElMessage.success('钉钉已关联，正式登录已开通');
  } catch (cause) {
    if (isCurrent(current) && request === bindingRequestId) {
      clearCandidate(); bindingNeedsRefresh.value = true;
      bindingError.value = `${errorMessage(cause)} 请先刷新账号信息，核对当前状态后重新查找；不要重复提交。`;
    }
  } finally { if (isCurrent(current)) saving.value = false; }
}

function errorMessage(cause: unknown): string {
  const message = (cause as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(message) ? message.join('；') : message || '账号信息未更新，请重试。';
}

async function load() {
  const request = ++requestId;
  const current = context();
  clearCandidate();
  account.value = null;
  error.value = '';
  if (!canManage.value || !props.userId) return;
  loading.value = true;
  try {
    const result = await usersApi.getAccountAccess(props.userId);
    if (request === requestId && isCurrent(current)) { account.value = result; bindingNeedsRefresh.value = false; }
  } catch (cause) { if (request === requestId && isCurrent(current)) error.value = errorMessage(cause); }
  finally { if (request === requestId) loading.value = false; }
}

function beginAction(next: 'enabled' | 'paused' | 'reset') {
  if (!canManage.value || saving.value || loading.value || bindingFinding.value) return;
  cancelBinding();
  action.value = next;
  reason.value = reasonError.value = error.value = '';
}

async function confirmAction() {
  if (!canManage.value || !account.value || !action.value || loading.value || saving.value) return;
  reasonError.value = action.value !== 'enabled' && !reason.value.trim() ? action.value === 'reset' ? '请填写重置原因' : '请填写暂停原因' : '';
  if (reasonError.value) return;
  saving.value = true; error.value = '';
  const userId = props.userId;
  const current = context();
  try {
    const body = { version: account.value.version, reason: reason.value.trim() };
    if (action.value === 'reset') await usersApi.resetAccountPassword(userId, body);
    else await usersApi.updateAccountAccess(userId, { ...body, state: action.value });
    if (!isCurrent(current)) return;
    action.value = null; reason.value = '';
    emit('changed');
    await load();
    ElMessage.success('账号设置已更新');
  } catch (cause) { if (isCurrent(current)) error.value = errorMessage(cause); }
  finally { if (isCurrent(current)) saving.value = false; }
}

watch(bindingMobile, () => { clearCandidate(); bindingError.value = bindingMobileError.value = ''; }, { flush: 'sync' });
watch(() => [props.userId, auth.user?.id, auth.token, canManage.value], () => {
  saving.value = bindingFinding.value = loading.value = false;
  action.value = null; reason.value = ''; cancelBinding(); void load();
}, { immediate: true, flush: 'sync' });
watch(() => action.value !== null || bindingOpen.value, value => emit('dirty', value), { flush: 'sync' });
watch(() => saving.value || bindingFinding.value, value => emit('busy', value), { flush: 'sync' });
onUnmounted(() => { disposed = true; ++requestId; clearCandidate(); emit('busy', false); emit('dirty', false); });
</script>

<template>
  <section class="employee-account-panel" aria-label="员工账号管理" v-loading="loading">
    <p v-if="!canManage" class="account-hint">当前登录无员工账号管理权限。测试登录不能办理账号开通、暂停或重置。</p>
    <template v-else>
      <el-alert v-if="error" :title="error" type="error" :closable="false" class="account-error">
        <el-button link :disabled="saving || bindingFinding" @click="load">刷新账号信息</el-button>
      </el-alert>
      <div v-if="account" class="account-state-row">
        <div><span class="account-label">账号状态</span><el-tag :type="account.state === 'enabled' ? 'success' : account.state === 'paused' ? 'warning' : 'info'">{{ account.state ? stateLabels[account.state] : '待核定' }}</el-tag></div>
        <div v-if="!action && !bindingOpen" class="account-actions">
          <el-button v-if="!bindingReady" type="primary" :disabled="saving" @click="beginBinding">关联钉钉并开通</el-button>
          <el-button v-else-if="account.state !== 'enabled'" type="primary" :disabled="saving" @click="beginAction('enabled')">{{ account.state === 'paused' ? '恢复正式登录' : '开通正式登录' }}</el-button>
          <el-button v-else :disabled="saving" @click="beginAction('paused')">暂停正式登录</el-button>
          <el-button v-if="account.state === 'enabled' && account.personalPasswordConfigured" :disabled="saving" @click="beginAction('reset')">重置本人密码</el-button>
        </div>
      </div>
      <p v-if="account && !bindingReady" class="account-binding-help">{{ account.bindingState === 'unbound' ? '试用期员工也可办理。查找并核对员工本人的钉钉身份，关联后立即开通正式登录。' : '钉钉关联已停用。核对原关联身份后，可恢复关联并开通正式登录。' }}</p>
      <dl v-if="account" class="account-facts">
        <div><dt>钉钉关联</dt><dd>{{ bindingLabels[account.bindingState] }}</dd></div>
        <div><dt>本人密码</dt><dd>{{ account.personalPasswordConfigured ? '已设置' : '未设置' }}</dd></div>
        <div><dt>最近登录</dt><dd>{{ account.lastLoginAt ? formatDateTime(account.lastLoginAt) : '暂无记录' }}</dd></div>
      </dl>
      <template v-if="account">
        <p class="account-hint">账号操作单独确认后立即生效。</p>
        <el-form v-if="bindingOpen" class="account-confirm account-binding-form" label-position="top" @submit.prevent="findBinding">
          <p>为 {{ userName }} 关联钉钉并开通正式登录。查找手机号仅用于本次核验，不修改员工档案手机号。</p>
          <el-alert v-if="bindingError" :title="bindingError" type="error" :closable="false" class="account-error">
            <el-button v-if="bindingNeedsRefresh" link :disabled="saving || bindingFinding" @click="load">刷新账号信息</el-button>
          </el-alert>
          <el-form-item label="查找手机号（选填）" :error="bindingMobileError">
            <el-input v-model="bindingMobile" inputmode="tel" autocomplete="off" :maxlength="11" :disabled="saving" placeholder="留空使用档案手机号" />
          </el-form-item>
          <el-button native-type="submit" :loading="bindingFinding" :disabled="saving || bindingNeedsRefresh || bindingReady">查找钉钉成员</el-button>
          <section v-if="bindingCandidate" class="account-binding-candidate" aria-label="钉钉核验结果">
            <el-alert v-if="bindingCandidate.simulation" title="虚构钉钉核验演示" type="warning" :closable="false" />
            <dl class="account-facts">
              <div><dt>档案姓名</dt><dd>{{ bindingCandidate.employeeName }}</dd></div>
              <div><dt>钉钉姓名</dt><dd>{{ bindingCandidate.name }}</dd></div>
              <div><dt>钉钉手机号</dt><dd>{{ bindingCandidate.mobileMasked }}</dd></div>
              <div><dt>核验有效至</dt><dd>{{ formatDateTime(bindingCandidate.expiresAt) }}</dd></div>
            </dl>
            <p v-if="!bindingCandidate.nameMatches" class="account-binding-warning">钉钉姓名与档案姓名不同，请核对本人身份并说明原因。</p>
            <p v-if="bindingCandidate.phoneComparison === 'different'" class="account-binding-warning">钉钉手机号与档案手机号不同，请核对本人身份并说明原因。</p>
            <p v-if="bindingCandidate.phoneComparison === 'missing'" class="account-binding-warning">档案未保存手机号，请核对本人身份并说明原因。</p>
            <p v-if="bindingExpired" role="alert" class="account-binding-warning">核验已过期，请重新查找并核对。</p>
            <el-form-item label="本人身份核对" :error="bindingConfirmedError">
              <el-checkbox v-model="bindingConfirmed" :disabled="saving || bindingExpired">已核对为该员工本人</el-checkbox>
            </el-form-item>
            <el-form-item v-if="bindingDifference" label="差异原因（必填）" :error="bindingReasonError">
              <el-input v-model="bindingReason" type="textarea" :rows="2" :maxlength="500" :disabled="saving" />
            </el-form-item>
            <el-button type="primary" :loading="saving" :disabled="bindingExpired || bindingFinding || bindingNeedsRefresh" @click="confirmBinding">核对并关联开通</el-button>
          </section>
          <div class="account-actions account-binding-cancel"><el-button :disabled="saving || bindingFinding" @click="cancelBinding">取消关联</el-button></div>
        </el-form>
        <el-form v-if="action" class="account-confirm" label-position="top" @submit.prevent="confirmAction">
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
        <details class="account-history">
        <summary role="button">操作记录（{{ account.events.length }}）</summary>
        <p v-if="!account.events.length" class="account-hint">暂无账号操作记录</p>
        <el-table v-else :data="account.events" size="small" max-height="260">
          <el-table-column label="时间" min-width="150"><template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template></el-table-column>
          <el-table-column prop="operatorName" label="操作人" min-width="90" />
          <el-table-column label="操作" min-width="130"><template #default="{ row }">{{ actionLabels[row.action] ?? '账号设置变更' }}</template></el-table-column>
          <el-table-column label="状态变化" min-width="150"><template #default="{ row }">{{ row.fromState ? stateLabels[row.fromState as keyof typeof stateLabels] : '未设置' }} → {{ row.toState ? stateLabels[row.toState as keyof typeof stateLabels] : '未设置' }}</template></el-table-column>
          <el-table-column prop="reason" label="原因" min-width="140" show-overflow-tooltip />
        </el-table>
        </details>
      </template>
    </template>
  </section>
</template>

<style scoped>
.employee-account-panel { padding-top: 8px; }
.account-state-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 0 0 16px; margin-bottom: 16px; border-bottom: 1px solid var(--el-border-color-light); }
.account-state-row > div:first-child { display: flex; align-items: center; gap: 12px; }
.account-label { font-size: 13px; color: var(--el-text-color-secondary); }
.account-binding-help { margin: 0 0 16px; padding: 10px 12px; background: var(--el-fill-color-light); font-size: 13px; line-height: 1.6; }
.account-history { margin-top: 20px; border-top: 1px solid var(--el-border-color-light); padding-top: 12px; }
.account-history summary { font-size: 13px; cursor: pointer; padding: 4px 0; }
.account-history[open] summary { margin-bottom: 10px; }
.account-facts { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin: 0; }
.account-facts div { display: grid; grid-template-columns: 72px minmax(0, 1fr); gap: 12px; font-size: 13px; }
.account-facts dt, .account-hint { color: var(--el-text-color-secondary); }
.account-facts dd { margin: 0; overflow-wrap: anywhere; }
.account-hint, .account-confirm p { font-size: 13px; line-height: 1.7; }
.account-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.account-actions .el-button { margin-left: 0; }
.account-error { margin-bottom: 12px; }
.account-confirm { background: var(--el-fill-color-light); padding: 12px; margin-top: 14px; }
.account-binding-candidate { margin-top: 16px; display: grid; gap: 12px; }
.account-binding-candidate .account-facts { margin-top: 4px; }
.account-binding-candidate .el-form-item { margin-bottom: 4px; }
.account-binding-warning { margin: 0; color: var(--el-color-warning-dark-2); }
.account-binding-cancel { margin-top: 12px; }
@media (max-width: 480px) { .account-facts { grid-template-columns: 1fr; } .account-actions .el-button { min-height: 44px; } }
</style>
