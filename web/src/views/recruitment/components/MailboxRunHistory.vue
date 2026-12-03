<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";
import BusinessDetailDrawer from "@/components/common/business-list/BusinessDetailDrawer.vue";
import ListPagination from "@/components/common/ListPagination.vue";
import { recruitmentIntakesApi } from "@/api/recruitment-intakes.api";
import type { MailboxRun } from "@/types/mailbox-automation.types";
import { formatInterviewTime } from "@/views/talent/interview-time";
import { useAuthStore } from "@/stores/auth.store";
const props = defineProps<{ modelValue: boolean; mailboxId: string }>();
const emit = defineEmits<{ "update:modelValue": [boolean] }>();
const rows = ref<MailboxRun[]>([]),
  page = ref(1),
  total = ref(0),
  loading = ref(false),
  error = ref("");
let epoch = 0;
const auth = useAuthStore();
const labels: Record<string, string> = {
  running: "执行中",
  completed: "已完成",
  failed: "失败",
  partial: "部分失败",
  paused: "已暂停",
  interrupted: "已中断",
};
async function load() {
  const version = ++epoch,
    id = props.mailboxId;
  loading.value = true;
  error.value = "";
  try {
    const result = await recruitmentIntakesApi.automationRuns(id, page.value);
    if (version !== epoch || id !== props.mailboxId) return;
    rows.value = result.items;
    total.value = result.total;
  } catch {
    if (version === epoch) {
      rows.value = [];
      error.value = "运行记录读取失败，请重试。";
    }
  } finally {
    if (version === epoch) loading.value = false;
  }
}
watch(
  () => [props.modelValue, props.mailboxId, auth.user?.id],
  () => {
    epoch++;
    rows.value = [];
    total.value = 0;
    page.value = 1;
    if (props.modelValue && props.mailboxId) void load();
  },
  { immediate: true },
);
watch(page, () => {
  if (props.modelValue) void load();
});
onBeforeUnmount(() => {
  epoch++;
});
</script>
<template>
  <BusinessDetailDrawer
    :model-value="modelValue"
    title="运行记录"
    :loading="loading"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <p class="hint">最近30天的收信与清理结果</p>
    <el-alert
      v-if="error"
      :title="error"
      type="error"
      :closable="false"
    /><el-button v-if="error" link @click="load">重试</el-button>
    <el-empty
      v-if="!loading && !error && !rows.length"
      description="尚无运行记录"
    />
    <article v-for="row in rows" :key="row.id" class="run">
      <header>
        <strong
          >{{ row.trigger === "scheduled" ? "自动" : "手动"
          }}{{ row.kind === "cleanup" ? "清理" : "收信" }}</strong
        ><el-tag
          :type="
            ['failed', 'partial', 'interrupted'].includes(row.status)
              ? 'warning'
              : row.status === 'completed'
                ? 'success'
                : 'info'
          "
          effect="plain"
          >{{ labels[row.status] || "状态待核实" }}</el-tag
        >
      </header>
      <p>{{ formatInterviewTime(row.startedAt).slice(0, 16) }}（北京时间）</p>
      <p v-if="row.kind === 'cleanup'">
        清理 {{ row.counts.removed || 0 }} 份 · 受保护
        {{ row.counts.protected || 0 }} 份 · 失败
        {{ row.counts.failed || 0 }} 份
        <span v-if="row.counts.orphaned"> · 回收临时缓存 {{ row.counts.orphaned }} 个</span>
      </p>
      <p v-else>
        新增简历 {{ row.counts.synced || 0 }} 份 · 待确认
        {{ row.counts.pendingConfirmation || 0 }} 封 · 其他
        {{ row.counts.ignored || 0 }} 封 · 跳过 {{ row.counts.skipped || 0 }} 项
        · 失败 {{ row.counts.failed || 0 }} 项
      </p>
      <p v-if="row.message" class="reason">{{ row.message }}</p>
      <p v-if="row.actorName">
        {{ row.trigger === "scheduled" ? "授权人" : "操作人" }}：{{
          row.actorName
        }}
      </p>
    </article>
    <template #footer
      ><ListPagination
        :current-page="page"
        :page-size="20"
        :show-page-size="false"
        :total="total"
        @update:current-page="(value) => (page = value)"
      /><el-button @click="emit('update:modelValue', false)"
        >关闭</el-button
      ></template
    >
  </BusinessDetailDrawer>
</template>
<style scoped>
.run {
  padding: 12px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  font-size: 13px;
}
.run header {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
}
.run p {
  margin: 6px 0;
  color: var(--el-text-color-regular);
  overflow-wrap: anywhere;
}
.hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.run .reason {
  color: var(--el-color-warning);
}
</style>
