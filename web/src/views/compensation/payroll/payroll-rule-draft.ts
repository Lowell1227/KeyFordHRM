import type { PayrollMaterialUsage, PayrollOperator, PayrollRule, PayrollRuleConfig, PayrollRuleInput, PayrollWorkCalendar } from '@/types/payroll.types';
import { workCalendarCells } from './payroll-work-calendar-form';

function monthDates(month: string) {
  return workCalendarCells(month).filter((date): date is string => date !== null);
}

export function previousPayrollMonth(month: string) {
  const dates = monthDates(month);
  if (!dates.length) return '';
  const [year, monthNumber] = month.split('-').map(Number);
  const previous = new Date(Date.UTC(year!, monthNumber! - 2, 1)).toISOString().slice(0, 7);
  return monthDates(previous).length ? previous : '';
}

export function ruleDraftDateCoverage(month: string, start?: string, end?: string) {
  const dates = monthDates(month);
  const first = dates[0], last = dates[dates.length - 1];
  const period = { first, last, partial: false, error: undefined as undefined | { field: 'effectiveFrom' | 'effectiveTo'; message: string } };
  if (!first || !last || !start || end && end < start) return period;
  if (start > last) return { ...period, error: { field: 'effectiveFrom' as const,
    message: `生效日期晚于 ${month} 月末，请切换工资归属月或调整日期` } };
  if (end && end < first) return { ...period, error: { field: 'effectiveTo' as const,
    message: `结束日期早于 ${month} 月初，请切换工资归属月或调整日期` } };
  return { ...period, partial: start > first || !!end && end < last };
}

export function verifiedMonthlyRule(rules: PayrollRule[], usage: PayrollMaterialUsage | undefined, subjectId: string, month: string) {
  if (usage?.subjectId !== subjectId || usage.month !== month) return;
  const timelines = usage.timelines.filter(row => row.kind === 'rule');
  const dates = monthDates(month);
  const segment = timelines[0]?.segments[0];
  if (timelines.length !== 1 || timelines[0]!.issue || timelines[0]!.segments.length !== 1 || segment?.status !== 'selected'
    || segment.from !== dates[0] || segment.to !== dates[dates.length - 1] || segment.parameterIds.length !== 1) return;
  const id = segment.parameterIds[0];
  const record = usage.records.find(row => row.kind === 'rule' && row.status === 'used' && row.id === id);
  return rules.find(row => row.status === 'active' && row.subjectId === subjectId && row.id === id && row.version === record?.version);
}

export function shouldReadPreviousRule(usage: PayrollMaterialUsage | undefined, subjectId: string, month: string) {
  if (usage?.subjectId !== subjectId || usage.month !== month) return false;
  const timelines = usage.timelines.filter(row => row.kind === 'rule');
  const timeline = timelines[0], dates = monthDates(month);
  const segment = timeline?.segments[0];
  return timelines.length === 1 && !timeline?.issue && timeline?.segments.length === 1 && segment?.status === 'missing'
    && segment.from === dates[0] && segment.to === dates[dates.length - 1];
}

function clone<T>(value: T): T { return JSON.parse(JSON.stringify(value)); }

function verifiedWorkCalendar(calendar: PayrollWorkCalendar | undefined, month: string) {
  const dates = monthDates(month);
  if (!calendar?.sourceVersion.trim() || !calendar.evidenceRef.trim() || calendar.days.length !== dates.length) return;
  const sorted = [...calendar.days].sort((a, b) => a.workDate.localeCompare(b.workDate));
  if (sorted.some((day, index) => day.workDate !== dates[index] || !/^(?:0|1)(?:\.\d{1,4})?$/.test(day.units) || Number(day.units) > 1)
    || !sorted.some(day => Number(day.units) > 0)) return;
  return clone(calendar);
}

function approvedScope(source: PayrollRuleConfig['employeeScope'], sameMonth: boolean) {
  if (!source?.evidenceRef.trim()) return;
  if (sameMonth) return clone(source);
  // An expired, employee-specific exception gives no basis for this month's company-wide selection.
  if (!source.affiliationCompanyIds?.length || source.employeeIds.length || source.excludedEmployeeIds?.length) return;
  return clone(source);
}

export function prefillRuleDraft(
  blank: PayrollRuleInput, source: PayrollRule, sourceMonth: string, month: string, operators: PayrollOperator[], actorId?: string,
) {
  const config = source.config;
  const sameMonth = sourceMonth === month;
  const canUse = (ids: string[], capability: string) => ids.length > 0
    && ids.every(id => id !== actorId && operators.some(item => item.id === id && item.capabilities.includes(capability)));
  const directApproval = config.approvalMode === 'approval_only';
  const reviewers = directApproval ? [] : config.reviewers;
  const validPath = !!actorId && (directApproval ? config.reviewers.length === 0 : canUse(reviewers, 'payroll_review'))
    && canUse(config.approvers, 'payroll_approve')
    && new Set([...reviewers, ...config.approvers]).size === reviewers.length + config.approvers.length;
  const scope = approvedScope(config.employeeScope, sameMonth);
  const calendar = sameMonth ? verifiedWorkCalendar(config.workCalendars?.[month], month) : undefined;
  return {
    rule: {
      ...blank,
      // Keep an existing current rule's approved end date visible. An expired reference never supplies a new end date.
      effectiveTo: sameMonth ? source.effectiveTo?.slice(0, 10) : undefined,
      config: {
        ...blank.config,
        fixedSalaryBasis: config.fixedSalaryBasis,
        ...(scope ? { employeeScope: scope } : {}),
        attendanceMappings: clone(config.attendanceMappings ?? {}),
        ...(config.missingPunch ? { missingPunch: clone(config.missingPunch) } : {}),
        rounding: config.rounding,
        normalHourly: config.normalHourly,
        paidHourly: clone(config.paidHourly),
        overtime: clone(config.overtime),
        cutoverMonth: config.cutoverMonth,
        approvalMode: config.approvalMode,
        reviewers: validPath ? [...reviewers] : [],
        approvers: validPath ? [...config.approvers] : [],
        workCalendars: calendar ? { [month]: calendar } : {},
      },
    },
    month: sourceMonth, version: source.version, scope: !!scope, path: validPath, calendar: !!calendar,
  };
}
