<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { useAuthStore } from '@/stores/auth.store';
import { employeeAccountSourcesApi, type EmployeeAccountSource, type EmployeeAccountSourceEvent, type EmployeeAccountSourceQuery } from '@/api/employee-account-sources.api';
import { formatDateTime } from '@/utils/date';

const props = defineProps<{ modelValue: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [value: boolean] }>();
const auth = useAuthStore();
const allowed = computed(() => auth.user?.loginMode === 'formal' && auth.user.canManageEmployeeAccounts === true);
const filter = ref<'test-created' | 'test-mutated' | 'unknown' | 'all'>('test-created');
const page = ref(1), pageSize = ref(20), total = ref(0);
const loading = ref(false), error = ref('');
const items = ref<EmployeeAccountSource[]>([]);
const selected = ref<EmployeeAccountSource | null>(null);
const detailElement = ref<HTMLElement>();
const events = ref<EmployeeAccountSourceEvent[]>([]), detailLoading = ref(false), detailError = ref('');
const eventPage = ref(1), eventPageSize = ref(20), eventTotal = ref(0);
const sourceLabels = { test: '测试登录', formal: '正式登录', unknown: '来源未知' };
const operationLabels = { insert: '创建', update: '修改', delete: '删除' };
const authMethodLabels: Record<string, string> = { test_password: '测试密码', preview: '预览快捷登录', password: '本人密码', dingtalk: '本人钉钉', service: '应急账号' };
const tableLabels: Record<string, string> = {
  talent_candidates: '人才资料', talent_applications: '应聘记录', talent_interviews: '面试记录',
  talent_follow_ups: '人才跟进', recruitment_demands: '招聘需求', employee_data_change_requests: '人事办理',
  employee_profiles: '员工资料', employment_records: '任职记录', employee_contracts: '员工合同',
  assessment_cycles: '考核周期', assessment_tasks: '考核任务', objectives: '绩效目标',
};
let listRequest = 0, detailRequest = 0;
function message(cause: unknown): string {
  const text = (cause as { response?: { data?: { message?: string | string[] } } }).response?.data?.message;
  return Array.isArray(text) ? text.join('；') : text || '来源信息加载失败，请重试。';
}
async function load() {
  const request = ++listRequest;
  detailRequest++; selected.value = null; events.value = []; items.value = []; total.value = 0;
  eventTotal.value = 0;
  error.value = ''; loading.value = false;
  if (!props.modelValue || !allowed.value) return;
  loading.value = true;
  const query: EmployeeAccountSourceQuery = { page: page.value, pageSize: pageSize.value };
  if (filter.value === 'test-created') query.createdLoginMode = 'test';
  else if (filter.value === 'test-mutated') query.hasTestMutation = true;
  else if (filter.value === 'unknown') query.createdLoginMode = 'unknown';
  try {
    const result = await employeeAccountSourcesApi.list(query);
    if (request === listRequest) { items.value = result.items; total.value = result.total; }
  } catch (cause) { if (request === listRequest) error.value = message(cause); }
  finally { if (request === listRequest) loading.value = false; }
}
async function changeFilter() { page.value = 1; await load(); }
async function openDetails(record: EmployeeAccountSource) {
  if (!props.modelValue || !allowed.value) return;
  const request = ++detailRequest;
  selected.value = record; events.value = []; eventPage.value = 1; eventTotal.value = 0; detailError.value = ''; detailLoading.value = true;
  await nextTick();
  if (request !== detailRequest) return;
  detailElement.value?.scrollIntoView({ block: 'start' });
  detailElement.value?.focus({ preventScroll: true });
  await loadEvents();
}
async function loadEvents() {
  if (!props.modelValue || !allowed.value || !selected.value) return;
  const request = ++detailRequest;
  detailError.value = ''; detailLoading.value = true; events.value = [];
  try {
    const result = await employeeAccountSourcesApi.events(selected.value.id, { page: eventPage.value, pageSize: eventPageSize.value });
    if (request === detailRequest) { events.value = result.items; eventTotal.value = result.total; }
  } catch (cause) { if (request === detailRequest) detailError.value = message(cause); }
  finally { if (request === detailRequest) detailLoading.value = false; }
}
watch(() => [props.modelValue, auth.user?.id, allowed.value], () => { void load(); }, { immediate: true });
</script>

