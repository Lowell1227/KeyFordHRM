import http from './http';

export const planScopes = { company: '公司', department: '部门', position: '岗位', employee: '员工' };
export type SpecialScope = keyof typeof planScopes;
export interface SpecialTarget { id: string; label: string }
export interface PlanRange { subjectId: string; month: string }
interface PlanRef { id: string; version: number }
export interface PlanWindow extends PlanRef {
  scope: SpecialScope; targetId: string; startsOn: string; endsOn: string | null;
}
export interface PlanDraft extends PlanWindow { name: string; note: string }
export interface SpecialPlan extends PlanDraft {
  targetLabel: string; status: 'draft' | 'void'; updatedAt: string; operator?: string;
}
export interface PlanPreview {
  covered: number; conflicts: number; pending: number; missing: number;
  days: Array<{ date: string; covered: number; conflicts: number; names: string[] }>;
}
const path = '/payroll/special-plans';
const options = { skipErrorMessage: true, timeout: 40000 };
export const specialPlansApi = {
  list: (params: PlanRange & { page: number; pageSize: number }) =>
    http.get<never, { total: number; items: SpecialPlan[] }>(path, { params, ...options }),
  targets: (params: PlanRange & { scope: SpecialScope; keyword: string }) =>
    http.get<never, { total: number; items: SpecialTarget[] }>(path + '/targets', { params, ...options }),
  preview: (data: PlanRange & PlanWindow) => http.post<never, PlanPreview>(path + '/preview', data, options),
  save: (data: PlanRange & PlanDraft) => http.post<never, PlanRef>(path + '/save', data, options),
  voidDraft: (data: PlanRange & PlanRef) => http.post<never, PlanRef>(path + '/void', data, options),
};
