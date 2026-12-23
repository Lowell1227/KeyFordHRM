import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import type { PayrollCompanyInfo } from '@/types/payroll-monthly.types';
import { usePayrollScope } from './usePayrollScope';
import { monthlyCapabilities } from './payroll-monthly-presentation';
import { isWorkspaceStage, preferredWorkspaceStage, type WorkspaceCompany, type WorkspaceStage } from './payroll-workspace';
import { companySelectionAllowed, companySelectionFromIds, companySelectionQuery, parseCompanySelection, rememberCompanySelection, replayCompanySelection, type PayrollCompanySelection, type PayrollCompanySelectionHistory } from './payroll-company-selection';

export function usePayrollWorkspace() {
  const auth = useAuthStore(), route = useRoute(), router = useRouter();
  const scope = usePayrollScope(monthlyCapabilities);
  const { month } = scope;
  const access = computed(() => auth.user?.payrollAccess);
  const authorized = computed(() => access.value?.enabled
    ? access.value.subjects.filter(subject => monthlyCapabilities.some(capability => subject.capabilities.includes(capability))) : []);
  const directory = ref<PayrollCompanyInfo[]>([]);
  const directoryLoading = ref(true), directoryError = ref('');
  const companyOptions = computed(() => {
    const summaries = new Map(directory.value.map(row => [row.id, row]));
    return authorized.value.flatMap(subject => {
      const entry = summaries.get(subject.id);
      return entry ? [{ ...subject, ...entry }] : [];
    }).sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.name.localeCompare(b.name, 'zh-CN'));
  });
  const subjects = computed(() => companyOptions.value.filter(company => company.selectable));
  const removedSelection = ref(false);
  const selection = ref<PayrollCompanySelection>(parseCompanySelection(route.query));
  const selectionHistory = ref<PayrollCompanySelectionHistory>({ past: [], future: [] });
  function clearSelectionHistory() { selectionHistory.value = { past: [], future: [] }; }
  function setSelection(value: PayrollCompanySelection) {
    if (JSON.stringify(value) !== JSON.stringify(selection.value)) selection.value = value;
  }
  const selectedCompanyIds = computed({
    get: () => selection.value.kind === 'all' ? subjects.value.map(subject => subject.id) : selection.value.kind === 'selected' ? selection.value.ids : [],
    set: (ids: string[]) => {
      removedSelection.value = false;
      const next = companySelectionFromIds(ids);
      if (next.kind === 'selected') selectionHistory.value = rememberCompanySelection(selectionHistory.value, selectedCompanyIds.value, next.ids, subjects.value.map(subject => subject.id));
      else clearSelectionHistory();
      setSelection(next);
    },
  });
  const allCompaniesSelected = computed(() => subjects.value.length > 0 && selectedCompanyIds.value.length === subjects.value.length
    && subjects.value.every(subject => selectedCompanyIds.value.includes(subject.id)));
  const stage = ref<WorkspaceStage>(isWorkspaceStage(route.query.stage) ? route.query.stage : 'prepare');
  const rows = ref<WorkspaceCompany[]>([]), busy = ref(false), refreshing = ref(true), authorizing = ref(false), refreshKey = ref(0);
  const queryError = computed(() => selection.value.kind === 'invalid' ? selection.value.error
    : route.query.month !== undefined && (typeof route.query.month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month))
      ? '工资月份格式无效，请重新选择月份' : '');
  const filterError = computed(() => directoryLoading.value ? '' : directoryError.value || (!subjects.value.length && authorized.value.length ? '本月暂无发薪人员或工资记录' : selection.value.kind === 'selected' && !selection.value.ids.length ? (removedSelection.value ? '所选公司本月无资料或已失去授权，请重新选择' : '请选择至少一家公司')
    : access.value && !companySelectionAllowed(selection.value, subjects.value.map(subject => subject.id))
      ? '所选公司本月无资料或已失去授权，请重新选择' : ''));
  const error = computed(() => scope.error.value || queryError.value || filterError.value
    || (!access.value?.enabled && !scope.loading.value && !refreshing.value && !authorizing.value ? '当前账号没有可办理的薪酬授权，请重新核对' : ''));
  const visibleSubjects = computed(() => error.value || authorizing.value ? [] : subjects.value.filter(subject => selectedCompanyIds.value.includes(subject.id)));
  const loading = computed(() => directoryLoading.value || scope.loading.value || busy.value || refreshing.value || authorizing.value);
  const suspended = computed(() => directoryLoading.value || scope.loading.value || refreshing.value || authorizing.value || !!error.value);
  const selectionHistoryLocked = computed(() => directoryLoading.value || scope.loading.value || refreshing.value || authorizing.value || !!scope.error.value || !!directoryError.value || !access.value?.enabled || route.name === 'PayrollMonthlyEmployeeDetail');
  const undoSelection = computed(() => replayCompanySelection(selectionHistory.value, selectedCompanyIds.value, subjects.value.map(subject => subject.id), 'undo'));
  const redoSelection = computed(() => replayCompanySelection(selectionHistory.value, selectedCompanyIds.value, subjects.value.map(subject => subject.id), 'redo'));
  const canUndoCompanySelection = computed(() => !selectionHistoryLocked.value && !!undoSelection.value);
  const canRedoCompanySelection = computed(() => !selectionHistoryLocked.value && !!redoSelection.value);
  function restoreCompanySelection(direction: 'undo' | 'redo') {
    if (selectionHistoryLocked.value) return;
    const result = direction === 'undo' ? undoSelection.value : redoSelection.value;
    if (!result) return;
    selectionHistory.value = result.history;
    setSelection({ kind: 'selected', ids: result.ids });
  }
  function undoCompanySelection() { restoreCompanySelection('undo'); }
  function redoCompanySelection() { restoreCompanySelection('redo'); }
  watch([() => auth.token, () => auth.user?.id,
    () => JSON.stringify(authorized.value.map(subject => [subject.id, [...subject.capabilities].sort()]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))], clearSelectionHistory, { flush: 'sync' });
  watch(scope.error, value => { if (value) clearSelectionHistory(); }, { flush: 'sync' });
  let sequence = 0, disposed = false, syncingRoute = false, flight: Promise<void> | undefined;
  function clear() { sequence++; rows.value = []; busy.value = false; }
  // A stale request must not hold the refresh button open after switching month or user.
  function untilRangeChanges(read: Promise<void>, onCleanup: (invalidate: () => void) => void) {
    return new Promise<void>((resolve, reject) => {
      onCleanup(resolve);
      read.then(resolve, reject);
    });
  }
  let directoryFlight = Promise.resolve(), summaryFlight = Promise.resolve();
  watch([month, access, authorizing, refreshing, () => auth.token, () => auth.user?.id], ([period, grants, pending, reloading], _, onCleanup) => {
    let valid = true;

    directory.value = [];
    directoryError.value = '';
    directoryLoading.value = true;
    if (pending || reloading || !grants?.enabled || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) {
      directoryLoading.value = false;
      return;
    }
    directoryFlight = untilRangeChanges(readCompanyDirectory(period, () => valid), invalidate => {
      onCleanup(() => { valid = false; invalidate(); });
    });
  }, { immediate: true, flush: 'sync' });
  async function readCompanyDirectory(period: string, current: () => boolean) {
    try {
      const result = await payrollMonthlyApi.companies(period);
      if (!current()) return;
      const ids = new Set(result.companies.map(row => row.id));
      if (result.month !== period || !authorized.value.every(row => ids.has(row.id))) {
        directoryError.value = '公司范围已变化，请刷新授权';
        return;
      }
      directory.value = result.companies;
      if (selection.value.kind === 'selected' && selection.value.ids.length) {
        const retained = selection.value.ids.filter(id => subjects.value.some(row => row.id === id));
        if (retained.length < selection.value.ids.length) {
          setSelection({ kind: 'selected', ids: retained });
          removedSelection.value = true;
        }
      }
    } catch (cause) {
      const message = await payrollError(cause);
      if (current()) directoryError.value = message || '公司范围读取失败，请刷新';
    } finally { if (current()) directoryLoading.value = false; }
  }
  const range = [month, selectedCompanyIds, subjects, access, error, authorizing, () => auth.token, () => auth.user?.id] as const;
  watch(range, clear, { flush: 'sync' });
  watch(range, (_, __, onCleanup) => {
    if (!refreshing.value && !authorizing.value) summaryFlight = untilRangeChanges(load(), onCleanup);
  });
  watch(() => auth.payrollAccessSequence, () => { authorizing.value = true; clear(); }, { flush: 'sync' });
  watch(access, value => {
    authorizing.value = false;
    if (value?.enabled) scope.error.value = '';
  }, { flush: 'sync' });
  onScopeDispose(() => { disposed = true; clear(); });
  watch([() => route.query.subjectId, () => route.query.subjectIds, () => route.query.stage, () => route.query.month], ([_company, _companies, step, period]) => {
    syncingRoute = true;
    const incoming = parseCompanySelection(route.query);
    if (JSON.stringify(incoming) !== JSON.stringify(selection.value)) clearSelectionHistory();
    setSelection(incoming);
    if (isWorkspaceStage(step)) stage.value = step;
    if (typeof period === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) month.value = period;
    syncingRoute = false;
  }, { flush: 'sync' });
  watch([selection, month, stage], ([company, period, step]) => {
    if (disposed || syncingRoute || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) return;
    const query: LocationQueryRaw = { ...route.query, month: period, stage: step };
    const companyQuery = companySelectionQuery(company);
    if (!companyQuery) return;
    delete query.subjectId; delete query.subjectIds;
    Object.assign(query, companyQuery);
    if (query.month !== route.query.month || query.stage !== route.query.stage || query.subjectId !== route.query.subjectId || query.subjectIds !== route.query.subjectIds)
      void router.replace({ path: route.path, query });
  }, { flush: 'sync' });
  async function load() {
    if (disposed || busy.value || authorizing.value || error.value || !visibleSubjects.value.length) return;
    const request = ++sequence, period = month.value, companies = [...visibleSubjects.value];
    const current = () => !disposed && request === sequence;
    rows.value = companies.map(subject => ({ subject, state: 'loading' })); busy.value = true;
    let cursor = 0;
    async function worker() {
      while (cursor < companies.length && current()) {
        const index = cursor++, subject = companies[index]!;
        try {
          const summary = await payrollMonthlyApi.monthly(subject.id, period);
          if (!current()) return;
          if (summary.subjectId !== subject.id || summary.month !== period) throw new Error('返回的公司或工资月份不一致，请重新核对');
          rows.value[index] = { subject, state: 'ready', summary };
        } catch (cause) {
          const message = await payrollError(cause);
          if (current()) rows.value[index] = { subject, state: 'error', error: message };
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(4, companies.length) }, worker));
      if (current() && !route.query.stage) stage.value = preferredWorkspaceStage(rows.value);
    } finally { if (current()) busy.value = false; }
  }
  function refresh() {
    if (flight) return flight;
    refreshing.value = true; clear();
    flight = (async () => {
      try {
        await scope.refreshAccess(); await nextTick();
        if (!disposed) {
          refreshKey.value++;
          // Authorization is settled. Range changes may now replace a slow summary request.
          refreshing.value = false;
          await directoryFlight;
          await nextTick();
          await summaryFlight;
        }
      } finally { refreshing.value = false; flight = undefined; }
    })();
    return flight;
  }
  function selectStage(value: WorkspaceStage) { if (isWorkspaceStage(value)) stage.value = value; }
  onMounted(refresh);
  return { access, subjects, companyOptions, removedSelection, directoryLoading, month, selectedCompanyIds, allCompaniesSelected, canUndoCompanySelection, canRedoCompanySelection, undoCompanySelection, redoCompanySelection, stage, rows, busy, refreshing, authorizing, loading, suspended, refreshKey,
    visibleSubjects, error, refresh, selectStage };
}
