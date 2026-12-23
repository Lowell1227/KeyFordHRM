<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from 'vue';
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { ElMessageBox } from 'element-plus';
import { useAuthStore } from '@/stores/auth.store';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { payrollError } from '@/api/payroll.api';
import { payrollMemos, type PayrollMemo, type MemoPage, type MemoStatus, type PayrollMemoDraft } from '@/api/payroll-memos.api';
import { usePayrollScope } from './usePayrollScope';
import PayrollScope from './PayrollScope.vue';

const auth = useAuthStore();
const { subjects, subjectId, month, loading, error, refreshAccess } =
  usePayrollScope(['payroll_edit'], { syncQuery: true, persistQuery: true });
const company = computed(() => subjects.value.find(s => s.id === subjectId.value)?.name);
const result = shallowRef<MemoPage>();
const status = ref<MemoStatus>('pending'), includePrevious = ref(false);
const search = ref(''), keyword = ref(''), page = ref(1), pageSize = ref(20);
const reading = ref(false), saving = ref(false), failure = ref(''), feedback = ref('');
const draft = ref<PayrollMemoDraft>(), original = shallowRef<PayrollMemoDraft>();
const saveError = ref(''), titleError = ref('');
const locked = computed(() => loading.value || saving.value || !!draft.value);
const empty = computed(() => keyword.value ? '没找到匹配的备忘' :
  status.value === 'pending' ? '暂无待跟进事项' : status.value === 'done' ? '本月暂无已完成事项' : '暂无备忘');
const stamp = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
let generation = 0;
function reset() {
  generation++;
  result.value = original.value = draft.value = undefined;
  saving.value = reading.value = includePrevious.value = false;
  feedback.value = failure.value = search.value = keyword.value = saveError.value = titleError.value = '';
  status.value = 'pending';
  page.value = 1;
}
async function list() {
  const request = ++generation;
  result.value = undefined;
  failure.value = '';
  if (loading.value || error.value || !company.value || !month.value) return;
  reading.value = true;
  try {
    const data = await payrollMemos.search({ subjectId: subjectId.value, month: month.value, status: status.value,
      includePrevious: includePrevious.value && status.value !== 'done', keyword: keyword.value, page: page.value, pageSize: pageSize.value });
    if (generation !== request) return;
    if (!data.items.length && data.total && page.value > 1) {
      page.value = 1;
      await list();
    } else result.value = data;
  } catch (cause) {
    const message = await payrollError(cause);
    if (generation === request) failure.value = message;
  } finally { if (generation === request) reading.value = false; }
}
function find() {
  if (locked.value) return;
  page.value = 1;
  feedback.value = '';
  keyword.value = search.value.trim();
  void list();
}
function open(row?: PayrollMemoDraft) {
  feedback.value = saveError.value = titleError.value = '';
  original.value = row ?? { id: crypto.randomUUID(), month: month.value, title: '', note: '', version: 0, done: false };
  draft.value = { ...original.value };
}
async function mayClose() {
  if (saving.value) return false;
  const entry = draft.value;
  if (!entry || entry.title === original.value?.title && entry.note === original.value.note) return true;
  try {
    await ElMessageBox.confirm('尚未保存这条备忘。', '放弃修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续填写', type: 'warning' });
    return true;
  } catch { return false; }
}
function close(done?: () => void) {
  void mayClose().then(allowed => {
    if (!allowed) return;
    if (done) done();
    else draft.value = original.value = undefined;
  });
}
async function save(item: PayrollMemoDraft, toggle = false) {
  if (saving.value || !company.value) return;
  titleError.value = item.title.trim() ? '' : '请填写事项';
  if (titleError.value) return;
  const request = ++generation;
  saving.value = true;
  failure.value = saveError.value = feedback.value = '';
  try {
    await payrollMemos.save(subjectId.value, toggle ? { ...item, done: !item.done } : item);
    if (request !== generation) return;
    if (!toggle) {
      if (!item.version) status.value = 'pending';
      search.value = keyword.value = '';
      page.value = 1;
    }
    feedback.value = toggle ? item.done ? '已恢复跟进' : '已标为完成' : '备忘已保存';
    draft.value = original.value = undefined;
    saving.value = false;
    await list();
  } catch (cause) {
    const message = await payrollError(cause);
    if (request !== generation) return;
    if (toggle) failure.value = message;
    else saveError.value = message;
  } finally { if (request === generation) saving.value = false; }
}
watch([month, subjectId, loading, error, () => auth.token, () => auth.user?.id], reset, { flush: 'sync' });
watch([month, subjectId, loading, error], list);
onMounted(refreshAccess);
onScopeDispose(reset);
onBeforeRouteLeave(mayClose);
onBeforeRouteUpdate(mayClose);
</script>

