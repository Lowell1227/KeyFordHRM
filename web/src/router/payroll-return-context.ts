import type { Router } from 'vue-router';
import type { PayrollAccess } from '@/types/payroll.types';
import { companySelectionAllowed, companySelectionQuery, parseCompanySelection } from '../views/compensation/payroll/payroll-company-selection';

export interface PayrollReturnSession { userId: string | null; expiresAt: number | null; access?: PayrollAccess }
export interface PayrollReturnTarget { path: '/payroll/monthly'; query: Record<string, string> }
type ReturnRoute = { path: string; query: Record<string, unknown> };
type ReturnStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storageKey = 'kayford.payroll.monthlyReturn.v1';
const monthlyCapabilities = ['attendance_edit', 'attendance_seal', 'payroll_view', 'payroll_edit', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle', 'payroll_parameter_review'];
const stages = ['prepare', 'calculate', 'check', 'approve', 'finish'];
function browserStorage(): ReturnStorage | undefined { try { return globalThis.sessionStorage; } catch { return undefined; } }
function hasSession(session: PayrollReturnSession) { return !!session.userId && typeof session.expiresAt === 'number' && Number.isFinite(session.expiresAt) && session.expiresAt > Date.now(); }
function allowedSubjects(session: PayrollReturnSession) {
  return session.access?.enabled ? session.access.subjects.filter(subject => monthlyCapabilities.some(cap => subject.capabilities.includes(cap))) : [];
}
export function canReturnToMonthly(session: PayrollReturnSession) { return hasSession(session) && allowedSubjects(session).length > 0; }
function monthlyPath(path: string) { return path === '/payroll/monthly' || /^\/payroll\/monthly\/batches\/[^/]+\/people\/[^/]+$/.test(path); }
function normalize(query: Record<string, unknown>): Record<string, string> | null {
  if (typeof query.month !== 'string' || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(query.month)) return null;
  const companies = companySelectionQuery(parseCompanySelection(query));
  if (!companies) return null;
  const result: Record<string, string> = { month: query.month, ...companies };
  const validators: Record<string, (value: string) => boolean> = {
    stage: value => stages.includes(value), payrollKeyword: value => value.length <= 100,
    payrollPage: value => /^[1-9]\d{0,5}$/.test(value), payrollIssues: value => value === '1',
  };
  for (const [key, valid] of Object.entries(validators)) {
    if (query[key] === undefined) continue;
    if (typeof query[key] !== 'string' || !valid(query[key])) return null;
    if (query[key]) result[key] = query[key];
  }
  return result;
}
export function clearMonthlyReturn(storage = browserStorage()) { try { storage?.removeItem(storageKey); } catch { /* Browser storage can be disabled. */ } }
export function rememberMonthlyReturn(session: PayrollReturnSession, route: ReturnRoute, storage = browserStorage()) {
  if (!hasSession(session)) { clearMonthlyReturn(storage); return; }
  if (!monthlyPath(route.path) || !allowedSubjects(session).length) return;
  const query = normalize(route.query);
  if (!query || !companySelectionAllowed(parseCompanySelection(query), allowedSubjects(session).map(subject => subject.id))) { clearMonthlyReturn(storage); return; }
  try { storage?.setItem(storageKey, JSON.stringify({ userId: session.userId, expiresAt: session.expiresAt, query })); } catch { /* The monthly entry remains available without remembering filters. */ }
}
export function monthlyReturnTarget(session: PayrollReturnSession, storage = browserStorage()): PayrollReturnTarget | null {
  if (!hasSession(session)) { clearMonthlyReturn(storage); return null; }
  try {
    const raw = storage?.getItem(storageKey);
    if (!raw || raw.length > 2048) return null;
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
    const value = saved as Record<string, unknown>;
    if (value.userId !== session.userId || value.expiresAt !== session.expiresAt) { clearMonthlyReturn(storage); return null; }
    if (!value.query || typeof value.query !== 'object' || Array.isArray(value.query)) return null;
    const query = normalize(value.query as Record<string, unknown>), subjects = allowedSubjects(session);
    if (!query || !subjects.length || !companySelectionAllowed(parseCompanySelection(query), subjects.map(subject => subject.id))) { clearMonthlyReturn(storage); return null; }
    return { path: '/payroll/monthly', query };
  } catch { return null; }
}
export function trackMonthlyReturn(router: Pick<Router, 'afterEach'>, session: () => PayrollReturnSession, storage = browserStorage()) {
  return router.afterEach((to, from, failure) => {
    if (failure) return;
    const current = session();
    if (to.path === '/login' || !hasSession(current)) { clearMonthlyReturn(storage); return; }
    if (monthlyPath(to.path)) rememberMonthlyReturn(current, to, storage);
    else if (to.path.startsWith('/payroll/') && monthlyPath(from.path)) rememberMonthlyReturn(current, from, storage);
  });
}
