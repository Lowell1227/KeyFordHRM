import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { selectEmploymentAt } from '@/employee-archives/employment-timeline';
import { readArchivePayrollRosterSource } from './payroll-archive-roster';
import type { PayrollDomain } from './payroll-contracts';
import { payrollDate, payrollMonth } from './payroll-transaction';

export const specialScopes = ['company', 'department', 'position', 'employee'] as const;
export type SpecialScope = typeof specialScopes[number];
export type PlanRange = { subjectId: string; month: string };
export type PlanRef = PlanRange & { id: string; version: number };
export type PlanWindow = PlanRef & { scope: SpecialScope; targetId: string; startsOn: string; endsOn?: string | null };
export type PlanDraft = PlanWindow & { name: string; note: string };
type Roster = Awaited<ReturnType<typeof readArchivePayrollRosterSource>>;
type Assignment = { id: string; dept: { id: string; name: string } | null; positionRef: { id: string; name: string; code: string } | null };
type Candidate = { scope: string; targetId: string; startsOn: Date; endsOn: Date | null };
type Day = { date: string; employeeId: string; department: string | null; position: string | null };

export const dateText = (date: Date) => date.toISOString().slice(0, 10);

export function planDates(input: PlanWindow) {
  const startsOn = payrollDate(input.startsOn);
  const endsOn = input.endsOn == null ? null : payrollDate(input.endsOn);
  const { start, end } = payrollMonth(input.month);
  if (endsOn && endsOn < startsOn) throw new BadRequestException('结束日期不能早于开始日期');
  if (startsOn > end || endsOn && endsOn < start) throw new BadRequestException('拟适用日期须包含所选月份内的日期');
  return { startsOn, endsOn };
}

export async function readSpecialRoster(tx: Prisma.TransactionClient, input: PlanRange, domain: PayrollDomain) {
  const source = await readArchivePayrollRosterSource(tx, input.subjectId, input.month, domain);
  const assignments = source.employments.length ? await tx.employmentRecord.findMany({
    where: { id: { in: source.employments.map(row => row.id) }, contractSubjectId: input.subjectId },
    select: { id: true, dept: { select: { id: true, name: true } }, positionRef: { select: { id: true, name: true, code: true } } },
  }) : [];
  return specialRoster(input.subjectId, source, assignments);
}

// Only the approved, dated employment that contributed the roster day can supply its scope.
export function specialRoster(subjectId: string, source: Pick<Roster, 'rows' | 'employments'>, assignments: Assignment[]) {
  const targets = {
    company: new Map([[subjectId, '公司全员']]), department: new Map<string, string>(),
    position: new Map<string, string>(), employee: new Map<string, string>(),
  };
  const records = new Map<string, Roster['employments']>();
  for (const row of source.employments) {
    if (row.contractSubjectId === subjectId) records.set(row.userId, [...records.get(row.userId) ?? [], row]);
  }
  const details = new Map(assignments.map(row => [row.id, row]));
  const days: Day[] = [];
  const missingDepartment = new Set<string>(), missingPosition = new Set<string>();
  let pending = 0;
  for (const row of source.rows) {
    const { employeeId } = row;
    if (row.status !== 'included') { pending++; continue; }
    const appointments = records.get(employeeId) ?? [];
    for (const date of row.workDates) {
      const { matches } = selectEmploymentAt(appointments, payrollDate(date));
      const job = matches.length === 1 && details.get(matches[0].id);
      if (!job) throw new BadRequestException('当日任职资料不完整，请刷新名单后再试');
      const { dept, positionRef } = job;
      if (dept) targets.department.set(dept.id, dept.name);
      else missingDepartment.add(employeeId);
      if (positionRef) targets.position.set(positionRef.id, positionRef.name + ' · ' + positionRef.code);
      else missingPosition.add(employeeId);
      targets.employee.set(employeeId, [row.name, row.employeeNo].filter(Boolean).join(' · '));
      days.push({ date, employeeId, department: dept?.id ?? null, position: positionRef?.id ?? null });
    }
  }
  // Disambiguate identical labels without guessing from a current department or job.
  for (const options of Object.values(targets)) {
    const unique = new Set<string>(), repeated = new Set<string>();
    for (const label of options.values()) {
      if (unique.has(label)) repeated.add(label);
      unique.add(label);
    }
    for (const [id, label] of options) if (repeated.has(label)) options.set(id, label + ' · ' + id.slice(-8));
  }
  return { targets, days, pending, missingDepartment: missingDepartment.size, missingPosition: missingPosition.size };
}

export function planTarget(roster: ReturnType<typeof specialRoster>, input: PlanWindow) {
  const label = roster.targets[input.scope].get(input.targetId);
  if (!label) throw new BadRequestException('适用对象不在本公司本月有效任职范围，请重新选择');
  return label;
}

export function specialCoverage(month: string, roster: ReturnType<typeof specialRoster>, candidate: Candidate,
  others: Array<Candidate & { name: string }>) {
  const { start, end } = payrollMonth(month);
  const from = Math.max(+start, +candidate.startsOn), to = Math.min(+end, +(candidate.endsOn ?? end));
  const people = new Set<string>(), overlaps = new Set<string>();
  const calendar = new Map<string, { covered: number; conflicts: number; names: Set<string> }>();
  for (let time = from; time <= to; time += 86_400_000) {
    calendar.set(dateText(new Date(time)), { covered: 0, conflicts: 0, names: new Set() });
  }
  const matches = (day: Day, plan: Candidate) => plan.scope === 'company' ||
    (plan.scope === 'employee' ? day.employeeId : plan.scope === 'department' ? day.department : day.position) === plan.targetId;
  const peers = others.map(plan => ({ ...plan, from: dateText(plan.startsOn), to: dateText(plan.endsOn ?? end) }));
  for (const day of roster.days) {
    const cell = calendar.get(day.date);
    if (!cell || !matches(day, candidate)) continue;
    cell.covered++;
    people.add(day.employeeId);
    let conflict = false;
    for (const peer of peers) {
      if (day.date < peer.from || day.date > peer.to || !matches(day, peer)) continue;
      conflict = true;
      cell.names.add(peer.name);
    }
    if (conflict) { cell.conflicts++; overlaps.add(day.employeeId); }
  }
  return {
    covered: people.size, conflicts: overlaps.size, pending: roster.pending,
    missing: candidate.scope === 'department' ? roster.missingDepartment : candidate.scope === 'position' ? roster.missingPosition : 0,
    days: [...calendar].map(([date, day]) => ({ date, covered: day.covered, conflicts: day.conflicts, names: [...day.names] })),
  };
}
