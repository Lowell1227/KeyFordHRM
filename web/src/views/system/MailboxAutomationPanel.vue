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
const amount = (n: number) =>
  n >= 1024 ** 3
    ? (n / 1024 ** 3).toFixed(1) + " GB"
    : (n / 1024 ** 2).toFixed(1) + " MB";
async function load() {
  const current = ++epoch,
    id = props.mailboxId,
    actor = auth.user?.id;
  loading.value = true;
  busy.value = false;
  preview.value = null;
  showPreview.value = false;
  error.value = "";
  status.value = null;
  message.value = "";
  try {
    const result = await recruitmentIntakesApi.automationStatus(id);
    if (current !== epoch || actor !== auth.user?.id) return;
    status.value = result;
    form.readEnabled = result.readEnabled;
    form.cleanupEnabled = result.cleanupEnabled;
  } catch {
    if (current === epoch) error.value = "自动规则读取失败，请刷新重试。";
  } finally {
    if (current === epoch) loading.value = false;
  }
}
async function save(confirmed = false, pause = false) {
  if (busy.value || loading.value || !status.value || !admin.value) return;
  const current = epoch,
    id = props.mailboxId,
    actor = auth.user?.id;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    if (!pause && form.cleanupEnabled && !confirmed) {
      previewOnly.value = false;
      const result = await recruitmentIntakesApi.automationPreview(id);
      if (current !== epoch || actor !== auth.user?.id) return;
      preview.value = result;
      showPreview.value = true;
      return;
    }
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
    form.readEnabled = result.readEnabled;
    form.cleanupEnabled = result.cleanupEnabled;
    showPreview.value = false;
    preview.value = null;
    message.value = pause
      ? "自动任务已暂停"
      : "规则已保存，到下次执行时间开始办理。";
  } catch {
    if (current === epoch)
      error.value = "规则未保存或结果待核实，请刷新核对后重试；当前输入保留。";
  } finally {
    if (current === epoch) busy.value = false;
  }
}
async function viewScope() {
  if (busy.value) return;
  const current = epoch;
  busy.value = true;
  error.value = "";
  try {
    const result = await recruitmentIntakesApi.automationPreview(
      props.mailboxId,
    );
    if (current !== epoch) return;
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
  if (!dirty.value) return true;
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
  () => [props.mailboxId, props.appliedRevision, auth.user?.id],
  () => {
    showPreview.value = false;
    preview.value = null;
    void load();
  },
  { immediate: true },
);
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
      <el-button link :disabled="busy || dirty" @click="load"
        >刷新规则</el-button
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
        :disabled="!admin || !status?.ready || loading || busy"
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
        :disabled="!admin || !status?.ready || loading || busy"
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
    <div class="actions">
      <el-button
        v-if="admin"
        type="primary"
        :loading="busy"
        :disabled="loading || !status || (!dirty && !status.pausedReason)"
        @click="save()"
        >保存规则</el-button
      ><el-button
        v-if="admin && (status?.readEnabled || status?.cleanupEnabled)"
        :disabled="busy || loading"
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
          :disabled="busy || dirty"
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
