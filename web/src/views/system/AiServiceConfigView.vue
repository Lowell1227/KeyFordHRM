<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { aiProgressApi } from '@/api/ai-progress.api';
import { usersApi } from '@/api/users.api';
import type { AiConfigState, AiProvider, SaveAiProviderBody, User } from '@/types/api.types';

const labels: Record<AiProvider, string> = { kimi: 'Kimi', deepseek: 'DeepSeek', qwen: '千问' };
const regions = [
  { value: 'cn-beijing', label: '中国内地（北京）' },
  { value: 'ap-southeast-1', label: '新加坡' },
  { value: 'us-east-1', label: '美国（弗吉尼亚）' },
  { value: 'eu-central-1', label: '德国（法兰克福）' },
  { value: 'ap-northeast-1', label: '日本（东京）' },
  { value: 'cn-hongkong', label: '中国香港' },
];
type Draft = { modelId: string; apiKey: string; replaceKey: boolean; region: string; workspaceId: string };
const emptyDraft = (): Draft => ({ modelId: '', apiKey: '', replaceKey: false, region: '', workspaceId: '' });
const drafts = reactive<Record<AiProvider, Draft>>({ kimi: emptyDraft(), deepseek: emptyDraft(), qwen: emptyDraft() });
const route = useRoute();
const isResume = computed(() => route.query.feature === 'resume');
const provider = route.query.provider;
const selected = ref<AiProvider>(isResume.value ? 'deepseek' : provider === 'deepseek' || provider === 'qwen' ? provider : 'kimi');
const state = ref<AiConfigState>();
const busy = ref('');
const loading = ref(true);
const loadError = ref('');
const feedback = ref('');
const feedbackError = ref(false);
const errors = reactive({ modelId: '', apiKey: '', workspaceId: '' });
const users = ref<User[]>([]);
const usersLoading = ref(false);
const usersError = ref('');
const userIds = ref<string[]>([]);
const allowlistFeedback = ref('');
const botError = ref('');
const botFeedbackError = ref(false);
const needsReadback = ref(false);
const summary = computed(() => state.value?.providers.find((item) => item.provider === selected.value));
const draft = computed(() => drafts[selected.value]);
function providerDirty(provider: AiProvider) {
  const saved = state.value?.providers.find(item => item.provider === provider);
  const value = drafts[provider];
  return value.modelId !== (saved?.modelId ?? '') || value.replaceKey || Boolean(value.apiKey)
    || (provider === 'qwen' && ((value.region || 'cn-beijing') !== (saved?.region || 'cn-beijing')
      || value.workspaceId !== (saved?.workspaceId ?? '')));
}
const dirty = computed(() => providerDirty(selected.value));
const allowlistDirty = computed(() => JSON.stringify([...userIds.value].sort())
  !== JSON.stringify([...(state.value?.allowlist ?? [])].sort()));
const allDirty = computed(() => (['kimi', 'deepseek', 'qwen'] as const).some(providerDirty) || allowlistDirty.value);
const tested = computed(() => Boolean(summary.value?.tested
  && summary.value.testedVersion === summary.value.configVersion));
const actionBlocked = computed(() => Boolean(busy.value) || loading.value || needsReadback.value || !state.value);
const disabled = computed(() => actionBlocked.value || !state.value?.encryptionReady);

function hydrateDraft(provider: AiProvider) {
  const saved = state.value?.providers.find((item) => item.provider === provider);
  Object.assign(drafts[provider], emptyDraft(), { modelId: saved?.modelId ?? '',
    region: saved?.region ?? '', workspaceId: saved?.workspaceId ?? '' });
}

function acceptState(next: AiConfigState, savedProvider?: AiProvider, savedAllowlist = false) {
  const keep = new Set((['kimi', 'deepseek', 'qwen'] as const).filter(providerDirty));
  const keepAllowlist = allowlistDirty.value;
  state.value = next;
  for (const provider of ['kimi', 'deepseek', 'qwen'] as const) {
    if (!keep.has(provider) || savedProvider === provider) hydrateDraft(provider);
  }
  if (!keepAllowlist || savedAllowlist) userIds.value = [...next.allowlist];
}

function writeFailure(error: unknown, action: string) {
  needsReadback.value = true;
  const status = (error as { response?: { status?: number } })?.response?.status;
  const reason = status === 403 ? '当前账号无权办理' : status === 409 ? '配置已变化' : '结果尚未确认';
  return `${action}${reason}。输入已保留，请先重新读取当前状态并核对，不要重复提交。`;
}

