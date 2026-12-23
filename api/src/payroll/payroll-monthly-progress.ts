import { ConflictException } from '@nestjs/common';
import { assertPayrollNetShape } from './payroll-net';
import { Prisma } from '@prisma/client';
import { PayrollCapability } from './payroll-access';
import { validPayrollApprovalPath } from './payroll-approval-mode';
import { PayrollDomain } from './payroll-contracts';
import type { PayrollMonthlyLink, PayrollMonthlyStep } from './payroll-monthly.service';

export const monthlyApprovalSelect = {
  id: true, version: true, status: true, payDate: true, approvedAt: true, voidedAt: true,
  approvalPath: true, approvalStep: true, reviewerCount: true, submittedById: true,
  decisions: { orderBy: { step: 'asc' }, select: { step: true, action: true, actorId: true } },
} satisfies Prisma.PayrollVersionSelect;
type Version = Prisma.PayrollVersionGetPayload<{ select: typeof monthlyApprovalSelect }> & {
  approvalOnly?: boolean;
  issues?: unknown; gross?: unknown; netSnapshot?: unknown; _count?: { lines: number };
};
type Batch = { id: string; purpose: string; status: string; correctionOfId: string | null; versions: Version[] };
type Scope = { actor: { id: string; name: string }; capabilities: PayrollCapability[] };
type Link = (path: string, label: string) => PayrollMonthlyLink;
export type PayrollBatchProgress = {
  batchId: string; purpose: PayrollDomain; correction: boolean; version: number | null;
  approval: PayrollMonthlyStep; payslip: PayrollMonthlyStep | null; payment: PayrollMonthlyStep | null;
};

export function assignedApproval(version: Version | undefined, scope: Scope) {
  if (!version?.submittedById || version.submittedById === scope.actor.id) return false;
  const index = version.approvalPath.indexOf(scope.actor.id);
  return index >= 0 && scope.capabilities.includes(index < version.reviewerCount ? 'payroll_review' : 'payroll_approve');
}

export function approvedBatch(batch: Batch) {
  const v = batch.versions[0];
  return batch.status === 'approved' && v?.status === 'approved' && !!v.approvedAt && !v.voidedAt
    && !!v.submittedById && validPayrollApprovalPath(v, v.submittedById) && v.approvalStep === v.approvalPath.length
    && v.decisions.length === v.approvalStep && v.decisions.every((decision, step) =>
      decision.step === step && decision.action === 'approve' && decision.actorId === v.approvalPath[step]);
}

type Totals = { id: string; total: number; paid: number; unpaid: number; cancelled: number };
// A cancelled arrangement is neither a payment nor an outstanding registration.
// Project counts only, including for settlement/export grants without salary snapshot access.
async function readTotals(db: Prisma.TransactionClient, subjectId: string, domain: PayrollDomain, ids: string[]) {
  if (!ids.length) return new Map<string, Totals>();
  const rows = await db.$queryRaw<Totals[]>`
    SELECT v.id, count(*)::int AS total, count(p.employee_id)::int AS paid,
      count(r.employee_id)::int AS unpaid, count(c.employee)::int AS cancelled
    FROM payroll_versions v JOIN payroll_batches b ON b.id = v.batch_id
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.net_snapshot->'rows') = 'array'
      THEN v.net_snapshot->'rows' ELSE '[]'::jsonb END) AS person(data)
    LEFT JOIN payroll_net_payments p ON p.version_id = v.id AND p.subject_id = b.subject_id AND p.domain = b.purpose
      AND p.pay_date = v.pay_date AND p.employee_id::text = person.data->>'employeeId'
    LEFT JOIN payroll_net_reservations r ON r.version_id = v.id AND r.subject_id = b.subject_id AND r.domain = b.purpose
      AND r.tax_year = EXTRACT(YEAR FROM v.pay_date) AND r.employee_id::text = person.data->>'employeeId'
    LEFT JOIN LATERAL (SELECT DISTINCT metadata->>'employeeId' AS employee FROM payroll_events
      WHERE subject_id = b.subject_id AND batch_id = b.id AND version = v.version AND action = 'remainder_cancelled'
      AND metadata->>'versionId' = v.id::text) c ON c.employee = person.data->>'employeeId'
    WHERE v.id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))})
      AND b.subject_id = ${subjectId}::uuid AND b.purpose = ${domain} AND b.status = 'approved' AND v.status = 'approved'
      AND v.voided_at IS NULL AND v.issues = '[]'::jsonb AND v.net_snapshot->>'subjectId' = b.subject_id::text
      AND v.net_snapshot->>'domain' = b.purpose AND v.net_snapshot->>'payDate' = to_char(v.pay_date, 'YYYY-MM-DD')
      AND to_char(v.pay_date, 'YYYY-MM') = b.pay_month
    GROUP BY v.id HAVING count(*) = count(DISTINCT person.data->>'employeeId')
      AND bool_and(num_nonnulls(p.employee_id, r.employee_id, c.employee) = 1)
      AND bool_and((person.data->'result'->>'status' = 'ready') IS TRUE)`;
  return new Map(rows.map(row => [row.id, row]));
}

