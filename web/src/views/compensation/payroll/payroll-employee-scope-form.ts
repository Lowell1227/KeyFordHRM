import type { PayrollRuleConfig, PayrollScopeCandidate } from '@/types/payroll.types';

export function isInPayrollScope(person: PayrollScopeCandidate, scope: PayrollRuleConfig['employeeScope']) {
  return !!scope && (scope.employeeIds.includes(person.id) || Boolean(
    person.affiliationCompanyIds?.some(id => scope.affiliationCompanyIds?.includes(id)) && !scope.excludedEmployeeIds?.includes(person.id),
  ));
}

export function employeeScopeErrors(scope: PayrollRuleConfig['employeeScope'], available: string[]): Record<string, string> {
  const errors: Record<string, string> = {};
  const ids = scope?.employeeIds ?? [];
  const companies = scope?.affiliationCompanyIds ?? [];
  const exceptions = scope?.excludedEmployeeIds ?? [];
  if (!ids.length && !companies.length) {
    errors.employeeIds = '请先按员工档案纳入本公司人员，或设置发薪范围与例外';
  } else if (ids.length > 1000 || new Set(ids).size !== ids.length || ids.some(id => !available.includes(id))) {
    errors.employeeIds = '单独纳入的员工须有本月有效任职，最多1000人且不能重复';
  }
  if (companies.length > 100 || new Set(companies).size !== companies.length) errors.affiliationCompanyIds = '最多选择100家不重复的归属公司';
  if (exceptions.length && !companies.length || exceptions.length > 1000 || new Set(exceptions).size !== exceptions.length || exceptions.some(id => ids.includes(id))) {
    errors.excludedEmployeeIds = '排除仅适用于按归属公司纳入的员工，不能同时指定纳入和排除同一人';
  }
  if (!scope?.evidenceRef.trim() || scope.evidenceRef.trim().length > 200) errors.evidenceRef = '请填写不超过200字的发薪范围依据';
  return errors;
}
