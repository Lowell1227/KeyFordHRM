import type { PayrollSubject } from '@/types/payroll.types';
import type { WorkspaceCompany } from './payroll-workspace';
import { preparationCompanyState, preparationPrimary } from './payroll-preparation';

// Responsibilities are a description of the selected scope. Each action still uses
// the company's own authorization and the current server-provided task.
export function monthlyResponsibilities(subjects: PayrollSubject[]) {
  const has = (capability: string) => subjects.some(subject => subject.capabilities.includes(capability));
  const editor = has('payroll_edit');
  const attendance = has('attendance_edit') || has('attendance_seal');
  const results = has('payroll_settle') || has('payroll_export');
  const reviewer = has('payroll_parameter_review');
  const approver = has('payroll_approve') || has('payroll_review');
  const roles = [
    editor && '工资经办',
    !editor && attendance && '考勤经办',
    !editor && results && '发放经办',
    reviewer && '资料审核',
    has('payroll_review') && '工资复核',
    has('payroll_approve') && '工资审批',
  ].filter(Boolean);
  return {
    label: roles.length ? roles.join('、') : '工资查看',
    operator: editor || attendance || results,
    reviews: reviewer || approver,
    reviewer, approver,
  };
}

export function monthlyPreparationAction(rows: WorkspaceCompany[]) {
  const primary = preparationPrimary(rows);
  if (!primary?.to) return;
  const roster = primary.key === 'roster';
  const rosterCount = roster ? rows.filter(row => preparationCompanyState(row, 'roster').canAct).length : 0;
  const combined = rosterCount > 1 && rosterCount === rows.length;
  const notes: Record<string, string> = {
    roster: '核对入离职、跨公司和归属未定人员。有变更的资料提交主管审核。',
    standards: primary.detail,
    deductions: '按已核实的发薪日核对个人缴费和个税资料，变更后提交主管审核。',
    parameters: '审核变更内容。通过后由经办人继续，退回时注明原因。',
    attendance: '核对考勤异常和在途审批，完成后由有权限的人员封账。',
    calculation: primary.to.path === '/payroll/batches' ? '新建核算批次，再点「核算」填写发薪日。' : '在核算批次中核实发薪日，再核对同一天的扣缴资料。',
  };
  return {
    primary, combined,
    label: combined ? '核对本月名单' : primary.to.label,
    title: combined ? rosterCount + ' 家公司待核对发薪名单' : primary.companyName,
    note: notes[primary.key] || primary.detail,
  };
}

export function monthlyCalculationBatches(rows: WorkspaceCompany[], month: string) {
  const batches: Record<string, string> = {};
  for (const row of rows) {
    if (row.state !== 'ready' || row.summary?.subjectId !== row.subject.id || row.summary.month !== month) continue;
    const calculations = row.summary.steps.filter(step => step.key === 'calculation');
    if (calculations.length !== 1) continue;
    const id = /^\/payroll\/batches\/([\w-]+)$/.exec(calculations[0]?.to?.path ?? '')?.[1];
    if (id) batches[row.subject.id] = id;
  }
  return batches;
}
