import { computed, onScopeDispose, ref, toValue, watch, type MaybeRefOrGetter } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { payrollError } from '@/api/payroll.api';
import { useAuthStore } from '@/stores/auth.store';
import type { PayrollAccess, PayrollCapability } from '@/types/payroll.types';
import { payrollBusinessMonth, subjectCapabilities } from './payroll-state';

const unavailableLinkedCompany = '当前账号没有链接所选公司的办理权限，请重新选择发薪公司';
const unavailableScope = '当前账号没有该页面的薪酬主体授权';

export function usePayrollScope(required: MaybeRefOrGetter<PayrollCapability[]>, options: { syncQuery?: boolean; persistQuery?: boolean; strictRequestedSubject?: MaybeRefOrGetter<boolean> } = {}) {
  const auth = useAuthStore();
  const route = useRoute();
  const router = options.persistQuery ? useRouter() : undefined;
  const access = ref<PayrollAccess>();
  const routedScope = options.syncQuery || options.persistQuery;
  const subjectId = ref(!routedScope && typeof route.query.subjectId === 'string' ? route.query.subjectId : '');
  const month = ref(typeof route.query.month === 'string' && /^\d{4}-\d{2}$/.test(route.query.month) ? route.query.month : payrollBusinessMonth());
  const error = ref('');
  const loading = ref(false);
  const strictRequestedSubject = () => !!toValue(options.strictRequestedSubject);
  let sequence = 0, disposed = false;
  watch([() => auth.token, () => auth.user?.id], () => {
    sequence++; access.value = undefined; subjectId.value = ''; error.value = ''; loading.value = false;
  }, { flush: 'sync' });
  onScopeDispose(() => { disposed = true; sequence++; loading.value = false; });
  const subjects = computed(() => access.value?.enabled ? access.value.subjects.filter(subject => toValue(required).some(cap => subject.capabilities.includes(cap))) : []);
  const capabilities = computed(() => subjectCapabilities(access.value, subjectId.value));
  const has = (capability: PayrollCapability) => capabilities.value.includes(capability);
  const isAvailable = (subject: unknown): subject is string =>
    typeof subject === 'string' && subjects.value.some(row => row.id === subject);
  function applyLinkedCompany(requested: unknown) {
    const allowed = isAvailable(requested);
    subjectId.value = allowed ? requested : '';
    if (!allowed && access.value) error.value = strictRequestedSubject() ? unavailableScope : unavailableLinkedCompany;
    else if (allowed && error.value === unavailableLinkedCompany) error.value = '';
  }
  watch(subjectId, subject => {
    if (isAvailable(subject) && error.value === unavailableLinkedCompany) error.value = '';
  }, { flush: 'sync' });
  watch([subjectId, month], ([subject, period]) => {
    if (strictRequestedSubject() && (subject !== route.query.subjectId || period !== route.query.month)) return;
    if (!router || !route.path.startsWith('/payroll/') || !isAvailable(subject)
      || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period) || route.query.subjectId === subject && route.query.month === period) return;
    void router.replace({ path: route.path, query: { ...route.query, subjectId: subject, month: period } });
  });
  watch([() => route.query.subjectId, () => route.query.month], ([subject, period], [oldSubject]) => {
    if (strictRequestedSubject()) { sequence++; access.value = undefined; subjectId.value = ''; error.value = ''; loading.value = false; return; }
    if (!options.syncQuery || !route.path.startsWith('/payroll/')) return;
    if (subject !== oldSubject) {
      if (subject !== undefined) applyLinkedCompany(subject);
      else if (access.value && !isAvailable(subjectId.value)) {
        subjectId.value = subjects.value[0]?.id ?? '';
        if (!subjectId.value) error.value = unavailableScope;
      }
    }
    if (typeof period === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(period)) month.value = period;
  }, { flush: 'sync' });
  async function refreshAccess() {
    const request = ++sequence, token = auth.token, userId = auth.user?.id;
    const current = () => !disposed && request === sequence && token === auth.token && userId === auth.user?.id;
    loading.value = true;
    error.value = '';
    if (strictRequestedSubject()) { access.value = undefined; subjectId.value = ''; }
    try {
      const value = await auth.refreshPayrollAccess();
      if (!current()) return;
      access.value = value;
      const requested = route.query.subjectId;
      if (strictRequestedSubject() || routedScope && requested !== undefined) applyLinkedCompany(requested);
      else if (!isAvailable(subjectId.value)) subjectId.value = subjects.value[0]?.id ?? '';
      if (!subjectId.value && !error.value) error.value = unavailableScope;
    } catch (cause) {
      if (!current() || (cause as { name?: string } | null)?.name === 'PayrollAccessSupersededError') return;
      const message = await payrollError(cause);
      if (!current()) return;
      access.value = undefined;
      subjectId.value = '';
      error.value = message;
    } finally { if (current()) loading.value = false; }
  }
  return { access, subjects, subjectId, month, capabilities, has, error, loading, refreshAccess };
}
