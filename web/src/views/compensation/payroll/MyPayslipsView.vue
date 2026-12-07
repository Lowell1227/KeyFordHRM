<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { isAxiosError } from 'axios';
import BusinessDetailDrawer from '@/components/common/business-list/BusinessDetailDrawer.vue';
import BusinessListPage from '@/components/common/business-list/BusinessListPage.vue';
import ListPagination from '@/components/common/ListPagination.vue';
import MobileResultCard from '@/components/common/MobileResultCard.vue';
import { myPayslipsApi } from '@/api/my-payslips.api';
import { useAuthStore } from '@/stores/auth.store';
import type { PayslipDetail, PayslipSummary } from '@/types/payslip.types';
import { itemLabels } from './payroll-state';
import { payrollTime } from './payroll-workflow-presentation';

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const formalSession = computed(() => auth.user?.loginMode === 'formal');
const selectedId = computed(() => typeof route.params.id === 'string' ? route.params.id : '');
const rows = ref<PayslipSummary[]>([]);
const detail = ref<PayslipDetail>();
const detailElement = ref<HTMLElement>();
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const listLoading = ref(false);
const detailLoading = ref(false);
const listError = ref('');
const detailError = ref('');
const receiptError = ref(false);
let openedFromList = false;
let listRequest: AbortController | undefined;
let detailRequest: AbortController | undefined;
const sending = new Map<string, AbortController>();
const viewedInSession = new Map<string, string>();
const unavailable = '该工资条无法查看。';
const paymentLabels: Record<PayslipSummary['paymentStatus'], string> = {
  pending: '待发放',
  paid: '已发放',
  cancelled: '已撤销发放',
};
const netLabels: Record<PayslipSummary['paymentStatus'], string> = {
  pending: '预计实发金额',
  paid: '实际发放金额',
  cancelled: '原核定实发金额',
};
const correctionNetLabels: Record<PayslipSummary['paymentStatus'], string> = {
  pending: '预计补差实发金额',
  paid: '实际补差金额',
  cancelled: '原核定补差实发金额',
};
const deductions = [
  { key: 'socialInsurance', label: '个人社保' },
  { key: 'housingFund', label: '个人公积金' },
  { key: 'incomeTax', label: '个人所得税' },
] as const;
const attendanceFields = [
  { key: 'monthUnits', label: '全月应计薪单位' },
  { key: 'employmentUnits', label: '在职计薪单位' },
  { key: 'absenceHours', label: '扣减涉及小时' },
  { key: 'overtimeHours', label: '计费加班小时' },
] as const;

function currentSession() {
  const token = auth.token;
  const userId = auth.user?.id;
  return () => Boolean(formalSession.value && token && userId && auth.token === token && auth.user?.id === userId);
}

function withReceipt<T extends PayslipSummary>(slip: T): T {
  const viewedAt = viewedInSession.get(slip.id);
  return viewedAt && !slip.viewedAt ? { ...slip, viewedAt } : slip;
}

function isUnavailable(cause: unknown) {
  const status = isAxiosError(cause) ? cause.response?.status : undefined;
  return status === 403 || status === 404;
}

async function loadList() {
  listRequest?.abort();
  const isCurrentSession = currentSession();
  rows.value = [];
  listError.value = '';
  listLoading.value = false;
  if (!isCurrentSession()) return;

  const request = listRequest = new AbortController();
  const isCurrent = () => !request.signal.aborted && isCurrentSession();
  listLoading.value = true;
  try {
    const result = await myPayslipsApi.list(page.value, pageSize, request.signal);
    if (!isCurrent()) return;
    rows.value = result.items.map(withReceipt);
    total.value = result.total;
  } catch {
    if (isCurrent()) listError.value = '工资条列表暂时无法读取，请重试。';
  } finally {
    if (isCurrent()) listLoading.value = false;
  }
}

async function loadDetail() {
  detailRequest?.abort();
  detail.value = undefined;
  detailError.value = '';
  receiptError.value = false;
  detailLoading.value = false;
  const id = selectedId.value;
  const isCurrentSession = currentSession();
  if (!id || !isCurrentSession()) return;

  const request = detailRequest = new AbortController();
  const isCurrent = () => !request.signal.aborted && isCurrentSession() && selectedId.value === id;
  detailLoading.value = true;
  try {
    const slip = await myPayslipsApi.detail(id, request.signal);
    if (!isCurrent()) return;
    if (slip.id !== id) {
      detailError.value = unavailable;
      return;
    }
    detail.value = withReceipt(slip);
  } catch (cause) {
    if (!isCurrent()) return;
    detailError.value = isUnavailable(cause)
      ? unavailable
      : '工资条详情暂时无法读取，请重试。';
  } finally {
    if (isCurrent()) detailLoading.value = false;
  }
}

