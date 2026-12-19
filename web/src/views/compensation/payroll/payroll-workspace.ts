import type { PayrollSubject } from '@/types/payroll.types';
import type { PayrollMonthlyStep, PayrollMonthlySummary } from '@/types/payroll-monthly.types';
import { preparationCompanyState, preparationHasCalculation } from './payroll-preparation';
import { stageCompanyState, type PayrollIssueCounts } from './payroll-stage-presentation';

export type WorkspaceStage = 'prepare' | 'calculate' | 'check' | 'approve' | 'finish';
export type WorkspaceSubject = PayrollSubject;
export interface WorkspaceCompany {
  subject: WorkspaceSubject;
  state: 'loading' | 'ready' | 'error';
  summary?: PayrollMonthlySummary;
  error?: string;
}
export const workspaceStages: Array<{ key: WorkspaceStage; label: string; keys: string[] }> = [
  { key: 'prepare', label: '准备资料', keys: ['roster', 'standards', 'parameters', 'attendance', 'deductions'] },
  { key: 'calculate', label: '工资总表', keys: ['calculation'] },
  { key: 'check', label: '核对结果', keys: ['reconciliation'] },
  { key: 'approve', label: '工资审批', keys: ['approval'] },
  { key: 'finish', label: '归档与发放', keys: ['results', 'reconciliation'] },
];
export function isWorkspaceStage(value: unknown): value is WorkspaceStage {
  return typeof value === 'string' && workspaceStages.some(stage => stage.key === value);
}
export function workspaceSteps(rows: WorkspaceCompany[], stage: WorkspaceStage) {
  const keys = workspaceStages.find(item => item.key === stage)!.keys;
  return rows.flatMap(company => (company.summary?.steps ?? []).filter(step => keys.includes(step.key)).map(step => ({ company, step })));
}
export function workspaceStageStatus(rows: WorkspaceCompany[], stage: WorkspaceStage, issueCounts?: PayrollIssueCounts): { label: string; tone: 'neutral' | 'complete' | 'pending' | 'waiting' | 'attention' } {
  if (!rows.length) return { label: '暂无范围', tone: 'neutral' };
  if (rows.some(row => row.state === 'loading')) return { label: '读取中', tone: 'neutral' };
  if (rows.some(row => row.state === 'error')) return { label: '待核实', tone: 'attention' };
  const steps = workspaceSteps(rows, stage).map(row => row.step);
  if (stage === 'prepare' && rows.every(row => preparationCompanyState(row, 'roster').canAct)) {
    return { label: '待核对名单', tone: 'pending' };
  }
  if (stage !== 'prepare') {
    const states = rows.map(company => stageCompanyState(company, stage, issueCounts));
    if (states.some(row => row.status === 'unavailable')) return { label: '待核实', tone: 'attention' };
    if (states.every(row => row.status === 'restricted')) return { label: '暂无事项', tone: 'neutral' };
    if (states.some(row => row.issueCount)) return { label: '有待核对', tone: 'attention' };
    if (states.some(row => row.canAct)) return { label: '待我办理', tone: 'pending' };
    if (states.some(row => row.showPreparation)) return { label: '待准备', tone: 'waiting' };
    if (states.some(row => row.statusLabel === '仅查看')) return { label: '仅查看', tone: 'neutral' };
    if (states.some(row => row.statusLabel === '待他人办理')) return { label: '待他人办理', tone: 'waiting' };
    if (stage === 'approve') {
      if (states.every(row => row.statusLabel === '历史对账')) return { label: '无需审批', tone: 'neutral' };
      if (states.every(row => row.item?.key === 'results')) return { label: '结果可查', tone: 'neutral' };
      if (states.some(row => row.item?.key === 'results')) return { label: '部分可查', tone: 'neutral' };
    }
    if (states.some(row => row.status === 'waiting')) {
      return { label: states.every(row => row.statusLabel === '等待核算') ? '等待核算' : '等待中', tone: 'waiting' };
    }
  }
  if (stage === 'check' && !steps.length) {
    const calculations = workspaceSteps(rows, 'calculate');
    const awaitingCalculation = calculations.filter(({ step }) => ['pending', 'blocked'].includes(step.status));
    if (awaitingCalculation.length === rows.length && awaitingCalculation.every(({ step }) => step.to?.path === '/payroll/batches')) {
      return { label: '尚未核算', tone: 'waiting' };
    }
    if (awaitingCalculation.length) return { label: '等待核算', tone: 'waiting' };
  }
  if (!steps.length) return { label: stage === 'check' ? '查看核对' : '按授权查看', tone: 'neutral' };
  if (stage === 'prepare' && steps.some(step => step.status !== 'complete') && preparationHasCalculation(rows)) {
    return { label: '已就绪', tone: 'complete' };
  }
  if (steps.some(step => step.status === 'unavailable')) return { label: '待核实', tone: 'attention' };
  if (steps.some(step => step.status === 'blocked')) return { label: '待补齐', tone: 'attention' };
  if (steps.some(step => step.status === 'pending')) return { label: '待办', tone: 'pending' };
  if (steps.some(step => step.status === 'waiting')) return { label: '等待中', tone: 'waiting' };
  if (rows.some(row => !workspaceSteps([row], stage).length)) return { label: '按授权查看', tone: 'neutral' };
  return { label: '已完成', tone: 'complete' };
}
export function preferredWorkspaceStage(rows: WorkspaceCompany[]): WorkspaceStage {
  const approvalOnly = rows.length > 0 && rows.every(({ subject }) =>
    subject.capabilities.some(capability => capability === 'payroll_approve' || capability === 'payroll_review')
    && subject.capabilities.every(capability => ['payroll_approve', 'payroll_review', 'payroll_view'].includes(capability)));
  if (approvalOnly) {
    if (rows.some(row => stageCompanyState(row, 'check').canAct)) return 'check';
    return 'approve';
  }
  for (const stage of ['prepare', 'calculate', 'check', 'approve', 'finish'] as const) {
    if (stage === 'prepare' && preparationHasCalculation(rows)) continue;
    if (workspaceSteps(rows, stage).some(row => row.step.status !== 'complete')) return stage;
  }
  return workspaceSteps(rows, 'calculate').length ? 'calculate' : 'prepare';
}
export function workspaceItems(rows: WorkspaceCompany[], stage: WorkspaceStage, includeComplete: boolean) {
  return workspaceSteps(rows, stage).filter(({ step }) => includeComplete || step.status !== 'complete').map(({ company, step }) => ({
    ...step, id: `${company.subject.id}:${step.key}`, subjectId: company.subject.id, companyName: company.subject.name,
    handler: step.status === 'complete' ? '' : step.handler || '办理人待核实',
    countText: step.status === 'complete' || step.count === null || step.count === 0 ? '' : `待处理 ${step.count}${['roster', 'standards', 'deductions'].includes(step.key) ? '人' : ['parameters', 'approval'].includes(step.key) ? '份' : '项'}`,
  }));
}
export function workspaceLink(step: Pick<PayrollMonthlyStep, 'to'>, subjectId: string, month: string) {
  return step.to ? { path: step.to.path, query: { ...step.to.query, subjectId, month } } : null;
}

export function workspaceTaskGroups(rows: WorkspaceCompany[], stage: WorkspaceStage, includeComplete: boolean) {
  const items = workspaceItems(rows, stage, true);
  const failures = rows.filter(row => row.state === 'error');
  return workspaceStages.find(item => item.key === stage)!.keys.flatMap(key => {
    const matching = items.filter(item => item.key === key);
    if (!matching.length || !includeComplete && !failures.length && matching.every(item => item.status === 'complete')) return [];
    const unavailable = failures.map(company => ({
      key, id: `${company.subject.id}:${key}`, subjectId: company.subject.id, companyName: company.subject.name,
      label: matching[0]!.label, status: 'unavailable' as const, detail: company.error || '公司状态尚未读到，请重试核实',
      count: null, handler: '', countText: '', to: null,
    }));
    return [{ key, label: matching[0]!.label, items: [...matching, ...unavailable] }];
  });
}
