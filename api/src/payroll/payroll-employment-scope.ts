import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isUUID } from 'class-validator';
import { PrismaService } from '@/prisma/prisma.service';
import { approvedEmploymentSourceWhere, selectEmploymentAt } from '@/employee-archives/employment-timeline';
import { PayrollDomain, PayrollEmployeeScope, PayrollPolicyConfig } from './payroll-contracts';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { lockPayrollSubject, payrollHash, payrollMonth } from './payroll-transaction';

export type PayrollPolicyWithScope = PayrollPolicyConfig;
type Reader = Prisma.TransactionClient | PrismaService;
type Policy = Prisma.PayrollPolicyGetPayload<{}>;
type Link = { ruleId: string | null; previousParameterId: string | null; parameterVersion: number; snapshotHash: string };

export class PayrollEmploymentOverlapException extends ConflictException {
  constructor() { super('存在重叠任职，请先核对员工档案'); }
}

export function normalizePayrollEmployeeScope(value: unknown): PayrollEmployeeScope {
  const scope = value as PayrollEmployeeScope | null;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)
    || Object.keys(scope).some(key => !['employeeIds', 'evidenceRef', 'affiliationCompanyIds', 'excludedEmployeeIds'].includes(key))
    || typeof scope.evidenceRef !== 'string' || !scope.evidenceRef.trim() || scope.evidenceRef.trim().length > 200) {
    throw new BadRequestException('请明确发薪范围和不超过200字的确认依据');
  }
  function list(value: unknown, limit: number, label: string): string[] {
    if (!Array.isArray(value) || value.length > limit || value.some(id => typeof id !== 'string' || !isUUID(id))) {
      throw new BadRequestException(`${label}无效或超过${limit}项`);
    }
    const ids = value.map(id => id.toLowerCase());
    if (new Set(ids).size !== ids.length) throw new BadRequestException(`${label}不能重复`);
    return ids.sort();
  }
  const employeeIds = list(scope.employeeIds, 1000, '指定发薪人员');
  const affiliationCompanyIds = list(scope.affiliationCompanyIds === undefined ? [] : scope.affiliationCompanyIds, 100, '归属公司');
  const excludedEmployeeIds = list(scope.excludedEmployeeIds === undefined ? [] : scope.excludedEmployeeIds, 1000, '排除人员');
  if (!employeeIds.length && !affiliationCompanyIds.length) throw new BadRequestException('请至少选择一家归属公司或一名指定人员');
  if (excludedEmployeeIds.length && !affiliationCompanyIds.length || excludedEmployeeIds.some(id => employeeIds.includes(id))) {
    throw new BadRequestException('仅可对按归属公司纳入的人员设置排除，不能同时指定纳入和排除同一人');
  }
  return { employeeIds, evidenceRef: scope.evidenceRef.trim(), ...(affiliationCompanyIds.length ? { affiliationCompanyIds } : {}),
    ...(excludedEmployeeIds.length ? { excludedEmployeeIds } : {}) };
}

export function payrollScopeMatches(scope: PayrollEmployeeScope, employeeId: string, companyId: string | null) {
  return scope.employeeIds.includes(employeeId) || Boolean(companyId && scope.affiliationCompanyIds?.includes(companyId)
    && !scope.excludedEmployeeIds?.includes(employeeId));
}

export function payrollScopeSources(scopes: PayrollEmployeeScope[]): Prisma.EmploymentRecordWhereInput[] {
  const employeeIds = [...new Set(scopes.flatMap(scope => scope.employeeIds))];
  const companyIds = [...new Set(scopes.flatMap(scope => scope.affiliationCompanyIds ?? []))];
  return [...(employeeIds.length ? [{ userId: { in: employeeIds } }] : []), ...(companyIds.length ? [{ contractSubjectId: { in: companyIds } }] : [])];
}

function scopeOf(policy: Policy): PayrollEmployeeScope | undefined {
  const value = (policy.config as unknown as PayrollPolicyWithScope)?.employeeScope;
  return value === undefined ? undefined : normalizePayrollEmployeeScope(value);
}

