import type { PayrollMonthlyLink, PayrollMonthlyStatus, PayrollMonthlyStep } from '@/types/payroll-monthly.types';
import type { WorkspaceCompany } from './payroll-workspace';

export type PreparationKey = 'roster' | 'standards' | 'deductions' | 'attendance';
export type PreparationTaskItem = PayrollMonthlyStep & {
  id: string; subjectId: string; companyName: string; handler: string; countText: string;
};
export const preparationTopics: Array<{
  key: PreparationKey; title: string; prepare: string; where: string; done: string; flow?: string[];
}> = [
  { key: 'roster', title: '工资规则与发薪名单',
    prepare: '核对本月入离职、跨公司及发薪归属，准备完整月工作日日历和已核定的计薪口径。',
    where: '工资资料 → 工资规则',
    done: '规则与名单经主管审核发布；系统形成已审发薪范围，日期和归属冲突已核对。',
    flow: ['在「工资规则」设置或核对本月资料，保存草稿后点「提交主管审核」。', '主管审核发布后形成发薪名单，再录个人工资标准；未定归属不会自动纳入计薪。'] },
  { key: 'standards', title: '个人工资与绩效',
    prepare: '逐人核对固定月标准、适用日期及绩效是否含在月薪；另计绩效填写已核定金额和依据。',
    where: '工资资料 → 工资标准；另计人工绩效在工资规则中填写',
    done: '本月个人标准与适用绩效均已完成主管审核，并覆盖实际计薪日期。' },
  { key: 'deductions', title: '社保、公积金、个税与期初',
    prepare: '核实实际发薪日，逐人准备个人社保、公积金、个税扣除及本年累计期初和依据，未知值不能默认填0。累计期初是本次发薪前已有的累计收入、扣除和已缴个税。',
    where: '社保、公积金与个税 → 人员与发薪日、个人缴费、个税与累计',
    done: '资料审核后，系统会在计算实发工资时检查社保、公积金和个税资料。检查通过后，此项显示完成。' },
  { key: 'attendance', title: '考勤核对与封账',
    prepare: '按已审名单和日历读取本月考勤，核对漏取、补卡、请假和加班终审记录，处理缺项与例外。',
    where: '考勤核对',
    done: '本月应核对的人日完整覆盖、待核问题处理完毕，并由获授权人员封账。' },
];
const preparationKeys = [...preparationTopics.map(topic => topic.key), 'parameters'];
const statuses: PayrollMonthlyStatus[] = ['complete', 'pending', 'blocked', 'waiting', 'unavailable'];
const auditedDeductions = '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初';
const undatedDeductions = '先核实实际发放日，再维护对应扣缴及期初资料';
const undatedParameters = '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成';
export type PreparationDecision = 'you' | 'waiting' | 'complete' | 'authorized-person' | 'verify';
export interface PreparationCompanyState {
  subjectId: string; companyName: string; status: PayrollMonthlyStatus | 'loading' | 'restricted';
  statusLabel: string; detail: string; handler: string; countText: string; contact: string; item: PreparationTaskItem | null;
  decision: PreparationDecision; canAct: boolean; actionLabel: string;
}
function validSummary(company: WorkspaceCompany) {
  return company.state === 'ready' && company.summary?.subjectId === company.subject.id && Array.isArray(company.summary.steps);
}
function validLink(link: PayrollMonthlyLink | null | undefined, company: WorkspaceCompany): link is PayrollMonthlyLink {
  return !!link && typeof link.path === 'string' && link.path.startsWith('/payroll/')
    && typeof link.label === 'string' && !!link.label.trim() && !!link.query && !Array.isArray(link.query)
    && Object.values(link.query).every(value => typeof value === 'string')
    && (!link.query.subjectId || link.query.subjectId === company.subject.id)
    && (!link.query.month || link.query.month === company.summary?.month);
}
function sourceStep(company: WorkspaceCompany, key: string): PayrollMonthlyStep | undefined {
  if (!validSummary(company)) return undefined;
  const steps = company.summary!.steps.filter(step => step.key === key);
  return steps.length === 1 && statuses.includes(steps[0]!.status) ? steps[0] : undefined;
}
function availableTask(company: WorkspaceCompany, step: PayrollMonthlyStep): PreparationTaskItem {
  return { ...step, to: validLink(step.to, company) ? step.to : null, id: `${company.subject.id}:${step.key}`,
    subjectId: company.subject.id, companyName: company.subject.name, handler: step.handler?.trim() || '', countText: '' };
}
function has(company: WorkspaceCompany, capability: string) { return company.subject.capabilities.includes(capability); }
function nonblockingCandidates(company: WorkspaceCompany, step: PayrollMonthlyStep) {
  const included = company.summary?.roster?.included;
  return step.key === 'roster' && step.status === 'pending' && Number.isInteger(included) && included! > 0
    && /^\d+名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪$/.test(step.detail);
}
function sharedRosterCandidates(company: WorkspaceCompany, step: PayrollMonthlyStep): number | undefined {
  const roster = company.summary?.roster;
  if (step.key !== 'roster' || step.status !== 'pending' || roster?.scopeCoverage !== 'all_candidates') return undefined;
  const match = /^(\d+)名候选待核对，不作为本主体阻断；未定归属不会自动纳入计薪$/.exec(step.detail);
  if (!match || !Number.isInteger(roster.included) || roster.included! < 0 || !Number.isInteger(roster.unassigned)
    || !Number.isInteger(roster.conflict) || roster.unassigned! < 0 || roster.conflict! < 0) return undefined;
  const count = Number(match[1]);
  return count > 0 && count === step.count && count === roster.unassigned! + roster.conflict! ? count : undefined;
}
function auditedAwaitingCalculation(step: PayrollMonthlyStep) {
  return step.key === 'deductions' && step.status === 'blocked' && step.count === 0 && step.detail === auditedDeductions;
}
function canHandle(company: WorkspaceCompany, step: PayrollMonthlyStep): boolean {
  if (!validLink(step.to, company) || !['pending', 'blocked'].includes(step.status)) return false;
  if (step.key === 'attendance') return has(company, step.status === 'pending' ? 'attendance_seal' : 'attendance_edit');
  if (step.key === 'parameters') return step.status === 'pending' && has(company, 'payroll_parameter_review');
  return ['roster', 'standards', 'deductions'].includes(step.key) && has(company, 'payroll_edit');
}
function viewLabel(key: string) {
  return ({ roster: '查看规则与名单', standards: '查看工资资料', deductions: '查看扣缴资料', attendance: '查看考勤', parameters: '查看审核记录' } as Record<string, string>)[key] || '查看资料';
}
export function preparationCompanyState(company: WorkspaceCompany, key: string): PreparationCompanyState {
  const base = { subjectId: company.subject.id, companyName: company.subject.name, handler: '', countText: '', contact: '', item: null, decision: 'verify' as PreparationDecision, canAct: false, actionLabel: '' };
  if (company.state === 'loading') return { ...base, status: 'loading', statusLabel: '正在读取', detail: '正在读取本月资料。' };
  if (company.state === 'error') return { ...base, status: 'unavailable', statusLabel: '读取失败', detail: company.error || '本公司状态读取失败，请重试。' };
  if (!validSummary(company)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '本公司资料状态待核实，请重新读取。' };
  const steps = company.summary!.steps.filter(step => step.key === key);
  if (!steps.length) return { ...base, status: 'restricted', decision: 'authorized-person', statusLabel: '待他人办理', detail: '当前授权范围未提供此项状态，请联系已授权人员。' };
  if (steps.length !== 1 || !statuses.includes(steps[0]!.status)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '此项状态尚未核实，请重新读取。' };
  const step = steps[0]!;
  const candidatesOptional = nonblockingCandidates(company, step), awaitingCalculation = auditedAwaitingCalculation(step);
  const sharedCandidates = sharedRosterCandidates(company, step);
  const handler = step.status === 'complete' ? '' : step.handler?.trim() || '';
  const countText = sharedCandidates === undefined && step.status !== 'complete' && Number.isInteger(step.count) && step.count! > 0
    ? `待处理 ${step.count}${['roster', 'standards', 'deductions'].includes(key) ? '人' : key === 'parameters' ? '份' : '项'}` : '';
  const to = validLink(step.to, company) ? step.to : null;
  const item: PreparationTaskItem = { ...availableTask(company, step), handler, countText };
  const canAct = !candidatesOptional && !awaitingCalculation && canHandle(company, step);
  const decision: PreparationDecision = step.status === 'complete' || candidatesOptional ? 'complete'
    : step.status === 'waiting' || awaitingCalculation ? 'waiting' : step.status === 'unavailable' ? 'verify' : canAct ? 'you' : 'authorized-person';
  const statusLabel = step.status === 'complete' ? key === 'parameters' ? '当前无待审' : '已完成'
    : candidatesOptional ? '已审名单可用'
    : awaitingCalculation ? '待税后核算'
    : decision === 'waiting' ? '等待中'
    : decision === 'you' ? '待办' : decision === 'authorized-person' ? '待他人办理' : '待核实';
  return { ...base, status: step.status, statusLabel, decision, canAct, actionLabel: to ? canAct ? to.label : viewLabel(key) : '',
    detail: awaitingCalculation ? '个人缴费和个税资料已审核。' : sharedCandidates !== undefined
      ? `本公司已审计薪${company.summary!.roster.included}人；共享候选池${sharedCandidates}人可供核对，不作为本主体阻断。未定归属不计薪。` : step.detail,
    handler: awaitingCalculation ? '' : handler, countText: candidatesOptional || awaitingCalculation ? '' : countText, item,
    contact: decision === 'authorized-person' ? '请联系已授权的经办人或当前办理人。' : '' };
}
export function preparationPrimary(companies: WorkspaceCompany[]): PreparationTaskItem | undefined {
  for (const key of preparationKeys) {
    for (const company of companies) {
      const { item, canAct } = preparationCompanyState(company, key);
      if (item?.to && canAct) return item;
    }
  }
  return undefined;
}
export function preparationTaskCounts(companies: WorkspaceCompany[], key: string): { pending: number; complete: number; other: string[] } {
  const rows = companies.map(company => preparationCompanyState(company, key));
  const pending = rows.filter(row => row.canAct).length;
  const complete = key === 'parameters' ? 0 : rows.filter(row => row.status === 'complete').length;
  const other = [
    [rows.filter(row => row.decision === 'waiting').length, '等待中'],
    [rows.filter(row => row.decision === 'verify').length, '待核实'],
    [rows.filter(row => row.decision === 'authorized-person').length, '待他人办理'],
    [key === 'parameters' ? rows.filter(row => row.status === 'complete').length : 0, '当前无待审'],
  ].filter(([count]) => Number(count) > 0).map(([count, label]) => `${label} ${count}`);
  const optional = rows.filter(row => row.status === 'pending' && row.decision === 'complete').length;
  if (optional) other.push(`已审名单可用 ${optional}（候选待核）`);
  if (!rows.length) other.push('暂无公司范围');
  return { pending, complete, other };
}
function sameLink(left: PayrollMonthlyLink, right: PayrollMonthlyLink) {
  const entries = (query: Record<string, string>) => Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
  return left.path === right.path && JSON.stringify(entries(left.query)) === JSON.stringify(entries(right.query));
}
export function currentPreparationTask(companies: WorkspaceCompany[], candidate: PreparationTaskItem, suspended: boolean): PreparationTaskItem | undefined {
  if (suspended || !candidate.to) return undefined;
  const company = companies.find(row => row.subject.id === candidate.subjectId);
  if (!company || !company.subject.capabilities.length) return undefined;
  const current = candidate.key === 'calculation' ? preparationDateTask(company)
    : preparationKeys.includes(candidate.key) ? preparationCompanyState(company, candidate.key).item : undefined;
  return current?.to && sameLink(current.to, candidate.to) ? current : undefined;
}
function baseReady(company: WorkspaceCompany): boolean {
  const roster = sourceStep(company, 'roster'), included = company.summary?.roster?.included;
  return !!roster && Number.isInteger(included) && included! > 0 && (roster.status === 'complete' || nonblockingCandidates(company, roster))
    && ['standards', 'attendance'].every(key => sourceStep(company, key)?.status === 'complete');
}
export function preparationDateTask(company: WorkspaceCompany): PreparationTaskItem | undefined {
  if (!baseReady(company) || !has(company, 'payroll_edit')) return undefined;
  const deduction = sourceStep(company, 'deductions'), review = sourceStep(company, 'parameters'), calculation = sourceStep(company, 'calculation');
  if (deduction?.status !== 'pending' || deduction.count !== null || deduction.detail !== undatedDeductions
    || review?.status !== 'unavailable' || review.count !== null || review.detail !== undatedParameters
    || calculation?.status !== 'pending' || !validLink(calculation.to, company)) return undefined;
  return availableTask(company, calculation);
}
export function preparationNextState(companies: WorkspaceCompany[]): { ready: boolean; kind: 'ready' | 'incomplete' | 'unknown' | 'empty'; detail: string } {
  if (!companies.length) return { ready: false, kind: 'empty', detail: '先选择需要办理的发薪公司。' };
  if (companies.some(company => !validSummary(company))) return { ready: false, kind: 'unknown', detail: '部分公司状态未核实，请先重试读取。' };
  const ready = companies.every(company => {
    const review = sourceStep(company, 'parameters'), deduction = sourceStep(company, 'deductions'), calculation = sourceStep(company, 'calculation');
    return baseReady(company) && has(company, 'payroll_edit') && review?.status === 'complete' && review.count === 0
      && !!deduction && (deduction.status === 'complete' && deduction.count === 0 || auditedAwaitingCalculation(deduction))
      && !!calculation && ['pending', 'complete'].includes(calculation.status) && validLink(calculation.to, company);
  });
  return ready ? { ready: true, kind: 'ready', detail: '资料已就绪。计算实发工资时，系统会检查社保、公积金和个税资料。' }
    : { ready: false, kind: 'incomplete', detail: '先补齐缺项、核实发薪日或处理待审资料。' };
}
export function preparationHasCalculation(companies: WorkspaceCompany[]): boolean {
  return preparationNextState(companies).ready;
}
