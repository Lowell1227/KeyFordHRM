import type { PayrollBatch, PayrollDeductionsAmounts, PayrollLine, PayrollNetRow, PayrollSubject } from '@/types/payroll.types';
import { batchStatus, cancelledNetEmployeeIds, currentVersion, needsUpdate, purposeLabels } from './payroll-state';

const readableCapabilities = ['payroll_edit', 'payroll_view', 'payroll_review', 'payroll_approve', 'payroll_export', 'payroll_settle'];
export const workspaceMoneyFields: Array<{ key: keyof PayrollDeductionsAmounts; label: string }> = [
  { key: 'gross', label: '税前' }, { key: 'socialInsurance', label: '个人社保' }, { key: 'housingFund', label: '个人公积金' },
  { key: 'incomeTax', label: '个税' }, { key: 'net', label: '实发核算' },
];
export interface PayrollWorkspaceResultRow {
  key: string; subjectId: string; companyName: string; batchId: string; batchMonth: string;
  employeeId: string; employeeName: string; employeeNo: string; purpose: PayrollBatch['purpose']; purposeLabel: string;
  calculationVersion: number; batchStatus: PayrollBatch['status']; batchLabel: string; amountBasis: string;
  correction: boolean; attributionMonths: string[]; payDate: string | null;
  amounts: Record<keyof PayrollDeductionsAmounts, string | null>;
  calculationLabel: string; paymentLabel: string; hasIssues: boolean; issues: string[]; batchIssues: string[];
  lines: PayrollLine[]; netRow?: PayrollNetRow;
}

export function canReadWorkspaceResults(subject: Pick<PayrollSubject, 'capabilities'>): boolean {
  return readableCapabilities.some(capability => subject.capabilities.includes(capability));
}