export async function readReviewedPayrollScopePolicies(tx: Reader, subjectId?: string, domain: PayrollDomain = 'formal') {
  const policies = await tx.payrollPolicy.findMany({ where: { domain, status: 'active', ...(subjectId ? { subjectId } : {}) } });
  const releases = await tx.payrollParameterRelease.findMany({ where: { domain, kind: 'rule', status: 'approved', ...(subjectId ? { subjectId } : {}) },
    select: { ruleId: true, previousParameterId: true, parameterVersion: true, snapshotHash: true } });
  const reviewed = policies.filter(policy => {
    const approvals = releases.filter(row => row.ruleId === policy.id);
    if (!approvals.length) return false;
    if (approvals.length !== 1 || approvals[0].parameterVersion !== policy.version
      || approvals[0].snapshotHash !== payrollHash(payrollParameterDefinition('rule', policy))) throw new ConflictException('正式发薪规则与已审快照不一致，请核对版本');
    return true;
  });
  return { policies: reviewed, releases };
}

function selectedPolicies(policies: Policy[], releases: Link[], at: Date) {
  return effectivePayrollParameters(policies, releases.filter(row => row.ruleId).map(row => ({ parameterId: row.ruleId!, previousParameterId: row.previousParameterId })), at);
}

async function resolveFormalPayrollAssignments(tx: Reader, subjectId: string, month: string) {
  const { start, end } = payrollMonth(month), { policies, releases } = await readReviewedPayrollScopePolicies(tx);
  const own = policies.filter(row => row.subjectId === subjectId);
  const scoped = new Map(policies.map(row => [row.id, scopeOf(row)]));
  const subjects = [...new Set(policies.map(row => row.subjectId))].filter(id => id !== subjectId);
  const timelines = subjects.map(id => policies.filter(row => row.subjectId === id));
  const assignments = new Map<string, string[]>(), planned = new Map<string, { scope: PayrollEmployeeScope; others: PayrollEmployeeScope[] }>();
  for (let day = +start; day <= +end; day += 86400000) {
    const at = new Date(day), selected = selectedPolicies(own, releases, at);
    if (selected.length > 1) throw new ConflictException('正式发薪人员范围的有效规则重叠，请核对');
    const scope = scoped.get(selected[0]?.id);
    if (!scope) continue;
    const others = timelines.flatMap(rows => selectedPolicies(rows, releases, at).flatMap(row => scoped.get(row.id) ?? []));
    planned.set(at.toISOString().slice(0, 10), { scope, others });
  }
  const scopes = [...new Set([...planned.values()].map(row => row.scope))];
  if (!scopes.length) return { assignments };
  const hasCompanyScope = [...planned.values()].some(({ scope, others }) => scope.affiliationCompanyIds?.length
    || others.some(row => row.affiliationCompanyIds?.length));
  if (!hasCompanyScope) {
    for (const [day, { scope, others }] of planned) for (const id of scope.employeeIds) {
      if (others.some(other => payrollScopeMatches(other, id, null))) {
        throw new ConflictException('同一员工同日存在多个发薪公司，请核对发薪归属后再办理');
      }
      assignments.set(id, [...(assignments.get(id) ?? []), day]);
    }
    return { assignments };
  }
  const records = await readPayrollScopeCandidates(tx, month, scopes);
  for (const { employeeId, workDate, employment } of payrollScopeEmploymentDays(records, month)) {
    const rule = planned.get(workDate);
    if (!rule || !payrollScopeMatches(rule.scope, employeeId, employment.contractSubjectId)) continue;
    if (rule.others.some(scope => payrollScopeMatches(scope, employeeId, employment.contractSubjectId))) {
      throw new ConflictException('同一员工同日存在多个发薪公司，请核对发薪归属后再办理');
    }
    assignments.set(employeeId, [...(assignments.get(employeeId) ?? []), workDate]);
  }
  return { assignments, records };
}

export async function readFormalPayrollAssignments(tx: Reader, subjectId: string, month: string) {
  return (await resolveFormalPayrollAssignments(tx, subjectId, month)).assignments;
}

