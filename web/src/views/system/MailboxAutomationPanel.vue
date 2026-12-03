<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from "vue";
import { onBeforeRouteLeave, onBeforeRouteUpdate } from "vue-router";
import { ElMessageBox } from "element-plus";
import { useAuthStore } from "@/stores/auth.store";
import { recruitmentIntakesApi } from "@/api/recruitment-intakes.api";
import type {
  MailboxAutomationStatus,
  MailboxCleanupPreview,
} from "@/types/mailbox-automation.types";
import MailboxRunHistory from "@/views/recruitment/components/MailboxRunHistory.vue";
import { formatInterviewTime } from "@/views/talent/interview-time";
const props = defineProps<{ mailboxId: string; appliedRevision: number }>(),
  auth = useAuthStore();
const status = ref<MailboxAutomationStatus | null>(null),
  preview = ref<MailboxCleanupPreview | null>(null),
  form = reactive({ readEnabled: false, cleanupEnabled: false }),
  loading = ref(false),
  busy = ref(false),
  error = ref(""),
  message = ref(""),
  history = ref(false),
  showPreview = ref(false);
let epoch = 0;
const admin = computed(() => auth.user?.sysRole === "system_admin");
const dirty = computed(
  () =>
    !!status.value &&
    (form.readEnabled !== status.value.readEnabled ||
      form.cleanupEnabled !== status.value.cleanupEnabled),
);
const previewOnly = ref(false);
const recovery = ref<'' | 'unknown' | 'conflict' | 'rejected'>('');
const latestRead = ref(false);
const amount = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : (n / 1024 ** 2).toFixed(1) + " MB";
async function load(preserveDraft = false) {
  const keep = preserveDraft && !!status.value && (dirty.value || !!recovery.value);
  const current = ++epoch,
    id = props.mailboxId,
    actor = auth.user?.id;
  loading.value = true;
  busy.value = false;
  preview.value = null;
  showPreview.value = false;
  error.value = "";
  latestRead.value = false;
  if (!keep) { status.value = null; recovery.value = ''; }
  message.value = "";
  try {
    const result = await recruitmentIntakesApi.automationStatus(id);
    if (current !== epoch || actor !== auth.user?.id) return;
    status.value = result;
    if (!keep) {
      form.readEnabled = result.readEnabled;
      form.cleanupEnabled = result.cleanupEnabled;
    } else {
      latestRead.value = true;
      recovery.value ||= 'conflict';
      message.value = '已读取最新规则，当前输入保留；请核对后继续编辑，不会自动保存。';
    }
  } catch {
    if (current === epoch) error.value = "自动规则读取失败，请刷新重试。";
  } finally {
    if (current === epoch) loading.value = false;
  }
}
function continueEditing() {
  if (!latestRead.value || loading.value || busy.value || !admin.value) return;
  recovery.value = ''; latestRead.value = false; error.value = ''; message.value = '';
}
async function save(confirmed = false, pause = false) {
  if (busy.value || loading.value || recovery.value || !status.value || !admin.value) return;
  const current = epoch,
    id = props.mailboxId,
    actor = auth.user?.id;
  busy.value = true;
  error.value = "";
  message.value = "";
  let writing = false;
  try {
    if (!pause && form.cleanupEnabled && (!confirmed || !preview.value || previewOnly.value)) {
      previewOnly.value = false;
      const result = await recruitmentIntakesApi.automationPreview(id);
      if (current !== epoch || actor !== auth.user?.id) return;
      preview.value = result;
      showPreview.value = true;
      return;
    }
    writing = true;
    const result = await recruitmentIntakesApi.saveAutomation(id, {
      expectedRevision: status.value.revision,
      readEnabled: pause ? false : form.readEnabled,
      cleanupEnabled: pause ? false : form.cleanupEnabled,
      ...(!pause && form.cleanupEnabled
        ? { previewToken: preview.value?.token }
        : {}),
    });
    if (current !== epoch || actor !== auth.user?.id) return;
    status.value = result;
    latestRead.value = false;
    form.readEnabled = result.readEnabled;
    form.cleanupEnabled = result.cleanupEnabled;
    showPreview.value = false;
    preview.value = null;
    message.value = pause
      ? "自动任务已暂停"
      : "规则已保存，到下次执行时间开始办理。";
  } catch (cause) {
    if (current === epoch) {
      const code = (cause as { response?: { status?: number } }).response?.status;
      recovery.value = writing && (!code || code >= 500) ? 'unknown' : code === 409 ? 'conflict' : 'rejected';
      latestRead.value = false;
      showPreview.value = false; preview.value = null;
      error.value = recovery.value === 'unknown'
        ? '保存结果待核实，当前输入保留。请读取最新规则核对，不要重复保存。'
        : recovery.value === 'conflict'
          ? '规则已变化，本次保存被拒绝，当前输入保留。请读取最新规则核对。'
          : writing ? '本次保存被拒绝，当前输入保留。请核对权限及最新规则。' : '清理范围读取失败，本次未保存规则，当前输入保留。请重读最新规则后核对。';
    }
  } finally {
    if (current === epoch) busy.value = false;
  }
}
async function viewScope() {
  if (busy.value || loading.value || recovery.value || !admin.value) return;
  const current = epoch, actor = auth.user?.id;
  busy.value = true;
  error.value = "";
  try {
    const result = await recruitmentIntakesApi.automationPreview(
      props.mailboxId,
    );
    if (current !== epoch || actor !== auth.user?.id || !admin.value) return;
    preview.value = result;
    previewOnly.value = true;
    showPreview.value = true;
  } catch {
    if (current === epoch) error.value = "清理范围读取失败，请刷新重试。";
  } finally {
    if (current === epoch) busy.value = false;
  }
}
async function leave() {
  if (busy.value) return false;
  if (!dirty.value && !recovery.value) return true;
  try {
    await ElMessageBox.confirm(
      "有未保存的自动规则，离开后这些修改将丢失。",
      "离开规则维护",
      {
        confirmButtonText: "放弃修改并离开",
        cancelButtonText: "继续编辑",
        type: "warning",
      },
    );
    return true;
  } catch {
    return false;
  }
}
onBeforeRouteLeave(leave);
onBeforeRouteUpdate(leave);
watch(
  () => [props.mailboxId, props.appliedRevision, auth.user?.id, admin.value] as const,
  (next, previous) => {
    const sameOwner = !!previous && next[0] === previous[0] && next[2] === previous[2] && next[3] === previous[3];
    showPreview.value = false;
    preview.value = null;
    if (!sameOwner) { form.readEnabled = false; form.cleanupEnabled = false; }
    if (!admin.value) { ++epoch; status.value = null; busy.value = false; loading.value = false; recovery.value = ''; latestRead.value = false; return; }
    void load(sameOwner);
  },
  { immediate: true },
);
watch(() => [form.readEnabled, form.cleanupEnabled], () => {
  preview.value = null; showPreview.value = false;
}, { flush: 'sync' });
onBeforeUnmount(() => {
  epoch++;
});
</script>
<template>
  <section
    class="automation-panel"
    role="region"
    aria-label="自动收信与清理"
    v-loading="loading"
  >
    <header>
      <h3>自动收信与清理</h3>
      <el-button link :disabled="busy || loading || !admin" @click="load(true)"
        >读取最新规则</el-button
      >
    </header>
    <p v-if="status && !status.ready" class="hint">
      先完成邮箱连接并启用，再维护自动规则。
    </p>
    <div class="rule">
      <div>
        <strong>自动收信</strong>
        <p>每5分钟接收新邮件，保留手动读取</p>
      </div>
      <el-switch
        v-model="form.readEnabled"
        aria-label="自动收信"
        :disabled="!admin || !status?.ready || loading || busy || !!recovery"
      />
    </div>
    <div class="rule">
      <div>
        <strong>定期清理</strong>
        <p>保留30天；人才简历、业务引用及原邮件保留</p>
      </div>
      <el-switch
        v-model="form.cleanupEnabled"
        aria-label="定期清理"
        :disabled="!admin || !status?.ready || loading || busy || !!recovery"
      />
    </div>
    <p v-if="status" class="hint">
      收件材料合计 {{ amount(status.usage.bytes) }} /
      {{ amount(status.usage.limitBytes) }} · 达上限暂停收信
    </p>
    <el-alert
      v-if="status?.pausedReason"
      :title="status.pausedReason"
      type="warning"
      :closable="false"
    /><el-alert v-if="error" :title="error" type="error" :closable="false" />
    <p v-if="message" role="status">{{ message }}</p>
    <div v-if="recovery && latestRead && status" aria-label="核对最新自动规则" class="hint">
      <p>已保存版本 {{ status.revision }}：自动收信{{ status.readEnabled ? '已开启' : '已关闭' }}，定期清理{{ status.cleanupEnabled ? '已开启' : '已关闭' }}。</p>
      <p>本次输入：自动收信{{ form.readEnabled ? '开启' : '关闭' }}，定期清理{{ form.cleanupEnabled ? '开启' : '关闭' }}。</p>
      <el-button :disabled="busy || loading || !admin" @click="continueEditing">已核对，继续编辑</el-button>
    </div>
    <div class="actions">
      <el-button
        v-if="admin"
        type="primary"
        :loading="busy"
        :disabled="loading || !!recovery || !status || (!dirty && !status.pausedReason)"
        @click="save()"
        >保存规则</el-button
      ><el-button
        v-if="admin && (status?.readEnabled || status?.cleanupEnabled)"
        :disabled="busy || loading || !!recovery"
        @click="save(false, true)"
        >全部暂停</el-button
      ><el-button link :disabled="busy" @click="history = true"
        >运行记录</el-button
      >
    </div>
    <el-collapse v-if="status"
      ><el-collapse-item title="执行时间与清理范围" name="details"
        ><p>
          下次收信：{{
            status.nextReadAt
              ? formatInterviewTime(status.nextReadAt)
              : "未安排"
          }}（北京时间）
        </p>
        <p>
          下次清理：{{
            status.nextCleanupAt
              ? formatInterviewTime(status.nextCleanupAt)
              : "未安排"
          }}（北京时间）
        </p>
        <p>
          材料从进入HRM开始保留30天。清理只移除临时正文和无业务引用附件，记录及去重标记保留。已清理的材料不能通过恢复收件找回。
        </p>
        <el-button
          v-if="admin && status.ready"
          link
          :disabled="busy || loading || dirty || !!recovery"
          @click="viewScope"
          >查看清理范围</el-button
        ></el-collapse-item
      ></el-collapse
    >
  </section>
  <el-dialog
    v-model="showPreview"
    :title="previewOnly ? '清理范围' : '开启定期清理'"
    width="min(520px,94vw)"
    :close-on-click-modal="!busy"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    ><template v-if="preview"
      ><p>
        当前可清理 {{ preview.eligible }} 份，附件 {{ amount(preview.bytes) }}。
      </p>
      <p v-if="preview.orphaned">
        另有 {{ preview.orphaned }} 个超过30天的失败上传缓存，可安全回收。
      </p>
      <p>
        受保护
        {{ preview.protected }} 份，人才简历和业务引用保留；原邮箱邮件不动。
      </p>
      <p>
        {{
          previewOnly
            ? "本次仅查看，不会修改规则或执行清理。"
            : "开启后每天03:00按30天规则清理，后续不逐次确认。"
        }}
      </p></template
    ><template #footer
      ><el-button :disabled="busy" @click="showPreview = false">{{
        previewOnly ? "关闭" : "返回修改"
      }}</el-button
      ><el-button
        v-if="!previewOnly"
        type="primary"
        :loading="busy"
        :disabled="loading || !!recovery || !preview?.token || !admin"
        @click="save(true)"
        >保存并开启</el-button
      ></template
    ></el-dialog
  >
  <MailboxRunHistory v-model="history" :mailbox-id="mailboxId" />
</template>
<style scoped>
.automation-panel {
  max-width: 680px;
  border-top: 1px solid var(--el-border-color-light);
  margin-top: 24px;
  padding-top: 14px;
  font-size: 13px;
}
.automation-panel header,
.rule {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.automation-panel h3 {
  margin: 0;
  font-size: 16px;
}
.rule {
  padding: 12px 0;
}
.rule strong {
  font-weight: 500;
}
.rule p,
.hint {
  margin: 5px 0;
  color: var(--el-text-color-secondary);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 12px 0;
}
.el-collapse {
  border-top: 0;
}
.el-collapse p {
  margin: 8px 0;
  line-height: 1.6;
}
.automation-panel :deep(.el-collapse-item__header) {
  font-size: 13px;
}
</style>