function hasSubmissionData(batch: Batch, subjectId: string) {
  const v = batch.versions[0];
  if (v?.status !== 'calculated' || v.gross == null || !Array.isArray(v.issues) || v.issues.length || v._count?.lines !== 0) return false;
  if (!v.netSnapshot && batch.purpose === 'validation') return true;
  try {
    assertPayrollNetShape(v.netSnapshot);
    return v.netSnapshot.domain === batch.purpose && v.netSnapshot.subjectId === subjectId
      && v.netSnapshot.payDate === v.payDate?.toISOString().slice(0, 10);
  } catch (error) {
    if (!(error instanceof ConflictException)) throw error;
    return false;
  }
}
function approvalStep(batch: Batch, scope: Scope, full: boolean, link: Link, subjectId: string): PayrollMonthlyStep {
  const v = batch.versions[0], assigned = assignedApproval(v, scope);
  const pending = batch.status === 'pending' && v?.status === 'pending' && !!v.approvalPath[v.approvalStep];
  const mine = pending && assigned && v.approvalPath[v.approvalStep] === scope.actor.id
    && scope.capabilities.includes(v.approvalStep < v.reviewerCount ? 'payroll_review' : 'payroll_approve');
  const approved = approvedBatch(batch);
  const ready = full && batch.status === 'calculated' && hasSubmissionData(batch, subjectId);
  const canSubmit = ready && scope.capabilities.includes('payroll_edit');
  const review = mine || !full && assigned;
  const to = review ? link(`/payroll/approvals/${batch.id}`, mine ? '办理工资审批' : '查看审批进度')
    : full ? link(`/payroll/batches/${batch.id}`, canSubmit ? '核对后送审' : batch.status === 'calculated' ? '查看核算' : '查看审批进度') : null;
  const detail = approved ? '已批准' : pending ? mine ? '当前节点待我办理' : '审批中'
    : batch.status === 'calculated' ? ready ? '待提交' : '核算资料待核实' : batch.status === 'approved' ? '批准记录待核实'
      : batch.status === 'returned' ? '已退回，待重算' : batch.status === 'withdrawn' ? '已撤回，待重算' : '等待核算';
  return { key: 'approval', label: '审批', to, detail, handler: mine || canSubmit ? scope.actor.name : null,
    status: approved ? 'complete' : mine || canSubmit ? 'pending' : batch.status === 'approved' ? 'unavailable' : 'waiting',
    count: approved ? 0 : pending ? v.approvalPath.length - v.approvalStep : null };
}

export async function monthlyBatchProgress(db: Prisma.TransactionClient, scope: Scope, subjectId: string,
  domain: PayrollDomain, visible: Batch[], periodReady: boolean, link: Link): Promise<PayrollBatchProgress[]> {
  const has = (cap: PayrollCapability) => scope.capabilities.includes(cap);
  const full = has('payroll_edit') || has('payroll_view'), results = has('payroll_export') || has('payroll_settle');
  const batches = visible.filter(batch => batch.purpose === domain && !['voided', 'closed'].includes(batch.status));
  const ids = full || results ? batches.filter(approvedBatch).map(batch => batch.versions[0].id) : [];
  const totals = await readTotals(db, subjectId, domain, ids);
  const publications = full && ids.length ? await db.payrollPayslipPublication.findMany({
    where: { versionId: { in: ids } }, select: { versionId: true, _count: { select: { receipts: true } } },
  }) : [];
  const published = new Map(publications.map(row => [row.versionId, row._count.receipts]));
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  return batches.map(batch => {
    const v = batch.versions[0], approved = approvedBatch(batch);
    const progress: PayrollBatchProgress = { batchId: batch.id, purpose: domain, correction: !!batch.correctionOfId,
      version: v?.version ?? null, approval: approvalStep(batch, scope, full, link, subjectId), payslip: null, payment: null };
    if (!approved || !full && !results) return progress;
    const count = totals.get(v.id), date = v.payDate?.toISOString().slice(0, 10);
    const resultPath = `/payroll/${has('payroll_view') || results ? 'results' : 'batches'}/${batch.id}`;
    if (full) {
      const publication = published.has(v.id);
      const known = !!count && (!publication || published.get(v.id) === count.total);
      const publish = known && !publication && periodReady && has('payroll_edit');
      progress.payslip = { key: 'payslip', label: '工资条', handler: publish ? scope.actor.name : null,
        status: !known ? 'unavailable' : publication ? 'complete' : publish ? 'pending' : 'waiting',
        detail: !known ? '发布记录待核实' : publication ? '已发布' : periodReady ? '未发布' : '未发布，须核对签收',
        count: known ? publication ? 0 : count.total : null,
        to: link(`/payroll/batches/${batch.id}`, publish ? '去发布工资条' : '查看发布记录') };
    }
    const future = domain === 'formal' && !!date && date > today;
    const register = !!count?.unpaid && periodReady && !future && has('payroll_settle');
    progress.payment = { key: 'payment', label: '实发登记', handler: register ? scope.actor.name : null,
      status: !count ? 'unavailable' : !count.unpaid ? 'complete' : register ? 'pending' : 'waiting',
      detail: !count ? '实发记录待核实' : `已登记 ${count.paid} 人` + (count.cancelled ? `，已撤销 ${count.cancelled} 人` : '')
        + (count.unpaid && !periodReady && has('payroll_settle') ? '，须核对签收' : count.unpaid && future ? '，未到发薪日' : ''),
      count: count?.unpaid ?? null, to: link(resultPath, register ? '去登记实发' : '查看发放进度') };
    return progress;
  });
}

export function batchSummary(key: 'approval' | 'results', items: PayrollMonthlyStep[]): PayrollMonthlyStep {
  const pending = items.filter(item => item.status === 'pending');
  const first = pending.find(item => item.to?.path.startsWith('/payroll/approvals/')) ?? pending[0] ?? items.find(item => item.status === 'unavailable')
    ?? items.find(item => item.status === 'waiting') ?? items[0];
  const approval = key === 'approval';
  return { key, label: approval ? '工资审批' : '工资结果与实发',
    status: first?.status ?? 'waiting', count: pending.length || (first?.status === 'complete' ? 0 : null),
    detail: first?.detail ?? (approval ? '等待工资核算' : '等待工资审批通过'),
    handler: first?.handler ?? null, to: first?.to ?? null };
}