async function recordView() {
  const slip = detail.value;
  const isCurrentSession = currentSession();
  if (!slip || slip.viewedAt || slip.id !== selectedId.value || !detailElement.value?.isConnected
    || sending.has(slip.id) || !isCurrentSession()) return;

  const request = new AbortController();
  sending.set(slip.id, request);
  receiptError.value = false;
  try {
    const { viewedAt } = await myPayslipsApi.view(slip.id, request.signal);
    if (!isCurrentSession() || request.signal.aborted) return;
    viewedInSession.set(slip.id, viewedAt);
    if (detail.value?.id === slip.id) detail.value = withReceipt(detail.value);
    rows.value = rows.value.map(row => row.id === slip.id ? withReceipt(row) : row);
  } catch (cause) {
    if (!isCurrentSession() || request.signal.aborted) return;
    if (isUnavailable(cause)) {
      if (selectedId.value === slip.id) {
        detailRequest?.abort();
        detailLoading.value = false;
        detail.value = undefined;
        detailError.value = unavailable;
      }
      void loadList();
    } else if (detail.value?.id === slip.id) {
      receiptError.value = true;
    }
  } finally {
    if (sending.get(slip.id) === request) sending.delete(slip.id);
  }
}

function clearSessionReceipts() {
  for (const request of sending.values()) request.abort();
  sending.clear();
  viewedInSession.clear();
}

watch([() => auth.token, () => auth.user?.id, () => auth.user?.loginMode], () => {
  clearSessionReceipts();
  page.value = 1;
  total.value = 0;
  void loadList();
  void loadDetail();
}, { immediate: true });
watch(selectedId, id => {
  if (!id) openedFromList = false;
  void loadDetail();
});

// A list read never creates a receipt. Wait for the selected detail to enter the drawer DOM.
watch([detail, detailElement], () => {
  if (!receiptError.value) void recordView();
}, { flush: 'post' });

onBeforeUnmount(() => {
  listRequest?.abort();
  detailRequest?.abort();
  clearSessionReceipts();
});

function openDetail(id: string) {
  if (!formalSession.value) return;
  openedFromList = true;
  void router.push({ name: 'MyPayslips', params: { id } });
}

function closeDetail() {
  if (openedFromList) router.back();
  else void router.replace({ name: 'MyPayslips', params: { id: '' } });
}
</script>