async function load() {
  if (busy.value) return;
  loading.value = true;
  loadError.value = '';
  try {
    acceptState(await aiProgressApi.getConfig());
    needsReadback.value = false;
    clearFeedback();
    botError.value = '';
    allowlistFeedback.value = '';
    feedbackError.value = false;
    feedback.value = '已读取当前状态，未保存的输入已保留。';
    if (isResume.value) return;
    await loadPeople();
  } catch {
    needsReadback.value = true;
    loadError.value = 'AI 服务配置读取失败，当前状态待核实；输入已保留，请重新读取。';
  } finally { loading.value = false; }
}
async function loadPeople() {
  await searchUsers('');
  // Resolve already-selected people even when outside the first search page.
  const missing = userIds.value.filter((id) => !users.value.some((user) => user.id === id));
  const results = await Promise.allSettled(missing.map((id) => usersApi.findOne(id)));
  for (const result of results) if (result.status === 'fulfilled') users.value.push(result.value);
}

let searchVersion = 0;
async function searchUsers(keyword: string) {
  const version = ++searchVersion;
  usersLoading.value = true;
  usersError.value = '';
  try {
    const results = await Promise.all((['active', 'probation'] as const).map(status =>
      usersApi.findAll({ keyword, page: 1, pageSize: 100, status })));
    if (version !== searchVersion) return;
    const chosen = users.value.filter((user) => userIds.value.includes(user.id));
    users.value = [...new Map([...chosen, ...results.flatMap(result => result.items)].map(user => [user.id, user])).values()];
  } catch {
    if (version === searchVersion) usersError.value = '人员读取失败，请重新输入姓名或工号查询。';
  } finally { if (version === searchVersion) usersLoading.value = false; }
}

function clearFeedback() {
  feedback.value = '';
  Object.assign(errors, { modelId: '', apiKey: '', workspaceId: '' });
}

async function save() {
  if (disabled.value || !dirty.value) return;
  clearFeedback();
  const provider = selected.value;
  const value = draft.value;
  const replace = !summary.value?.configured || value.replaceKey;
  if (!value.modelId) errors.modelId = '请填写模型标识';
  else if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value.modelId)) errors.modelId = '模型标识仅支持字母、数字、点、下划线、冒号和短横线，最多128字符';
  if (replace && !value.apiKey) errors.apiKey = '请填写 API Key';
  else if (replace && (!/^\S+$/.test(value.apiKey) || value.apiKey.length > 4096)) errors.apiKey = 'API Key 不能包含空白，最多4096字符';
  else if (!replace && value.apiKey) errors.apiKey = '请勾选替换 API Key 后保存，或清空该输入';
  if (selected.value === 'qwen') {
    if (['eu-central-1', 'ap-northeast-1'].includes(value.region) && !value.workspaceId) errors.workspaceId = '该地域需要填写工作空间标识';
    else if (value.workspaceId && !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(value.workspaceId)) errors.workspaceId = '工作空间标识仅支持字母、数字和中间短横线，最多63字符';
  }
  if (Object.values(errors).some(Boolean)) return;
  const body: SaveAiProviderBody = { modelId: value.modelId };
  if (replace) body.apiKey = value.apiKey;
  if (selected.value === 'qwen') {
    if (value.region) body.region = value.region;
    if (value.workspaceId) body.workspaceId = value.workspaceId;
  }
  busy.value = 'save';
  try {
    acceptState(await aiProgressApi.saveProvider(provider, body), provider);
    feedbackError.value = false;
    feedback.value = '服务商配置已保存，需重新测试连接；目标进展服务商及机器人状态以上方当前状态为准。';
  } catch (error) {
    feedbackError.value = true;
    feedback.value = writeFailure(error, '保存配置');
  } finally { busy.value = ''; }
}

