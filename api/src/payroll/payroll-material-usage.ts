import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { effectivePayrollParameters } from './payroll-parameter-timeline';
import { payrollParameterDefinition } from './payroll-parameter-definition';
import { payrollDate, payrollHash } from './payroll-transaction';
import { payrollCalendarDays } from './payroll-work-calendar';

type Policy = Prisma.PayrollPolicyGetPayload<{}>;
type Standard = Prisma.PayrollStandardGetPayload<{}>;
type Release = Pick<Prisma.PayrollParameterReleaseGetPayload<{}>, 'kind' | 'ruleId' | 'standardId' | 'parameterVersion' | 'previousParameterId' | 'snapshotHash'>;
export type UsageStatus = 'selected' | 'conflict' | 'missing' | 'unverified' | 'invalid';
export interface UsageSegment { from: string; to: string; status: UsageStatus; parameterIds: string[] }
export interface UsageTimeline { kind: 'rule' | 'standard'; employeeId?: string; segments: UsageSegment[]; issue?: string }

/** A read-only projection of the same date/lineage selection used by payroll capture. */
export function payrollMaterialUsage(subjectId: string, month: string, policies: Policy[], standards: Standard[], releases: Release[],
  employmentDates: Array<{ employeeId: string; workDate: string }>) {
  const dates = payrollCalendarDays(month), timelines: UsageTimeline[] = [];
  const records: Array<{ id: string; kind: 'rule' | 'standard'; employeeId?: string; version: number; effectiveFrom: string; effectiveTo: string | null;
    status: 'used' | 'unused' | 'conflict' | 'unverified' }> = [];
  const releaseIndex = { rule: new Map<string, Release[]>(), standard: new Map<string, Release[]>() };
  for (const release of releases) {
    const kind = release.kind === 'rule' ? 'rule' : release.kind === 'standard' ? 'standard' : undefined;
    const id = kind === 'rule' ? release.ruleId : release.standardId;
    if (kind && id) releaseIndex[kind].set(id, [...(releaseIndex[kind].get(id) ?? []), release]);
  }
  const project = (kind: 'rule' | 'standard', rows: Array<Policy | Standard>, days: string[], employeeId?: string) => {
    const index = releaseIndex[kind], visited = new Set<string>(), links: Array<{ parameterId: string; previousParameterId: string | null }> = [];
    const pending = rows.map(row => row.id);
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      for (const release of index.get(id) ?? []) {
        links.push({ parameterId: id, previousParameterId: release.previousParameterId });
        if (release.previousParameterId) pending.push(release.previousParameterId);
      }
    }
    const verified = new Set(rows.filter(row => {
      const matching = index.get(row.id) ?? [];
      return matching.length === 1 && matching[0].parameterVersion === row.version
        && matching[0].snapshotHash === payrollHash(payrollParameterDefinition(kind, row));
    }).map(row => row.id));
    const timeline: UsageTimeline = { kind, ...(employeeId ? { employeeId } : {}), segments: [] };
    const append = (date: string, status: UsageStatus, parameterIds: string[]) => {
      const last = timeline.segments[timeline.segments.length - 1];
      if (last && last.status === status && JSON.stringify(last.parameterIds) === JSON.stringify(parameterIds)
        && payrollDate(date).getTime() - payrollDate(last.to).getTime() === 86400000) last.to = date;
      else timeline.segments.push({ from: date, to: date, status, parameterIds });
    };
    try {
      for (const date of days) {
        const selected = effectivePayrollParameters(rows, links, payrollDate(date));
        const ids = selected.map(row => row.id).sort();
        append(date, !ids.length ? 'missing' : ids.length > 1 ? 'conflict' : verified.has(ids[0]) ? 'selected' : 'unverified', ids);
      }
    } catch (cause) {
      if (!(cause instanceof ConflictException)) throw cause;
      timeline.segments = [];
      for (const date of days) append(date, 'invalid', []);
      timeline.issue = cause.message;
    }
    timelines.push(timeline);
    for (const row of rows) {
      const segments = timeline.segments.filter(segment => segment.parameterIds.includes(row.id));
      records.push({ id: row.id, kind, ...(employeeId ? { employeeId } : {}), version: row.version,
        effectiveFrom: row.effectiveFrom.toISOString().slice(0, 10), effectiveTo: row.effectiveTo?.toISOString().slice(0, 10) ?? null,
        status: timeline.issue || segments.some(segment => segment.status === 'unverified') ? 'unverified'
          : segments.some(segment => segment.status === 'conflict') ? 'conflict' : segments.some(segment => segment.status === 'selected') ? 'used' : 'unused' });
    }
  };
  project('rule', policies.filter(row => row.subjectId === subjectId), dates);
  const standardGroups = new Map<string, Standard[]>(), dateGroups = new Map<string, Set<string>>(), validDates = new Set(dates);
  for (const row of standards) if (row.subjectId === subjectId) standardGroups.set(row.employeeId, [...(standardGroups.get(row.employeeId) ?? []), row]);
  for (const row of employmentDates) if (validDates.has(row.workDate)) {
    if (!dateGroups.has(row.employeeId)) dateGroups.set(row.employeeId, new Set());
    dateGroups.get(row.employeeId)!.add(row.workDate);
  }
  const employees = [...new Set([...standardGroups.keys(), ...dateGroups.keys()])].sort();
  for (const employeeId of employees) project('standard', standardGroups.get(employeeId) ?? [], [...(dateGroups.get(employeeId) ?? [])].sort(), employeeId);
  return { subjectId, month, records, timelines };
}