<template>
  <p v-if="!formalSession" role="status">请使用正式登录查看本人已发布工资条。</p>
  <BusinessListPage v-else variant="record" :loading="listLoading">
    <template #summary>工资条发布后会在这里显示。</template>
    <template #feedback>
      <div v-if="listError" class="payslip-alert" role="alert">
        <span>{{ listError }}</span><el-button size="small" @click="loadList">重试</el-button>
      </div>
    </template>
    <template #desktop-list>
      <el-table v-loading="listLoading" :data="rows" row-key="id" height="100%" :empty-text="listError ? '工资条读取失败' : '暂无已发布工资条'">
        <el-table-column prop="month" label="工资归属月" min-width="120" />
        <el-table-column prop="subjectName" label="发薪主体" min-width="160" />
        <el-table-column label="类型" min-width="94"><template #default="{ row }">{{ row.isCorrection ? '工资补差' : '工资条' }}</template></el-table-column>
        <el-table-column label="版本" width="85"><template #default="{ row }">V{{ row.version }}</template></el-table-column>
        <el-table-column label="发放状态" min-width="128">
          <template #default="{ row }">{{ paymentLabels[(row as PayslipSummary).paymentStatus] }}</template>
        </el-table-column>
        <el-table-column label="发布时间" min-width="160">
          <template #default="{ row }">{{ payrollTime(row.publishedAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }"><el-button link type="primary" @click="openDetail(row.id)">查看工资条</el-button></template>
        </el-table-column>
      </el-table>
    </template>
    <template #mobile-list>
      <div v-loading="listLoading" class="payslip-mobile-list">
        <el-empty v-if="!listLoading && !listError && !rows.length" description="暂无已发布工资条" />
        <MobileResultCard v-for="row in rows" :key="row.id">
          <template #title>{{ row.month }} {{ row.isCorrection ? '工资补差' : '工资条' }} · V{{ row.version }}</template>
          <template #status><el-tag size="small">{{ paymentLabels[row.paymentStatus] }}</el-tag></template>
          <span>{{ row.subjectName }}</span>
          <span>发布于 {{ payrollTime(row.publishedAt) }}</span>
          <template #actions><el-button link type="primary" @click="openDetail(row.id)">查看工资条</el-button></template>
        </MobileResultCard>
      </div>
    </template>
    <template #pagination>
      <ListPagination v-model:current-page="page" :page-size="pageSize" :show-page-size="false" :total="total" :disabled="listLoading" @change="loadList" />
    </template>
    <template #detail>
      <BusinessDetailDrawer :model-value="!!selectedId" title="工资条详情" :loading="detailLoading" @update:model-value="value => { if (!value) closeDetail(); }">
        <div v-if="detailError" class="payslip-alert" role="alert">
          <span>{{ detailError }}</span><el-button v-if="detailError !== unavailable" size="small" @click="loadDetail">重试</el-button>
        </div>
        <section v-if="detail" :key="detail.id" ref="detailElement" class="payslip-detail" aria-label="工资条明细">
          <header>
            <div><h2>{{ detail.month }} {{ detail.isCorrection ? '工资补差' : '工资条' }} · V{{ detail.version }}</h2><p>{{ detail.subjectName }}</p></div>
            <el-tag :type="detail.paymentStatus === 'paid' ? 'success' : detail.paymentStatus === 'cancelled' ? 'info' : 'warning'">{{ paymentLabels[detail.paymentStatus] }}</el-tag>
          </header>
          <dl class="payslip-dates">
            <div><dt>发布时间</dt><dd>{{ payrollTime(detail.publishedAt) }}</dd></div>
            <div v-if="detail.paymentStatus === 'pending'"><dt>预计发放日</dt><dd>{{ detail.plannedPayDate.slice(0, 10) }}</dd></div>
            <div v-else-if="detail.paymentStatus === 'paid'"><dt>实际发放日</dt><dd>{{ detail.paidDate?.slice(0, 10) ?? '待核对' }}</dd></div>
          </dl>
          <h3>税前工资</h3>
          <dl class="payslip-amounts">
            <div v-for="(line, index) in detail.lines" :key="index">
              <dt>{{ itemLabels[line.code] ?? '工资项目' }} <small v-if="line.attributionMonth && line.attributionMonth !== detail.month">{{ line.attributionMonth }} 归属</small></dt>
              <dd>{{ line.amount }} 元</dd>
            </div>
            <div class="payslip-total"><dt>税前应发合计</dt><dd>{{ detail.gross }} 元</dd></div>
          </dl>
          <details v-if="detail.attendance?.length" class="payslip-attendance">
            <summary>考勤折算</summary>
            <section v-for="record in detail.attendance" :key="record.month">
              <h4>{{ record.month }}</h4>
              <dl class="payslip-amounts">
                <div v-for="field in attendanceFields" :key="field.key">
                  <dt>{{ field.label }}</dt><dd>{{ record[field.key] ?? '未记录' }}</dd>
                </div>
              </dl>
            </section>
          </details>
          <h3>个人扣缴</h3>
          <dl class="payslip-amounts">
            <div v-for="field in deductions" :key="field.key"><dt>{{ field.label }}</dt><dd>{{ detail[field.key] }} 元</dd></div>
            <div class="payslip-total">
              <dt>{{ (detail.isCorrection ? correctionNetLabels : netLabels)[detail.paymentStatus] }}</dt><dd>{{ detail.net }} 元</dd>
            </div>
          </dl>
          <div v-if="receiptError" class="payslip-alert" role="status">
            <span>工资条已打开，查看时间暂未记录</span>
            <el-button size="small" @click="recordView">重试记录查看时间</el-button>
          </div>
        </section>
      </BusinessDetailDrawer>
    </template>
  </BusinessListPage>
</template>

<style scoped>
.payslip-mobile-list { display: grid; gap: 10px; }
.payslip-alert { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; padding: 10px 14px; background: var(--el-fill-color-light); }
.payslip-detail { min-width: 0; overflow-wrap: anywhere; }
.payslip-detail header { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.payslip-detail h2 { margin: 0; font-size: 17px; }
.payslip-detail h3 { margin: 20px 0 8px; font-size: 14px; }
.payslip-detail p { margin: 5px 0 0; }
.payslip-detail p, .payslip-detail small { color: var(--el-text-color-secondary); }
.payslip-dates { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; margin: 16px 0 0; }
.payslip-dates dt { font-size: 13px; color: var(--el-text-color-secondary); }
.payslip-amounts { margin: 0; border-top: 1px solid var(--el-border-color-lighter); }
.payslip-amounts > div { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--el-border-color-lighter); }
.payslip-detail dd { font-variant-numeric: tabular-nums; }
.payslip-dates dd { margin: 4px 0 0; }
.payslip-amounts dd { margin: 0; text-align: right; }
.payslip-total { font-weight: 600; }
.payslip-attendance { margin: 12px 0 0; font-size: 13px; }
.payslip-attendance summary { cursor: pointer; }
.payslip-attendance h4 { margin: 10px 0 6px; font-size: 13px; }
.payslip-detail .payslip-alert { margin-top: 16px; }
@media (max-width: 768px) {
  .payslip-mobile-list .el-button, .payslip-alert .el-button { min-height: 44px; }
}
</style>