export function workspaceMoney(value: unknown): string | null {
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  const cents = BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
  return `${negative && cents !== 0n ? '-' : ''}${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

function sumLines(lines: PayrollLine[], historical: boolean): string | null {
  if (!lines.length) return null;
  let cents = 0n;
  for (const line of lines) {
    const value = workspaceMoney(historical ? line.entitlement : line.amount);
    if (value === null) return null;
    cents += BigInt(value.replace('.', ''));
  }
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function workspaceResultRows(subject: PayrollSubject, batches: PayrollBatch[]): PayrollWorkspaceResultRow[] {
  if (!canReadWorkspaceResults(subject)) return [];
  return batches.flatMap(batch => {
    if (batch.subjectId !== subject.id) return [];
    const version = currentVersion(batch);
    if (!version) return [];
    const historical = batch.purpose === 'reconciliation';
    if (historical && !subject.capabilities.some(value => ['payroll_edit', 'payroll_view'].includes(value))) return [];
    const netRows = version.netSnapshot?.rows ?? [];
    const ids = [...new Set([...netRows.map(row => row.employeeId), ...version.lines.map(line => line.employeeId)])];
    const cancelled = cancelledNetEmployeeIds(batch, version);
    const personalIssues = new Map<string, string[]>(), batchIssues: string[] = [];
    for (const issue of version.issues) {
      const owner = ids.find(id => issue.startsWith(`${id}：`));
      if (owner) { personalIssues.set(owner, [...(personalIssues.get(owner) ?? []), issue.slice(owner.length + 1)]); continue; }
      const named = netRows.filter(row => issue.startsWith(`${row.employeeName}：`));
      if (named.length === 1) {
        // Net-row issues already have a stable employee ID; the repeated display-name message adds no ownership evidence.
        continue;
      }
      if (named.length > 1) { batchIssues.push('本批有同名人员的待核信息，请打开原工资记录核对人员归属。'); continue; }
      if (/^[A-Za-z0-9_-]+：/.test(issue)) { batchIssues.push('本批有人员归属待核的信息，请打开原工资记录核对。'); continue; }
      batchIssues.push(issue);
    }
    return ids.map(employeeId => {
      const lines = version.lines.filter(line => line.employeeId === employeeId);
      const netRow = netRows.find(row => row.employeeId === employeeId);
      const evidence = lines.find(line => line.evidence && typeof line.evidence === 'object')?.evidence as { employeeName?: string; employeeNo?: string } | undefined;
      const employeeName = netRow?.employeeName || evidence?.employeeName || '历史人员资料待核对';
      const amounts = Object.fromEntries(workspaceMoneyFields.map(({ key }) => [key, netRow ? workspaceMoney(netRow.result[key])
        : key === 'gross' ? sumLines(lines, historical) : null])) as PayrollWorkspaceResultRow['amounts'];
      const issues = [...(netRow?.result.issues ?? []), ...(personalIssues.get(employeeId) ?? [])];
      const lineIssue = lines.some(line => !['ready', 'not_applicable'].includes(line.status));
      const stale = needsUpdate(batch);
      const incompleteMoney = !!netRow && workspaceMoneyFields.some(({ key }) => amounts[key] === null);
      const hasIssues = stale || lineIssue || !!issues.length || incompleteMoney || netRow?.result.status !== 'ready' || !netRow;
      const calculationLabel = stale ? '来源已变化，需核对' : netRow?.result.status === 'needs_configuration' ? '资料待补'
        : netRow?.result.status === 'needs_review' || lineIssue || issues.length ? '待核对'
          : incompleteMoney ? '金额待核对' : netRow ? '已核算' : amounts.gross === null ? '待核算 / 待补资料' : '仅税前已核算';
      if (stale) issues.unshift('核算来源已变化，请打开原工资记录核对并办理新版。');
      const paymentLabel = historical ? '历史对账，不办理发放' : batch.purpose === 'trial' ? '试算，不办理发放'
        : version.netPayments?.some(payment => payment.employeeId === employeeId) ? '本批已登记实发'
          : cancelled.includes(employeeId) ? '未付安排已撤销'
            : !netRow || !Array.isArray(version.netPayments) ? '实发记录待核实' : '本批未查到个人实发登记';
      return {
        key: `${subject.id}:${batch.id}:${version.id}:${employeeId}`, subjectId: subject.id, companyName: subject.name,
        batchId: batch.id, batchMonth: batch.month, employeeId, employeeName, employeeNo: netRow?.employeeNo || evidence?.employeeNo || '',
        purpose: batch.purpose, purposeLabel: purposeLabels[batch.purpose], calculationVersion: version.version,
        batchStatus: batch.status, batchLabel: version.issues.length && batch.status === 'calculated' ? '本批待核对' : batchStatus(batch), amountBasis: historical ? '历史全额' : '本批核算',
        correction: !!batch.correctionOfId, attributionMonths: [...new Set([batch.month, ...(batch.additionalMonths ?? []), ...lines.map(line => line.attributionMonth)])].sort(),
        payDate: version.netSnapshot?.payDate ?? version.payDate?.slice(0, 10) ?? null,
        amounts, calculationLabel, paymentLabel, hasIssues, issues: [...new Set(issues)], batchIssues: [...new Set(batchIssues)], lines, ...(netRow ? { netRow } : {}),
      };
    });
  });
}

export function workspaceBatchTarget(batch: Pick<PayrollBatch, 'id' | 'subjectId' | 'month'>, capabilities: string[]) {
  const section = capabilities.some(capability => ['payroll_edit', 'payroll_view'].includes(capability)) ? 'batches'
    : capabilities.some(capability => ['payroll_review', 'payroll_approve'].includes(capability)) ? 'approvals'
      : capabilities.some(capability => ['payroll_export', 'payroll_settle'].includes(capability)) ? 'results' : null;
  return section ? { path: `/payroll/${section}/${batch.id}`, query: { subjectId: batch.subjectId, month: batch.month } } : null;
}

const correctableDeductionIssues = new Set([
  '缺少发薪日对应的已审核扣缴资料',
  '缺少该发薪日已通过主管审核的扣缴资料',
  '已审核资料缺少累计基准或不适用于该发薪日，请补充审核',
  '已审核扣缴资料不完整或不适用于该发薪日，请重新维护',
  '请先补齐并审核台账起始日及既往扣除资料[ledger]',
  '扣缴资料缺失或格式无效，请先补齐[ledger]',
]);
function isCorrectableDeductionIssue(issue: string): boolean {
  if (correctableDeductionIssues.has(issue)) return true;
  const path = /^扣缴资料缺失或无效，请核对\[(.+)\]$/.exec(issue)?.[1];
  if (!path) return false;
  // These are editable profile fields. Payment identity, actual facts and unknown reasons stay in the original review flow.
  return path === 'rounding'
    || /^(socialInsurance|housingFund)(\.(status|ruleVersion|evidenceRef|contributionDate|effectiveFrom|effectiveTo|effectiveFrom\/effectiveTo|items(\[\d+\])?(\.(code|base|rate))?))?$/.test(path)
    || /^tax(\.(method|ruleVersion|evidenceRef|effectiveFrom|effectiveTo|effectiveFrom\/effectiveTo|brackets(\[\d+\])?(\.(upTo|rate|quickDeduction))?))?$/.test(path)
    || /^tax\.(opening|current)(\.(exemptIncome|standardDeduction|specialDeduction|additionalDeduction|otherDeduction|taxRelief))?$/.test(path)
    || /^tax\.opening\.(income|taxPaid|confirmed|sourceVersion|evidenceRef)$/.test(path);
}
export function workspaceDeductionTarget(row: PayrollWorkspaceResultRow, subject: PayrollSubject) {
  if (row.subjectId !== subject.id || !subject.capabilities.includes('payroll_edit') || !row.employeeId
    || row.netRow?.employeeId !== row.employeeId || row.netRow.result.status !== 'needs_configuration'
    || !row.netRow.result.issues.length || !row.netRow.result.issues.every(isCorrectableDeductionIssue)) return null;
  const payDate = row.payDate;
  if (!payDate || !/^[2-9]\d{3}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(payDate)
    || !/^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(row.batchMonth)) return null;
  const timestamp = Date.parse(`${payDate}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== payDate) return null;
  return { path: '/payroll/deductions', query: { subjectId: row.subjectId, month: row.batchMonth, employeeId: row.employeeId, payDate } };
}

export async function runWorkspacePool<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}