<template>
  <BusinessDetailDrawer :model-value="modelValue" title="测试来源" variant="workflow" :loading="loading" @update:model-value="emit('update:modelValue', $event)">
    <p class="source-note">按服务端记录查看创建和修改来源。使用账号不代表实际操作者；历史来源未知的记录，不能据此判断是否正式创建。正式登录修改过测试创建的记录，仍保留测试创建标记。</p>
    <el-alert v-if="!allowed" title="当前登录无权查看测试来源" type="warning" :closable="false" />
    <template v-else>
      <div class="source-filters">
        <el-select v-model="filter" aria-label="来源筛选" @change="changeFilter">
          <el-option label="测试创建" value="test-created" />
          <el-option label="含测试修改" value="test-mutated" />
          <el-option label="创建来源未知" value="unknown" />
          <el-option label="全部来源" value="all" />
        </el-select>
        <el-button :disabled="loading" @click="load">刷新来源</el-button>
      </div>
      <el-alert v-if="error" :title="error" type="error" :closable="false" />
      <div class="source-desktop">
        <el-table :data="items" empty-text="暂无匹配记录" size="small">
          <el-table-column label="业务记录" min-width="170"><template #default="{ row }"><strong>{{ tableLabels[row.tableName] ?? '其他业务记录' }}</strong><small class="record-id">{{ row.entityId }}</small></template></el-table-column>
          <el-table-column label="创建来源" min-width="115"><template #default="{ row }">{{ sourceLabels[row.createdLoginMode as keyof typeof sourceLabels] ?? '来源未知' }}</template></el-table-column>
          <el-table-column label="测试修改" min-width="100"><template #default="{ row }">{{ row.hasTestMutation ? `${row.testMutationCount} 次` : '无记录' }}</template></el-table-column>
          <el-table-column label="最近来源" min-width="115"><template #default="{ row }">{{ sourceLabels[row.lastLoginMode as keyof typeof sourceLabels] ?? '来源未知' }}</template></el-table-column>
          <el-table-column label="最近变更" min-width="155"><template #default="{ row }">{{ formatDateTime(row.lastChangedAt) }}</template></el-table-column>
          <el-table-column label="操作" width="90" fixed="right"><template #default="{ row }"><el-button link type="primary" @click="openDetails(row as EmployeeAccountSource)">来源详情</el-button></template></el-table-column>
        </el-table>
      </div>
      <div class="source-mobile">
        <el-empty v-if="!loading && !items.length" description="暂无匹配记录" :image-size="64" />
        <MobileResultCard v-for="record in items" :key="record.id">
          <template #title>{{ tableLabels[record.tableName] ?? '其他业务记录' }}</template>
          <template #status>{{ sourceLabels[record.createdLoginMode] ?? '来源未知' }}创建</template>
          <p class="record-id">{{ record.entityId }}</p>
          <p>测试修改：{{ record.hasTestMutation ? `${record.testMutationCount} 次` : '无记录' }}</p>
          <p>最近来源：{{ sourceLabels[record.lastLoginMode] ?? '来源未知' }}</p>
          <template #actions><el-button link type="primary" @click="openDetails(record)">来源详情</el-button></template>
        </MobileResultCard>
      </div>
      <ListPagination v-model:current-page="page" v-model:page-size="pageSize" :total="total" :disabled="loading" @change="load" />
      <section v-if="selected" ref="detailElement" tabindex="-1" class="source-detail" aria-label="来源详情" v-loading="detailLoading">
        <h3>来源详情</h3>
        <p>{{ tableLabels[selected.tableName] ?? '其他业务记录' }} · 第 {{ selected.generation }} 代记录{{ selected.deletedAt ? ' · 已删除' : '' }}</p>
        <p class="record-id">记录标识：{{ selected.entityId }}</p>
        <p>创建来源：{{ sourceLabels[selected.createdLoginMode] ?? '来源未知' }}；最近来源：{{ sourceLabels[selected.lastLoginMode] ?? '来源未知' }}</p>
        <el-alert v-if="detailError" :title="detailError" type="error" :closable="false"><el-button link @click="loadEvents">重试详情</el-button></el-alert>
        <el-empty v-else-if="!detailLoading && !events.length" description="暂无来源变更记录" :image-size="48" />
        <ol v-else class="source-events">
          <li v-for="event in events" :key="event.id">
            <strong>{{ operationLabels[event.operation] }} · {{ sourceLabels[event.loginMode] ?? '来源未知' }}</strong>
            <span>登录方式：{{ authMethodLabels[event.authMethod ?? ''] ?? '来源未知' }}</span>
            <span>{{ formatDateTime(event.occurredAt) }}</span>
            <span>使用账号：{{ event.actorName || event.actorUserId || '未知账号' }}</span>
          </li>
        </ol>
        <ListPagination v-model:current-page="eventPage" v-model:page-size="eventPageSize" :total="eventTotal" :disabled="detailLoading" @change="loadEvents" />
      </section>
    </template>
    <template #footer><el-button @click="emit('update:modelValue', false)">关闭</el-button></template>
  </BusinessDetailDrawer>
</template>

<style scoped>
.source-note { color: var(--el-text-color-regular); font-size: 13px; line-height: 1.7; margin: 0 0 16px; }
.source-filters { display: flex; gap: 10px; margin-bottom: 14px; }
.source-filters .el-select { width: 210px; }
.record-id { display: block; color: var(--el-text-color-secondary); overflow-wrap: anywhere; font-size: 12px; margin: 5px 0; }
.source-detail { margin-top: 22px; border-top: 1px solid var(--el-border-color-light); padding-top: 16px; }
.source-detail h3 { font-size: 16px; margin: 0 0 12px; }
.source-detail p { line-height: 1.7; }
.source-events { list-style: none; margin: 12px 0; padding: 0; }
.source-events li { display: grid; gap: 6px; border-bottom: 1px solid var(--el-border-color-lighter); padding: 12px 0; overflow-wrap: anywhere; }
.source-events span { font-size: 13px; color: var(--el-text-color-regular); }
.source-mobile { display: none; }
@media (max-width: 768px) { .source-desktop { display: none; } .source-mobile { display: grid; gap: 10px; } .source-filters .el-select { flex: 1; min-width: 0; } }
</style>