const testErrors: Record<string, string> = {
  config_changed: '配置已变更，请重新测试当前配置。',
  credential_unavailable: '凭据不可用，请联系部署管理员检查加密配置或重新录入 API Key。',
  timeout: '服务商连接超时，请稍后重新测试。',
  authentication_failed: '服务商认证失败，请检查 API Key 后重新保存并测试。',
  rate_limited: '服务商限流或额度不足，请检查服务商账户后重新测试。',
};
async function testConnection() {
  if (disabled.value || dirty.value || !summary.value?.configured) return;
  const provider = selected.value;
  feedback.value = '';
  busy.value = 'test';
  try {
    const result = await aiProgressApi.testProvider(provider);
    acceptState(await aiProgressApi.getConfig());
    const currentVersion = summary.value?.configVersion;
    const valid = result.success && result.configVersion === currentVersion && tested.value;
    if (!valid && summary.value) summary.value.tested = false;
    feedbackError.value = !valid;
    feedback.value = valid ? '连接测试成功，可启用此服务商。' : testErrors[result.errorCode ?? 'config_changed']
      ?? '服务商测试失败，请检查模型、地域及账户配置后重新测试。';
  } catch (error) {
    feedbackError.value = true;
    feedback.value = writeFailure(error, '连接测试');
  } finally { busy.value = ''; }
}

async function activate() {
  if (disabled.value || dirty.value || !tested.value || summary.value?.active) return;
  busy.value = 'activate'; feedback.value = '';
  try {
    acceptState(await aiProgressApi.activateProvider(selected.value));
    feedbackError.value = false;
    feedback.value = '已设为目标进展服务商，机器人开关需单独管理。';
  } catch (error) {
    feedbackError.value = true;
    feedback.value = writeFailure(error, '启用服务商');
  } finally { busy.value = ''; }
}

async function toggleBot(enabled: boolean) {
  if (actionBlocked.value || enabled === state.value?.botEnabled
    || (enabled && (!state.value?.encryptionReady || !state.value.activeProvider))) return;
  busy.value = 'bot-confirm'; botError.value = ''; botFeedbackError.value = false;
  try {
    await ElMessageBox.confirm(enabled
      ? '开启后，已保存试运行名单内的人员可使用目标进展识别。未保存的配置和名单不会生效。'
      : '停用后，试运行人员将不能使用目标进展识别，已有业务记录保留。',
    enabled ? '开启目标进展机器人' : '停用目标进展机器人',
    { confirmButtonText: enabled ? '开启机器人' : '停用机器人', cancelButtonText: '取消', type: 'warning' });
  } catch { busy.value = ''; return; }
  busy.value = 'bot';
  try {
    acceptState(await aiProgressApi.setBotEnabled(enabled));
    botError.value = enabled ? '目标进展机器人已开启。' : '目标进展机器人已停用。';
  }
  catch (error) { botFeedbackError.value = true; botError.value = writeFailure(error, enabled ? '开启机器人' : '停用机器人'); }
  finally { busy.value = ''; }
}

async function saveAllowlist() {
  if (actionBlocked.value || !allowlistDirty.value) return;
  if (userIds.value.length > 1000) { allowlistFeedback.value = '试运行名单最多1000人，请减少人数后保存。'; return; }
  busy.value = 'allowlist'; allowlistFeedback.value = '';
  try {
    acceptState(await aiProgressApi.setAllowlist([...userIds.value]), undefined, true);
    allowlistFeedback.value = '试运行名单已保存';
  } catch (error) { allowlistFeedback.value = writeFailure(error, '保存试运行名单'); }
  finally { busy.value = ''; }
}

async function allowNavigation() {
  if (busy.value || loading.value) return false;
  if (!allDirty.value) return true;
  try {
    await ElMessageBox.confirm('有未保存的服务商配置或试运行名单，离开将丢弃这些输入。', '离开 AI 服务配置',
      { confirmButtonText: '放弃输入并离开', cancelButtonText: '继续编辑', type: 'warning' });
    for (const provider of ['kimi', 'deepseek', 'qwen'] as const) hydrateDraft(provider);
    userIds.value = [...(state.value?.allowlist ?? [])];
    return true;
  } catch { return false; }
}
function beforeUnload(event: BeforeUnloadEvent) {
  if (!busy.value && !allDirty.value) return;
  event.preventDefault();
  event.returnValue = '';
}
onBeforeRouteLeave(allowNavigation);
onBeforeRouteUpdate(allowNavigation);
watch([isResume, () => route.query.provider], ([resume, provider]) => {
  if (resume) selected.value = 'deepseek';
  else if (provider === 'kimi' || provider === 'deepseek' || provider === 'qwen') selected.value = provider;
  clearFeedback();
});
watch(isResume, value => { if (!value && state.value) void loadPeople(); });
onMounted(() => { window.addEventListener('beforeunload', beforeUnload); void load(); });
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload));
</script>