const employmentSelect = { id: true, userId: true, contractSubjectId: true, effectiveFrom: true, effectiveTo: true, createdAt: true,
  entryDate: true, leaveDate: true, employeeStatus: true, employeeNo: true,
  user: { select: { id: true, name: true, employeeNo: true } } } as const;
export async function readPayrollScopeEmployments(tx: Reader, month: string, employeeIds?: string[], sources?: Prisma.EmploymentRecordWhereInput[]) {
  const { start, end } = payrollMonth(month);
  return tx.employmentRecord.findMany({ where: { AND: [approvedEmploymentSourceWhere, ...(sources ? [{ OR: sources }] : []),
    { ...(employeeIds ? { userId: { in: employeeIds } } : {}), effectiveFrom: { lte: end }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] }] },
    select: employmentSelect, orderBy: [{ userId: 'asc' }, { effectiveFrom: 'asc' }, { id: 'asc' }] });
}

export async function readPayrollScopeCandidates(tx: Reader, month: string, scopes: PayrollEmployeeScope[]) {
  const employeeIds = [...new Set(scopes.flatMap(row => row.employeeIds))];
  if (scopes.some(row => row.affiliationCompanyIds?.length)) {
    const candidates = await readPayrollScopeEmployments(tx, month, undefined, payrollScopeSources(scopes));
    employeeIds.push(...candidates.filter(row => scopes.some(scope => payrollScopeMatches(scope, row.userId, row.contractSubjectId))).map(row => row.userId));
  }
  if (!employeeIds.length) return [];
  // Once nominated, check the person's whole timeline for overlap, including other companies.
  return readPayrollScopeEmployments(tx, month, [...new Set(employeeIds)]);
}

export function payrollScopeEmploymentDays(records: Awaited<ReturnType<typeof readPayrollScopeEmployments>>, month: string, interval?: { from: Date; to: Date | null }) {
  const { start, end } = payrollMonth(month), result: Array<{ employeeId: string; workDate: string; employment: typeof records[number] }> = [];
  const from = Math.max(+start, interval ? +interval.from : +start), to = Math.min(+end, interval?.to ? +interval.to : +end);
  for (const id of [...new Set(records.map(row => row.userId))].sort()) for (let day = from; day <= to; day += 86400000) {
    const selected = selectEmploymentAt(records.filter(row => row.userId === id), new Date(day));
    if (selected.matches.length > 1) throw new PayrollEmploymentOverlapException();
    const row = selected.current;
    if (row && ['active', 'probation', 'resigned'].includes(row.employeeStatus)
      && (!row.entryDate || +row.entryDate <= day) && (!row.leaveDate || +row.leaveDate >= day)) {
      result.push({ employeeId: id, workDate: new Date(day).toISOString().slice(0, 10), employment: row });
    }
  }
  return result;
}

export async function assertFormalPayrollRuleEmployments(tx: Reader, rule: Policy): Promise<void> {
  const config = rule.config as unknown as PayrollPolicyWithScope;
  const scope = normalizePayrollEmployeeScope(config.employeeScope), eligible = new Set<string>();
  if (scope.affiliationCompanyIds?.length) {
    const companies = await tx.contractSubject.count({ where: { id: { in: scope.affiliationCompanyIds } } });
    if (companies !== scope.affiliationCompanyIds.length) throw new ConflictException('存在无效的归属公司，请核对公司目录');
  }
  for (const month of Object.keys(config.workCalendars ?? {})) {
    const { start, end } = payrollMonth(month);
    if (end < rule.effectiveFrom || rule.effectiveTo && start > rule.effectiveTo) continue;
    const records = await readPayrollScopeCandidates(tx, month, [scope]);
    for (const row of payrollScopeEmploymentDays(records, month, { from: rule.effectiveFrom, to: rule.effectiveTo })) {
      if (payrollScopeMatches(scope, row.employeeId, row.employment.contractSubjectId)) eligible.add(row.employeeId);
    }
  }
  if (scope.employeeIds.some(id => !eligible.has(id))) throw new ConflictException('已选发薪人员在规则日历有效期内没有有效任职，请核对人员和日期');
}