<template>
  <BusinessListPage variant="record" :loading="loading || reading" scrollable>
    <template #filters>
      <PayrollScope class="payroll-scope-panel" v-model:subject="subjectId" v-model:month="month" :subjects="subjects"
        :disabled="locked" return-to-current-company @refresh="refreshAccess">
        <el-button type="primary" :disabled="locked || !result" @click="open()">新增备忘</el-button>
      </PayrollScope>
    </template>
    <template #feedback>
      <div class="memo-tools">
        <div v-if="company" class="memo-row">
          <el-radio-group v-model="status" aria-label="跟进状态" :disabled="locked" @change="find">
            <el-radio-button value="pending">待跟进</el-radio-button>
            <el-radio-button value="done">已完成</el-radio-button>
            <el-radio-button value="all">全部</el-radio-button>
          </el-radio-group>
          <el-checkbox v-if="status !== 'done'" v-model="includePrevious" :disabled="locked" @change="find">含往月未完成</el-checkbox>
          <el-input v-model="search" class="keyword" clearable :maxlength="80" :disabled="locked" placeholder="搜索事项或说明" aria-label="搜索事项或说明" @clear="find" @keyup.enter="find" />
          <el-button :disabled="locked || reading" @click="find">查询</el-button>
        </div>
        <p>仅本人可见。备忘不参与算薪。</p>
        <p v-if="feedback" class="saved" role="status">{{ feedback }}</p>
        <el-alert v-if="error || failure" type="error" :closable="false" :title="error || failure">
          <el-button link type="primary" :disabled="locked" @click="refreshAccess">重新读取</el-button>
        </el-alert>
      </div>
    </template>
    <template #desktop-list>
      <el-table v-if="result" :data="result.items" row-key="id" :empty-text="empty">
        <el-table-column prop="month" label="归属月" width="104" />
        <el-table-column label="事项" min-width="212">
          <template #default="{ row }"><strong>{{ row.title }}</strong><span v-if="row.note" class="memo-note">{{ row.note }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="96"><template #default="{ row }">
          <el-tag :type="row.done ? 'success' : 'warning'">{{ row.done ? '已完成' : '待跟进' }}</el-tag>
        </template></el-table-column>
        <el-table-column label="更新时间" width="184"><template #default="{ row }">{{ stamp(row.updatedAt) }}</template></el-table-column>
        <el-table-column label="操作" width="166" fixed="right"><template #default="{ row }">
          <el-button link type="primary" :disabled="locked" @click="open(row as PayrollMemo)">编辑</el-button>
          <el-button link type="primary" :disabled="locked" @click="save(row as PayrollMemo, true)">{{ row.done ? '重新跟进' : '标为完成' }}</el-button>
        </template></el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <MobileResultCard v-for="row in result?.items" :key="row.id">
        <template #title>{{ row.title }}</template>
        <template #status><el-tag :type="row.done ? 'success' : 'warning'">{{ row.done ? '已完成' : '待跟进' }}</el-tag></template>
        <div>{{ row.month }} · {{ stamp(row.updatedAt) }} 更新</div>
        <span v-if="row.note" class="memo-note">{{ row.note }}</span>
        <template #actions>
          <el-button link type="primary" :disabled="locked" @click="open(row)">编辑</el-button>
          <el-button link type="primary" :disabled="locked" @click="save(row, true)">{{ row.done ? '重新跟进' : '标为完成' }}</el-button>
        </template>
      </MobileResultCard>
      <el-empty v-if="result && !result.total" :description="empty" />
    </template>
    <template #pagination>
      <ListPagination v-if="result?.total" v-model:current-page="page" v-model:page-size="pageSize" :total="result.total" :disabled="locked" @change="list" />
    </template>
    <template #detail>
      <BusinessDetailDrawer v-if="draft" :model-value="true" :title="draft.version ? '编辑备忘' : '新增备忘'"
        :subtitle="company + ' · ' + draft.month + ' · 仅本人可见'" :saving="saving" :before-close="close"
        @update:model-value="draft = original = undefined">
        <el-form label-position="top" :disabled="saving" @submit.prevent="save(draft)">
          <el-form-item label="事项" required :error="titleError">
            <el-input v-model="draft.title" placeholder="例如，跟进季度奖凭据" :maxlength="80" show-word-limit @input="titleError = ''" />
          </el-form-item>
          <el-form-item label="说明">
            <el-input v-model="draft.note" type="textarea" placeholder="填写补充说明" :rows="6" :maxlength="1200" show-word-limit />
          </el-form-item>
          <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" />
        </el-form>
        <template #footer>
          <el-button :disabled="saving" @click="close()">取消</el-button>
          <el-button type="primary" :loading="saving" @click="save(draft)">保存备忘</el-button>
        </template>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>
<style scoped>
.memo-tools { padding: 14px 16px; }
.memo-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 16px; }
.memo-tools p { margin: 8px 0 0; font-size: 13px; color: var(--el-text-color-secondary); }
.memo-tools .saved { color: var(--el-color-success-dark-2); }
.keyword { width: 218px; }
.memo-note { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow-wrap: anywhere; color: var(--el-text-color-secondary); }
@media (max-width: 768px) {
  .memo-row { gap: 6px 10px; }
  .keyword { width: calc(100% - 80px); }
}
</style>
