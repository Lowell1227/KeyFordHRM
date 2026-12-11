import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router';
import { useAuthStore } from '@/stores/auth.store';
import { payrollError } from '@/api/payroll.api';
import { payrollMonthlyApi } from '@/api/payroll-monthly.api';
import { usePayrollScope } from './usePayrollScope';
import { monthlyCapabilities } from './payroll-monthly-presentation';
import { isWorkspaceStage, preferredWorkspaceStage, type WorkspaceCompany, type WorkspaceStage } from './payroll-workspace';

export function usePayrollWorkspace() {
  const auth = useAuthStore(), route = useRoute(), router = useRouter();
  const scope = usePayrollScope(monthlyCapabilities);
  const { month } = scope;
  const access = computed(() => auth.user?.payrollAccess);
  const subjects = computed(() => access.value?.enabled
    ? access.value.subjects.filter(subject => monthlyCapabilities.some(capability => subject.capabilities.includes(capability))) : []);
  const companyFilter = ref(typeof route.query.subjectId === 'string' ? route.query.subjectId : '');
  const stage = ref<WorkspaceStage>(isWorkspaceStage(route.query.stage) ? route.query.stage : 'prepare');
  const rows = ref<WorkspaceCompany[]>([]), busy = ref(false), refreshing = ref(true), authorizing = ref(false), refreshKey = ref(0);
  const queryError = computed(() => route.query.subjectId !== undefined && (typeof route.query.subjectId !== 'string' || !route.query.subjectId)
    ? '发薪公司参数不明确，请重新选择公司'
    : route.query.month !== undefined && (typeof route.query.month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(route.query.month))
      ? '工资月份格式无效，请重新选择月份' : '');
  const filterError = computed(() => access.value && companyFilter.value && !subjects.value.some(subject => subject.id === companyFilter.value)
    ? '当前账号没有所选发薪公司的薪酬授权，请选择已授权公司' : '');
  const error = computed(() => scope.error.value || queryError.value || filterError.value
    || (!access.value?.enabled && !scope.loading.value && !refreshing.value && !authorizing.value ? '当前账号没有可办理的薪酬授权，请重新核对' : ''));
  const visibleSubjects = computed(() => error.value || authorizing.value ? [] : subjects.value.filter(subject => !companyFilter.value || subject.id === companyFilter.value));
  const loading = computed(() => scope.loading.value || busy.value || refreshing.value || authorizing.value);
  const suspended = computed(() => scope.loading.value || refreshing.value || authorizing.value || !!error.value);
  let sequence = 0, disposed = false, syncingRoute = false, flight: Promise<void> | undefined;
  function clear() { sequence++; rows.value = []; busy.value = false; }
  const range = [month, companyFilter, subjects, access, error, authorizing, () => auth.token, () => auth.user?.id] as const;
  watch(range, clear, { flush: 'sync' });
  watch(range, () => { if (!refreshing.value && !authorizing.value) void load(); });
  watch(() => auth.payrollAccessSequence, () => { authorizing.value = true; clear(); }, { flush: 'sync' });
  watch(access, value => {
    authorizing.value = false;
    if (value?.enabled) scope.error.value = '';
  }, { flush: 'sync' });
  onScopeDispose(() => { disposed = true; clear(); });
  watch([() => route.query.subjectId, () => route.query.stage, () => route.query.month], ([company, step, period]) => {
    syncingRoute = true;
    companyFilter.value = typeof company === 'string' ? company : '';
    if (isWorkspaceStage(step)) stage.value = step;
    if (typeof period === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) month.value = period;
    syncingRoute = false;
  }, { flush: 'sync' });
  watch([companyFilter, month, stage], ([company, period, step]) => {
    if (disposed || syncingRoute || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) return;
    const query: LocationQueryRaw = { ...route.query, month: period, stage: step };
    if (company) query.subjectId = company; else delete query.subjectId;
    if (query.month !== route.query.month || query.stage !== route.query.stage || query.subjectId !== route.query.subjectId)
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
          await load();
        }
      } finally { refreshing.value = false; flight = undefined; }
    })();
    return flight;
  }
  function selectStage(value: WorkspaceStage) { if (isWorkspaceStage(value)) stage.value = value; }
  onMounted(refresh);
  return { access, subjects, month, companyFilter, stage, rows, busy, refreshing, authorizing, loading, suspended, refreshKey,
    visibleSubjects, error, refresh, selectStage };
}