export async function readFormalPayrollEmployments(tx: Reader, subjectId: string, month: string) {
  const { assignments, records: resolved } = await resolveFormalPayrollAssignments(tx, subjectId, month);
  if (!assignments.size) return [];
  const records = resolved ?? await readPayrollScopeEmployments(tx, month, [...assignments.keys()]);
  const dates = new Map<string, string[]>();
  for (const row of payrollScopeEmploymentDays(records, month)) if (assignments.get(row.employeeId)?.includes(row.workDate)) {
    dates.set(row.employeeId, [...(dates.get(row.employeeId) ?? []), row.workDate]);
  }
  return records.filter(row => dates.has(row.userId)).map(row => ({ ...row, payrollAssignment: { subjectId, workDates: dates.get(row.userId)! } }));
}

// Use before the subject lock, inside the same Serializable publication transaction.
export function lockFormalPayrollScope(tx: Prisma.TransactionClient) {
  return lockPayrollSubject(tx, 'employee-scope-publication', 'formal');
}

export async function assertFormalPayrollScopeAvailable(tx: Reader, candidate: Policy, previousParameterId: string | null): Promise<void> {
  const scope = normalizePayrollEmployeeScope((candidate.config as unknown as PayrollPolicyWithScope).employeeScope);
  const current = await readReviewedPayrollScopePolicies(tx);
  const policies = [...current.policies.filter(row => row.id !== candidate.id), { ...candidate, status: 'active' }];
  const releases = [...current.releases, { ruleId: candidate.id, previousParameterId, parameterVersion: candidate.version,
    snapshotHash: payrollHash(payrollParameterDefinition('rule', candidate)) }];
  const subjects = [...new Set(policies.map(row => row.subjectId))];
  const boundaries = [...new Set(policies.flatMap(row => [+row.effectiveFrom, ...(row.effectiveTo ? [+row.effectiveTo + 86400000] : [])]))].sort((a, b) => a - b);
  const comparedScopes = policies.flatMap(row => scopeOf(row) ?? []);
  const explicitIds = [...new Set(comparedScopes.flatMap(row => row.employeeIds))];
  const records = explicitIds.length && comparedScopes.some(row => row.affiliationCompanyIds?.length)
    ? await tx.employmentRecord.findMany({ where: { AND: [approvedEmploymentSourceWhere,
      { userId: { in: explicitIds }, employeeStatus: { in: ['active', 'probation', 'resigned'] } }] }, select: employmentSelect }) : [];
  for (const [index, day] of boundaries.entries()) {
    const own = selectedPolicies(policies.filter(row => row.subjectId === candidate.subjectId), releases, new Date(day));
    if (!own.some(row => row.id === candidate.id)) continue;
    if (own.length !== 1) throw new ConflictException('本主体发薪规则生效区间重叠');
    for (const subject of subjects) if (subject !== candidate.subjectId) {
      const selected = selectedPolicies(policies.filter(row => row.subjectId === subject), releases, new Date(day));
      for (const row of selected) {
        const other = scopeOf(row);
        if (!other) continue;
        if (scope.affiliationCompanyIds?.some(id => other.affiliationCompanyIds?.includes(id))) {
          throw new ConflictException('同一归属公司在同一有效期间已配置给其他发薪公司');
        }
        const overlaps = records.some(record =>
          Math.max(day, +record.effectiveFrom, +(record.entryDate ?? record.effectiveFrom)) <= Math.min(
            (boundaries[index + 1] ?? Infinity) - 1, record.effectiveTo ? +record.effectiveTo : Infinity, record.leaveDate ? +record.leaveDate : Infinity,
          ) && payrollScopeMatches(scope, record.userId, record.contractSubjectId) && payrollScopeMatches(other, record.userId, record.contractSubjectId));
        if (overlaps || other.employeeIds.some(id => scope.employeeIds.includes(id))) {
          throw new ConflictException('同一员工在同一有效期间已有其他实际发薪主体，请先核对人员范围');
        }
      }
    }
  }
}
