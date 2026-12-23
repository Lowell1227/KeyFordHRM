import type { PayrollMonthlyLink, PayrollMonthlyStatus, PayrollMonthlyStep } from '@/types/payroll-monthly.types';
import type { WorkspaceCompany, WorkspaceStage } from './payroll-workspace';
import { preparationHasCalculation, preparationNextState } from './payroll-preparation';

export type PayrollTaskStage = 'calculate' | 'check' | 'approve' | 'finish';
export type PayrollIssueCounts = Readonly<Record<string, number>>;
export type StageTaskItem = PayrollMonthlyStep & { id: string; subjectId: string; companyName: string; handler: string; countText: string };
type StageCompanyStatus = PayrollMonthlyStatus | 'loading' | 'restricted' | 'no_task';
export interface StageCompanyRow {
  id: string; companyName: string; status: StageCompanyStatus; statusLabel: string; detail: string;
  handler: string; roleHelp: string; actionLabel: string; canAct: boolean; item: StageTaskItem | null;
  returnToCalculation?: boolean;
  showPreparation?: boolean;
  issueCount?: number;
}
const statusLabels: Record<PayrollMonthlyStatus, string> = { complete: '已完成', pending: '待办', blocked: '待办', waiting: '等待中', unavailable: '待核实' };
const compactActionLabels: Record<string, string> = {
  建立核算批次: '新建批次', 查看核算版本: '查看核算', 办理工资审批: '审批工资', 查看工资流程: '查看流程',
  办理工资结果: '办理结果', 核对历史实付: '核对实付', 办理首月签收: '首月签收',
};
const definitions = {
  calculate: { heading: '公司工资计算', whatToDo: '按公司打开原工资计算记录，计算或重算本月工资；人员和金额在本步工资总表统一核对。', completionSignal: '各公司有完整的税后核算版本，待核问题已处理；原记录办理时仍会重验来源。' },
  check: { heading: '公司对账与核对', whatToDo: '核对待核人员和计算来源；历史对账还须补齐实付、实际扣缴及差异依据，再提交独立首月签收。', completionSignal: '待核问题已处理；历史对账以当前有效的首月签收记录为准，无待办不代表全部已核对。' },
  approve: { heading: '公司工资审批', whatToDo: '查看各公司的提交和审批事项；只有当前分配给你的节点，才在原工资流程办理审批。', completionSignal: '各公司当前工资版本明确显示已批准；暂无待我审批不等于工资已批准。' },
  finish: { heading: '公司结果办理', whatToDo: '按公司打开原工资结果详情，按授权下载工资表、发布工资条或登记实际付款；历史对账仅查看签收与归档记录。', completionSignal: '以原结果的实际办理记录和历史签收状态为准；批准、下载和工资条发布分别记录，实际付款须据实登记。' },
};
function validSummary(company: WorkspaceCompany): boolean {
  const summary = company.summary;
  return company.state === 'ready' && !!summary && summary.subjectId === company.subject.id
    && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(summary.month) && Array.isArray(summary.steps);
}
function stepKey(company: WorkspaceCompany, stage: PayrollTaskStage): string {
  return stage === 'calculate' ? 'calculation' : stage === 'approve' ? 'approval'
    : stage === 'check' || company.summary?.purpose === 'reconciliation' ? 'reconciliation' : 'results';
}
function validLink(to: PayrollMonthlyLink | null, company: WorkspaceCompany, key: string): to is PayrollMonthlyLink {
  const sections = key === 'results' ? ['results', 'batches'] : key === 'calculation' ? ['batches'] : ['batches', 'approvals'];
  return !!to && typeof to.label === 'string' && !!to.label.trim() && typeof to.path === 'string'
    && (key !== 'results' || !to.path.startsWith('/payroll/batches') ||
      (company.subject.capabilities.some(cap => ['payroll_view', 'payroll_edit'].includes(cap)) && /^\/payroll\/batches\/[\w-]+$/.test(to.path)))
    && sections.some(section => to.path === `/payroll/${section}` || new RegExp(`^/payroll/${section}/[^/?#]+$`).test(to.path))
    && !!to.query && typeof to.query === 'object' && !Array.isArray(to.query) && Object.values(to.query).every(value => typeof value === 'string')
    && to.query.subjectIds === undefined && (to.query.subjectId === undefined || to.query.subjectId === company.subject.id)
    && (to.query.month === undefined || to.query.month === company.summary?.month);
}
function completionLabel(key: string) {
  return key === 'calculation' ? '已核算' : key === 'reconciliation' ? '已签收' : key === 'approval' ? '已批准' : '已办结';
}
function canHandle(company: WorkspaceCompany, step: PayrollMonthlyStep, to: PayrollMonthlyLink | null): boolean {
  if (!to || !['pending', 'blocked'].includes(step.status)) return false;
  const has = (capability: string) => company.subject.capabilities.includes(capability as typeof company.subject.capabilities[number]);
  if (step.key === 'calculation') return has('payroll_edit');
  if (step.key === 'results') return has('payroll_edit') || has('payroll_export') || has('payroll_settle');
  if (step.detail?.includes('待我办理')) return has('payroll_review') || has('payroll_approve');
  return has('payroll_edit') && (to.path === '/payroll/batches' || to.path.startsWith('/payroll/batches/'));
}
function roleHelp(company: WorkspaceCompany, step: PayrollMonthlyStep, to: PayrollMonthlyLink | null): string {
  if (step.status === 'complete') return '';
  if (step.status === 'waiting') return '等待指定人员继续办理。';
  if (step.status === 'unavailable') return to ? '请先核对原记录中的当前状态。' : '请刷新后核实当前状态。';
  if (!to) return '暂无办理入口，请核对当前进度和权限。';
  if (step.status === 'pending' && step.detail?.includes('待我办理')) return company.subject.capabilities.some(capability => ['payroll_review', 'payroll_approve'].includes(capability))
    ? '当前节点待你办理，请打开原记录核对后操作。' : '当前审批授权需核对，请由指定且有权的办理人在原记录操作。';
  if (step.key === 'calculation' && !company.subject.capabilities.includes('payroll_edit')) return '核算由已授权经办人办理；当前可查看计算记录。';
  return '';
}
// Results can be visible to the operator even when the approval node is not.
// Never turn a result into an approval, or substitute a different batch.
function hasResultOnly(company: WorkspaceCompany): boolean {
  const { purpose, steps } = company.summary!;
  if (!['formal', 'validation'].includes(purpose) || steps.some(step => step.key === 'approval')
    || !hasNextStageSource(company, 'results', ['pending', 'complete'])) return false;
  const path = steps.find(step => step.key === 'results')!.to!.path;
  if (!/^\/payroll\/results\/[\w-]+$/.test(path)) return false;
  if (!steps.some(step => step.key === 'calculation')) return true;
  return hasNextStageSource(company, 'calculation', ['complete'])
    && steps.find(step => step.key === 'calculation')!.to!.path === path.replace('/results/', '/batches/');
}
function calculationGuidance(company: WorkspaceCompany, base: StageCompanyRow, issueCounts?: PayrollIssueCounts): StageCompanyRow | undefined {
  if (!hasNextStageSource(company, 'calculation', ['pending', 'blocked', 'complete'])) return;
  const calculation = company.summary!.steps.find(step => step.key === 'calculation')!;
  if (calculation.to!.path === '/payroll/batches') {
    if (company.subject.capabilities.includes('payroll_edit') && !preparationHasCalculation([company])) {
      return { ...base, status: 'waiting', statusLabel: '待准备', detail: '先到第1步核对资料和发薪日。', showPreparation: true };
    }
    return;
  }
  const issueCount = issueCounts?.[company.subject.id];
  if (!issueCount || !Number.isSafeInteger(issueCount) || issueCount < 1) return;
  const canAct = company.subject.capabilities.includes('payroll_edit');
  if (calculation.status === 'complete') return { ...base, status: 'blocked', statusLabel: '待核对', issueCount, canAct,
    detail: `${issueCount} 人的结果或来源待核实，请查看问题及当前批次状态。` };
  return { ...base, status: 'blocked', statusLabel: canAct ? '待我办理' : '仅查看', canAct, issueCount,
    detail: canAct ? `${issueCount} 人待核对，处理后重新核算。` : `${issueCount} 人待核对，由工资经办人处理。` };
}
export function stageCompanyState(company: WorkspaceCompany, stage: PayrollTaskStage, issueCounts?: PayrollIssueCounts): StageCompanyRow {
  const base: StageCompanyRow = { id: company.subject.id, companyName: company.subject.name, status: 'unavailable', statusLabel: '待核实', detail: '', handler: '', roleHelp: '', actionLabel: '', canAct: false, item: null };
  if (company.state === 'loading') return { ...base, status: 'loading', statusLabel: '读取中', detail: '正在读取本公司当前阶段状态。' };
  if (company.state === 'error') return { ...base, detail: company.error || '本公司状态读取失败，请刷新后核实。' };
  if (!validSummary(company)) return { ...base, detail: '本公司当前阶段状态尚未核实，请刷新后核对。' };
  const key = stepKey(company, stage), steps = company.summary!.steps.filter(step => step.key === key);
  if (stage === 'approve' && company.summary!.purpose === 'reconciliation') return { ...base, status: 'no_task', statusLabel: '历史对账', detail: '历史对账不进入工资审批。请在「核对结果」办理实付对账和首月签收。' };
  if (stage === 'check' && !steps.length && company.summary!.purpose !== 'reconciliation') {
    const guidance = calculationGuidance(company, base, issueCounts);
    if (guidance) return guidance;
  }
  if (!steps.length) {
    if (stage === 'approve' && hasResultOnly(company)) {
      const result = stageCompanyState(company, 'finish');
      return { ...base, status: 'no_task', statusLabel: '结果可查', detail: '可查看本批工资结果和发放进度。',
        item: result.item, actionLabel: '查看发放进度' };
    }
    if (stage === 'check' && company.summary!.purpose !== 'reconciliation') {
      const calculations = company.summary!.steps.filter(step => step.key === 'calculation');
      if (!calculations.length && !company.subject.capabilities.some(capability => ['payroll_view', 'payroll_edit'].includes(capability))) {
        return { ...base, status: 'restricted', statusLabel: '暂无事项', detail: '当前没有可查看的工资核算记录。' };
      }
      if (calculations.length !== 1) return { ...base, detail: '本公司工资核算状态待核实，请重新读取后查看。' };
      const calculation = calculations[0]!;
      if (calculation.status === 'complete') return { ...base, status: 'no_task', statusLabel: '查看核对', detail: '可取消「只看待核对」，逐人查看计算依据。' };
      if (['pending', 'blocked'].includes(calculation.status)) {
        const to = validLink(calculation.to, company, 'calculation') ? calculation.to : null;
        return { ...base, status: 'no_task', statusLabel: to?.path === '/payroll/batches' ? '尚未核算' : '核算待完成',
          detail: '本公司尚无可核对的完整工资结果，请先到第2步完成工资核算。',
          returnToCalculation: !!to && company.subject.capabilities.some(capability => ['payroll_view', 'payroll_edit'].includes(capability)) };
      }
      return { ...base, detail: '本公司工资核算状态待核实，请重新读取后查看。' };
    }
    if (['approve', 'finish'].includes(stage) && hasNextStageSource(company, 'calculation', ['pending', 'blocked'])) {
      return { ...base, status: 'waiting', statusLabel: '等待核算', detail: '本公司尚未完成工资核算。' };
    }
    return { ...base, status: 'restricted', statusLabel: '暂无事项', detail: stage === 'finish' ? '当前没有可查看的发放结果。' : '当前环节暂无待办。' };
  }
  if (steps.length !== 1 || !Object.prototype.hasOwnProperty.call(statusLabels, steps[0]!.status)) return { ...base, detail: '本步来源状态不明确，请刷新并核对原记录。' };
  const step = steps[0]!, to = validLink(step.to, company, key) ? step.to : null;
  const canAct = canHandle(company, step, to), needsHandler = ['pending', 'blocked'].includes(step.status) && !canAct;
  const handler = step.status === 'complete' ? '' : step.handler?.trim() || '';
  const countText = step.status !== 'complete' && Number.isInteger(step.count) && step.count! > 0 ? `待处理 ${step.count}${key === 'approval' ? '份' : '项'}` : '';
  const item: StageTaskItem = { ...step, to, id: `${company.subject.id}:${key}`, subjectId: company.subject.id, companyName: company.subject.name, handler, countText };
  if (stage === 'calculate') {
    const guidance = calculationGuidance(company, base, issueCounts);
    if (guidance) return guidance.showPreparation ? guidance : { ...guidance, item, actionLabel: '查看核算' };
  }
  if (stage === 'approve' && step.status === 'pending' && !step.detail?.includes('待我办理')
    && hasNextStageSource(company, 'calculation', ['pending', 'blocked'])) {
    return { ...base, status: 'waiting', statusLabel: '等待核算', detail: '本公司完成核算后才能提交审批。', item, actionLabel: to ? '查看流程' : '' };
  }
  const actionLabel = !to ? '' : needsHandler ? key === 'calculation' ? '查看核算' : key === 'results' ? '查看结果' : key === 'approval' ? '查看流程' : '查看对账' : compactActionLabels[to.label] || to.label;
  const statusLabel = step.status === 'complete' ? completionLabel(key) : needsHandler ? to ? '仅查看' : '待他人办理'
    : canAct ? '待我办理' : statusLabels[step.status];
  const detail = needsHandler && step.detail?.includes('待我办理') ? '请核对当前审批权限。' : step.detail;
  return { ...base, status: step.status, statusLabel, detail,
    handler, roleHelp: roleHelp(company, step, to) || (needsHandler && to ? '当前可查看原记录，后续操作由有权人员办理。' : ''), actionLabel, canAct, item };
}
export function payrollStagePresentation(companies: WorkspaceCompany[], stage: PayrollTaskStage, issueCounts?: PayrollIssueCounts) {
  const rows = companies.map(company => stageCompanyState(company, stage, issueCounts));
  const completeCount = rows.filter(row => row.status === 'complete').length;
  const pendingCount = rows.filter(row => row.canAct).length;
  const other = [
    ['waiting', '等待中'], ['loading', '读取中'], ['unavailable', '待核实'],
  ].flatMap(([status, label]) => {
    const count = rows.filter(row => row.status === status).length;
    return count ? [`${label} ${count}家`] : [];
  });
  for (const label of ['待他人办理', '仅查看', '结果可查']) {
    const count = rows.filter(row => row.statusLabel === label).length;
    if (count) other.push(`${label} ${count}家`);
  }
  const hasKnownTasks = rows.some(row => ['complete', 'pending', 'blocked', 'waiting'].includes(row.status));
  const historical = companies.length > 0 && companies.every(company => validSummary(company) && company.summary!.purpose === 'reconciliation');
  const formal = companies.length > 0 && companies.every(company => validSummary(company) && company.summary!.purpose !== 'reconciliation');
  const definition = definitions[stage];
  const whatToDo = historical && stage === 'approve' ? '本月仅作历史对账，不进行工资批次审批；独立首月签收在“核对结果”办理。'
    : historical && stage === 'check' ? '逐人补齐历史实付、实际扣缴及差异依据，再按公司提交独立首月签收。'
      : historical && stage === 'finish' ? '查看各公司历史实付对账与首月签收记录后归档；本月不重复付款、不发布正式工资条。'
        : formal && stage === 'check' ? '逐人处理待核问题，核对计算来源和本批结果；需要更改时返回原工资计算记录办理。'
          : formal && stage === 'finish' ? '按公司打开原工资结果详情，按授权下载工资表、发布工资条或登记实际付款。' : definition.whatToDo;
  const completionSignal = historical && (stage === 'check' || stage === 'finish') ? '各公司当前有效的历史实付对账已完成独立首月签收，原记录与依据保留。'
    : historical && stage === 'approve' ? '历史对账在“核对结果”完成独立首月签收，不以工资审批空列表代替签收。'
      : formal && stage === 'check' ? '本批待核问题已处理，计算来源和差异依据已核对；不能只凭空列表认定核对完成。'
        : formal && stage === 'finish' ? '以原工资结果的实际办理记录为准；批准、下载和工资条发布分别记录，实际付款须据实登记。' : definition.completionSignal;
  return { ...definition, whatToDo, completionSignal, rows, pendingCount, completeCount, other, hasKnownTasks,
    emptyText: '请选择发薪公司后查看本步事项。' };
}
function hasNextStageSource(company: WorkspaceCompany, key: string, statuses: PayrollMonthlyStatus[]): boolean {
  const steps = company.summary!.steps.filter(step => step.key === key);
  if (steps.length !== 1 || !statuses.includes(steps[0]!.status) || !validLink(steps[0]!.to, company, key)) return false;
  const step = steps[0]!, path = step.to!.path;
  const capabilities = key === 'results' ? path.startsWith('/payroll/batches/') ? ['payroll_edit', 'payroll_view'] : ['payroll_view', 'payroll_export', 'payroll_settle']
    : path === '/payroll/approvals' || path.startsWith('/payroll/approvals/') ? ['payroll_review', 'payroll_approve']
      : ['payroll_view', 'payroll_edit'];
  return company.subject.capabilities.some(capability => capabilities.includes(capability));
}
export function payrollStageNext(companies: WorkspaceCompany[], stage: WorkspaceStage, issueCounts?: PayrollIssueCounts): { stage: PayrollTaskStage; message: string; disabled?: true } | undefined {
  if (!['prepare', 'calculate', 'check', 'approve'].includes(stage)) return undefined;
  const allHistorical = companies.length > 0 && companies.every(company => validSummary(company) && company.summary!.purpose === 'reconciliation');
  const destination: PayrollTaskStage = stage === 'prepare' ? 'calculate'
    : stage === 'calculate' ? 'check' : stage === 'check' && !allHistorical ? 'approve' : 'finish';
  const blocked = (message: string) => ({ stage: destination, message, disabled: true } as const);
  if (!companies.length) return blocked('请选择要办理的发薪公司。');
  if (companies.some(company => company.state === 'loading')) return blocked('正在读取所选公司的办理状态。');
  if (companies.some(company => !validSummary(company))) return blocked('部分公司状态待核实，请刷新后查看。');
  const first = companies[0]!.summary!;
  if (!['formal', 'reconciliation', 'validation'].includes(first.purpose)
    || companies.some(company => company.summary!.month !== first.month || company.summary!.purpose !== first.purpose)
    || new Set(companies.map(company => company.subject.id.toLowerCase())).size !== companies.length) {
    return blocked('所选公司办理范围不一致，请核对公司和批次用途。');
  }
  if (stage === 'prepare') {
    const { ready, detail } = preparationNextState(companies);
    return ready ? { stage: destination, message: detail } : blocked(detail);
  }
  const everySource = (key: string, statuses: PayrollMonthlyStatus[]) => companies.every(company => hasNextStageSource(company, key, statuses));
  const hasPendingCalculation = companies.some(company => company.summary!.steps.some(step =>
    step.key === 'calculation' && ['pending', 'blocked', 'waiting'].includes(step.status)));
  const calculated = everySource('calculation', ['complete']);
  if ((!calculated && stage === 'calculate') || (stage === 'check' && !allHistorical)) {
    const rows = companies.map(company => stageCompanyState(company, stage, issueCounts));
    if (rows.some(row => row.issueCount)) return blocked(calculated ? '当前批次仍有人员待核对，请先查看问题。' : rows.some(row => row.issueCount && row.canAct)
      ? '请点「查看问题」，处理后重新核算。' : '可查看待核问题，等待经办人处理。');
    if (rows.some(row => row.showPreparation)) return blocked('请先在「准备资料」核对缺项和发薪日。');
  }
  if (stage === 'calculate') {
    return calculated
      ? { stage: 'check', message: '所选公司已核算。请核对人员、金额和计算依据。' }
      : blocked(hasPendingCalculation ? '所选公司完成工资核算后，可进入核对结果。' : '当前没有可核实的工资核算记录。');
  }
  if (stage === 'check') {
    if (allHistorical) {
      return everySource('reconciliation', ['complete'])
        ? { stage: 'finish', message: '历史对账已签收，可查看归档记录。' }
        : blocked('历史对账签收完成后，可查看归档记录。');
    }
    if (!calculated) return blocked(hasPendingCalculation ? '请先完成所选公司的工资核算。' : '当前没有可核实的工资核算记录。');
    if (!companies.every(company => hasNextStageSource(company, 'approval', ['pending', 'waiting', 'complete']) || hasResultOnly(company))) {
      return blocked('请先核实当前工资审批进度。');
    }
    return { stage: 'approve', message: '核对人员、金额和计算依据后，进入工资审批查看办理状态。' };
  }
  if (allHistorical) return blocked('请在「核对结果」办理历史对账签收。');
  const visible = companies.filter(company => hasResultOnly(company) ||
    (hasNextStageSource(company, 'approval', ['complete']) && hasNextStageSource(company, 'results', ['pending', 'complete'])));
  if (visible.length && visible.length < companies.length) return blocked(`${visible.length} 家可在「归档与发放」查看结果，其余公司请核对上方进度。`);
  if (visible.length === companies.length) return { stage: 'finish', message: everySource('approval', ['complete'])
    ? '所选公司工资已批准，可查看工资结果。' : '所选公司均可查看工资结果和发放进度。' };
  if (!everySource('approval', ['complete'])) {
    if (hasPendingCalculation) return blocked('先完成工资核算并提交审批。');
    return blocked(everySource('approval', ['pending', 'waiting', 'complete'])
      ? '所选公司工资审批通过后，可进入归档与发放。'
      : '当前没有可查看的发放结果。');
  }
  return blocked('当前没有可查看的工资结果。');
}
function sameLink(left: PayrollMonthlyLink, right: PayrollMonthlyLink): boolean {
  const query = (value: Record<string, string>) => Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return left.path === right.path && left.label === right.label && JSON.stringify(query(left.query)) === JSON.stringify(query(right.query));
}
export function currentStageTask(companies: WorkspaceCompany[], stage: PayrollTaskStage, candidate: StageTaskItem, suspended: boolean): StageTaskItem | undefined {
  if (suspended || !candidate.to) return undefined;
  const company = companies.find(row => row.subject.id === candidate.subjectId);
  if (!company) return undefined;
  const current = stageCompanyState(company, stage).item;
  return current?.key === candidate.key && current.to && sameLink(current.to, candidate.to) ? current : undefined;
}