<template>
  <main class="ai-config" aria-label="AI 服务配置">
    <p v-if="loading" role="status">正在读取 AI 服务配置…</p>
    <template v-if="loadError || needsReadback">
      <el-alert :title="loadError || '操作结果待核实，已暂停后续操作。请读取当前状态，核对版本与机器人状态后再办理。'" type="error" :closable="false" />
      <el-button class="retry" :disabled="Boolean(busy) || loading" @click="load">重新读取当前状态并保留输入</el-button>
    </template>
    <template v-if="state">
      <el-alert v-if="!state.encryptionReady" title="凭据加密尚未就绪，请联系部署管理员配置后重试。" type="warning" :closable="false" />
      <p v-if="allDirty" role="status" class="hint">尚有未保存的服务商配置或试运行名单。</p>
      <section class="config-panel" :aria-label="isResume ? '简历解析凭据' : '目标进展识别服务商'">
        <p v-if="isResume" class="hint">简历解析使用 DeepSeek 的已验证凭据。保存并测试后，<RouterLink to="/system/configurations/ai-resume">维护简历解析开关</RouterLink>。凭据核验不启用目标进展机器人。</p>
        <div class="panel-heading"><h2>{{ isResume ? 'DeepSeek 简历解析凭据' : '目标进展识别' }}</h2><span v-if="!isResume">{{ needsReadback ? '运行状态待重新读取' : `目标进展服务商：${state.activeProvider ? labels[state.activeProvider] : '未选择'} · 机器人${state.botEnabled ? '已开启' : '已关闭'}` }}</span></div>
        <p class="hint">{{ isResume ? '先保存 DeepSeek 配置，再测试连接。简历解析开关在独立配置页维护。' : '先保存配置，再使用样例测试连接，测试通过后启用。修改正在使用的配置会关闭机器人，需重新测试并启用。' }}</p>
        <el-radio-group v-if="!isResume" v-model="selected" aria-label="AI 服务商" :disabled="Boolean(busy) || loading" @change="clearFeedback">
          <el-radio-button value="kimi">Kimi</el-radio-button>
          <el-radio-button value="deepseek">DeepSeek</el-radio-button>
          <el-radio-button value="qwen">千问</el-radio-button>
        </el-radio-group>
        <p class="provider-status"><el-tag :type="summary?.configured ? 'success' : 'info'">{{ summary?.configured ? '已配置' : '未配置' }}</el-tag>
          <span>{{ needsReadback ? '测试状态待重新读取' : tested ? '当前配置测试通过' : summary?.testedAt && summary.testedVersion === null ? '当前配置测试失败' : summary?.testedAt ? '测试状态待核实' : '当前配置待测试' }}</span>
          <span v-if="summary?.configVersion">配置版本 {{ summary.configVersion }}</span>
          <span>API 地址：系统内置 · API Key：{{ summary?.configured ? '已保存' : '未填写' }}</span>
          <span v-if="summary?.testedAt">最近测试时间：{{ new Date(summary.testedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</span>
        </p>
        <el-form label-position="top" :disabled="disabled" @submit.prevent="save">
          <el-form-item label="模型标识" :error="errors.modelId">
            <el-input v-model="draft.modelId" maxlength="128" autocomplete="off" @input="errors.modelId = ''" />
          </el-form-item>
          <el-checkbox v-if="summary?.configured" v-model="draft.replaceKey">替换 API Key</el-checkbox>
          <el-form-item label="API Key" :error="errors.apiKey">
            <el-input v-model="draft.apiKey" type="password" autocomplete="new-password" maxlength="4096"
              :disabled="disabled || (summary?.configured && !draft.replaceKey)" @input="errors.apiKey = ''" />
            <p class="field-hint">{{ summary?.configured ? '已保存的密钥不回显。仅勾选替换并填写新值时更新密钥。' : '首次配置需要填写密钥，保存后输入框清空。' }}</p>
          </el-form-item>
          <template v-if="selected === 'qwen'">
            <el-form-item label="地域"><el-select v-model="draft.region" clearable placeholder="默认地域（北京）">
              <el-option v-for="region in regions" :key="region.value" :value="region.value" :label="region.label" />
            </el-select></el-form-item>
            <el-form-item label="工作空间标识" :error="errors.workspaceId"><el-input v-model="draft.workspaceId" maxlength="63" @input="errors.workspaceId = ''" />
              <p class="field-hint">德国、日本地域必须填写；其他地域按服务商账户配置。</p>
            </el-form-item>
          </template>
          <p v-if="selected === 'kimi'" class="hint">请使用 Kimi API 开放平台凭据。</p>
          <div class="actions">
            <el-button type="primary" :loading="busy === 'save'" :disabled="disabled || !dirty" @click="save">保存服务商配置</el-button>
            <el-button :loading="busy === 'test'" :disabled="disabled || !summary?.configured || dirty" @click="testConnection">测试连接</el-button>
            <el-button v-if="!isResume" :loading="busy === 'activate'" :disabled="disabled || !tested || dirty || summary?.active" @click="activate">设为目标进展服务商</el-button>
          </div>
          <p v-if="dirty" class="hint">有未保存的修改，请先保存再测试或启用。</p>
          <p v-if="dirty && summary?.active" class="hint">保存真实变更会使当前核验失效，并停用目标进展服务商和机器人；重新测试并选择服务商后，机器人仍需单独开启。</p>
          <p v-if="dirty && selected === 'deepseek'" class="hint">更改 DeepSeek 凭据后，简历解析也需等待新配置测试通过。</p>
        </el-form>
        <p v-if="feedback" role="status" class="feedback" :class="{ error: feedbackError }">{{ feedback }}</p>
      </section>
      <section v-if="!isResume" class="config-panel" aria-label="机器人试运行">
        <div class="panel-heading"><h2>机器人试运行</h2><span>{{ needsReadback ? '机器人状态待重新读取' : state.botEnabled ? '机器人已开启' : '机器人已关闭' }}</span></div>
        <el-button v-if="state.botEnabled" type="danger" plain :loading="busy === 'bot'"
          :disabled="actionBlocked" @click="toggleBot(false)">停用机器人</el-button>
        <el-button v-else type="primary" :loading="busy === 'bot'"
          :disabled="disabled || !state.activeProvider" @click="toggleBot(true)">开启机器人</el-button>
        <p class="hint">启用服务商后可开启机器人。只有已保存试运行名单内的人员可使用；空名单不向任何人开放。</p>
        <p v-if="botError" role="status" :class="{ error: botFeedbackError }">{{ botError }}</p>
        <el-form label-position="top" :disabled="actionBlocked" @submit.prevent="saveAllowlist">
          <el-form-item label="试运行人员" :error="usersError">
            <el-select v-model="userIds" multiple filterable remote :reserve-keyword="false" fit-input-width popper-class="ai-user-options" :remote-method="searchUsers" :loading="usersLoading"
              placeholder="搜索 HRM 姓名或工号" collapse-tags collapse-tags-tooltip :max-collapse-tags="3">
              <el-option v-for="user in users" :key="user.id" :value="user.id" :label="`${user.name}（${user.employeeNo || '无工号'}）${user.deptName || ''}`" />
              <el-option v-for="id in userIds.filter((id) => !users.some((user) => user.id === id))" :key="id" :value="id" :label="`已选人员（${id}）`" />
            </el-select>
          </el-form-item>
          <el-button type="primary" :loading="busy === 'allowlist'" :disabled="actionBlocked || !allowlistDirty" @click="saveAllowlist">保存试运行名单</el-button>
          <p v-if="allowlistDirty" class="hint">名单尚未保存，机器人仍按已保存名单开放。</p>
        </el-form>
        <p v-if="allowlistFeedback" role="status">{{ allowlistFeedback }}</p>
      </section>
    </template>
  </main>
</template>

<style scoped>
.ai-config { padding: 20px; max-width: 1040px; min-width: 0; margin: 0 auto; box-sizing: border-box; }
.config-panel { padding: 0 0 24px; margin-bottom: 24px; border-bottom: 1px solid var(--el-border-color-light); min-width: 0; }
.config-panel .el-form { max-width: 680px; }
.panel-heading, .provider-status, .actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.panel-heading { justify-content: space-between; }
h2 { margin: 0; font-size: 16px; }
.hint, .field-hint, .provider-status { color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.6; }
.field-hint { margin: 6px 0 0; width: 100%; }
.el-select { width: 100%; min-width: 0; }
.actions .el-button { margin-left: 0; }
.feedback { margin-bottom: 0; }
.error { color: var(--el-color-danger); }
p, span { overflow-wrap: anywhere; }
.retry { margin-top: 12px; }
:global(.ai-user-options) { max-width: calc(100vw - 24px); }
@media (max-width: 768px) {
  .ai-config { padding: 12px; }
  .config-panel { padding-bottom: 20px; }
  .actions { gap: 8px; }
  .actions .el-button { flex: 1 1 100%; }
}
</style>
