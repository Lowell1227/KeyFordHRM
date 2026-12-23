import type { PayrollMonthlyLink, PayrollMonthlyStatus, PayrollMonthlyStep } from '@/types/payroll-monthly.types';
import type { WorkspaceCompany } from './payroll-workspace';

export type PreparationKey = 'roster' | 'standards' | 'deductions' | 'attendance';
export type PreparationTaskItem = PayrollMonthlyStep & {
  id: string; subjectId: string; companyName: string; handler: string; countText: string;
};
export const preparationTopics: Array<{
  key: PreparationKey; title: string; prepare: string; where: string; done: string; flow?: string[];
}> = [
  { key: 'roster', title: '核对发薪名单',
    prepare: '先看本月入离职、发薪归属变化和异常。名单按员工档案中的所属公司和任职日期生成。',
    where: '月度工资 → 本月发薪名单',
    done: '按档案纳入，归属冲突已处理。可记录核对时间。',
    flow: ['查看变动和异常，必要时切换到完整名单。', '发现调动、归属缺失或任职重叠时，先核对员工档案，再刷新名单。'] },
  { key: 'standards', title: '公司规则、工资标准与绩效',
    prepare: '先核对本月公司规则、应出勤日历，再逐人核对固定月标准、适用日期及绩效是否含在月薪；另计绩效填写已核定金额和依据。',
    where: '工资资料 → 工资标准；另计人工绩效在工资规则中填写',
    done: '本月个人标准与适用绩效均已完成主管审核，并覆盖实际计薪日期。' },
  { key: 'deductions', title: '社保、公积金、个税与期初',
    prepare: '核实实际发薪日，逐人准备个人社保、公积金、个税扣除及本年累计期初和依据，未知值不能默认填0。累计期初是本次发薪前已有的累计收入、扣除和已缴个税。',
    where: '社保、公积金与个税 → 人员与发薪日、个人缴费、个税与累计',
    done: '资料审核后，系统会在计算实发工资时检查社保、公积金和个税资料。检查通过后，此项显示完成。' },
  { key: 'attendance', title: '考勤核对与封账',
    prepare: '导入部门排班表，对照打卡和审批记录。缺少依据的事项先核对，再看月度汇总。',
    where: '考勤管理 → 月度排班、考勤核对',
    done: '本月应核对的人日完整覆盖、待核问题处理完毕，并由获授权人员封账。' },
];
export const preparationKeys = [...preparationTopics.map(topic => topic.key), 'parameters'];
const statuses: PayrollMonthlyStatus[] = ['complete', 'pending', 'blocked', 'waiting', 'unavailable'];
const auditedDeductions = '扣缴资料已有审核，仍须完成税后实发核算以校验累计期初';
const undatedDeductions = '先核实实际发放日，再维护对应扣缴及期初资料';
const undatedParameters = '实际发放日未核定，扣缴资料待核对，不能确认本月资料审核完成';
export type PreparationDecision = 'you' | 'waiting' | 'complete' | 'authorized-person' | 'verify';
export interface PreparationCompanyState {
  subjectId: string; companyName: string; status: PayrollMonthlyStatus | 'loading' | 'restricted';
  statusLabel: string; detail: string; handler: string; countText: string; contact: string; item: PreparationTaskItem | null;
  deductionView?: PreparationTaskItem;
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
  const suggested = company.summary?.roster?.suggestedCount;
  if (suggested !== undefined) return step.key === 'roster' && step.status === 'pending'
    && !!included && included > 0 && suggested > 0 && suggested === step.count;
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
function waitingForRoster(company: WorkspaceCompany) {
  const roster = sourceStep(company, 'roster');
  return !!roster && (company.summary?.roster?.included === 0 || roster.status === 'blocked'
    || roster.status === 'waiting' || (roster.status === 'pending' && !nonblockingCandidates(company, roster)));
}
function canHandle(company: WorkspaceCompany, step: PayrollMonthlyStep): boolean {
  if (!validLink(step.to, company) || !['pending', 'blocked'].includes(step.status)) return false;
  if (step.key === 'attendance') return has(company, step.status === 'pending' ? 'attendance_seal' : 'attendance_edit');
  if (step.key === 'parameters') return step.status === 'pending' && has(company, 'payroll_parameter_review');
  return ['roster', 'standards', 'deductions'].includes(step.key) && has(company, 'payroll_edit');
}
function viewLabel(key: string) {
  return ({ roster: '查看发薪名单', standards: '查看工资资料', deductions: '查看扣缴资料', attendance: '查看考勤', parameters: '查看审核记录' } as Record<string, string>)[key] || '查看资料';
}
export function preparationCompanyState(company: WorkspaceCompany, key: string): PreparationCompanyState {
  const base = { subjectId: company.subject.id, companyName: company.subject.name, handler: '', countText: '', contact: '', item: null, decision: 'verify' as PreparationDecision, canAct: false, actionLabel: '' };
  if (company.state === 'loading') return { ...base, status: 'loading', statusLabel: '正在读取', detail: '正在读取本月资料。' };
  if (company.state === 'error') return { ...base, status: 'unavailable', statusLabel: '读取失败', detail: company.error || '本公司状态读取失败，请重试。' };
  if (!validSummary(company)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '本公司资料状态待核实，请重新读取。' };
  const steps = company.summary!.steps.filter(step => step.key === key);
  if (!steps.length) return { ...base, status: 'restricted', decision: 'authorized-person', statusLabel: '无查看权限', detail: '本项不在你的授权范围内。' };
  if (steps.length !== 1 || !statuses.includes(steps[0]!.status)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '此项状态尚未核实，请重新读取。' };
  const step = steps[0]!;
  const undatedReview = key === 'parameters' && step.status === 'unavailable' && step.count === null && step.detail === undatedParameters;
  // A real submitted review remains actionable even when the roster is still being corrected.
  if (waitingForRoster(company) && (undatedReview || (['standards', 'deductions', 'attendance'].includes(key)
    && ['pending', 'blocked'].includes(step.status)))) {
    const cutoff = key === 'attendance' ? step.detail.split('；').find(part => part.startsWith('补卡与封账截止')) : '';
    const next = key === 'standards' ? '名单确认后核对个人工资标准与绩效。'
      : key === 'deductions' ? '名单确认后按发薪日核对个人缴费和个税。'
      : key === 'attendance' ? '名单确认后核对日历与考勤。' : '名单和发薪日确定后再核对审核进度。';
    return { ...base, status: 'waiting', decision: 'waiting', statusLabel: '等名单确认', detail: cutoff || next };
  }
  const dependencies = [sourceStep(company, 'standards')?.status !== 'complete' && '工资资料',
    sourceStep(company, 'attendance')?.status !== 'complete' && '考勤'].filter(Boolean).join('和');
  if (undatedReview) {
    const dateTask = preparationDateTask(company);
    return { ...base, status: 'waiting', decision: 'waiting', statusLabel: '等发薪日',
      detail: dateTask ? '在扣缴事项中核对发薪日。' : dependencies && has(company, 'payroll_edit') ? `等${dependencies}就绪，再由经办人在核算记录中核定发薪日。` : '等待工资经办人核实发薪日。',
      item: dateTask ?? null, actionLabel: dateTask?.to?.label ?? '' };
  }
  if (key === 'deductions' && step.status === 'pending' && step.count === null && step.detail === undatedDeductions) {
    const dateTask = preparationDateTask(company);
    if (dateTask) return { ...base, status: 'pending', decision: 'you', canAct: true, statusLabel: '待核实发薪日',
      detail: dateTask.to?.path === '/payroll/batches'
        ? '先新建核算批次，再点「核算」填写发薪日。扣缴资料按同一天核对。'
        : '打开批次，点「核算」填写发薪日。扣缴资料按同一天核对。',
      item: dateTask, actionLabel: dateTask.to!.label,
      deductionView: step.to?.path === '/payroll/deductions' ? availableTask(company, step) : undefined };
    const review = sourceStep(company, 'parameters');
    const needsReview = review && ['pending', 'waiting'].includes(review.status);
    const view = step.to?.path === '/payroll/deductions' ? availableTask(company, step) : null;
    return { ...base, status: 'waiting', decision: 'waiting',
      statusLabel: dependencies ? `等${dependencies}` : needsReview ? '等资料审核' : '等发薪日',
      detail: dependencies ? '资料就绪后，在核算记录中核定发薪日。' : needsReview ? '资料审核后再核对发薪日。' : '发薪日由核算记录确定，扣缴页只筛选资料。',
      item: view, actionLabel: view?.to ? '先看扣缴资料' : '' };
  }
  const roster = company.summary!.roster;
  const record = key === 'roster' ? roster?.confirmation : undefined;
  const rosterNote = record ? [roster.personnelChanges ? `人员变动 ${roster.personnelChanges} 人` : '',
    record.state === 'confirmed' && record.confirmedAt
      ? '已核对 ' + new Date(record.confirmedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
      : record.state === 'changed' ? '核对后名单有变动' : record.canConfirm ? '核对记录可选' : ''].filter(Boolean).join(' · ') : '';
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
  const statusLabel = step.status === 'complete' ? key === 'parameters' ? '当前无待审' : key === 'roster' ? '已按档案纳入' : '已完成'
    : candidatesOptional ? '名单可用'
    : awaitingCalculation ? '待税后核算'
    : decision === 'waiting' ? '等待中'
    : decision === 'you' ? '待办' : decision === 'authorized-person' ? '待他人办理' : '待核实';
  return { ...base, status: step.status, statusLabel, decision, canAct, actionLabel: to ? canAct || key === 'standards' && to.query.tab === 'rules' ? to.label : viewLabel(key) : '',
    detail: awaitingCalculation ? '个人缴费和个税资料已审核。' : sharedCandidates !== undefined
      ? `本公司已纳入 ${company.summary!.roster.included} 人。跨公司共 ${sharedCandidates} 人待定归属，暂不计薪。${candidatesOptional ? '已纳入人员可继续办理。' : ''}`
      : candidatesOptional && company.summary?.roster.suggestedCount ? `${step.detail}已纳入人员可继续办理。`
      : candidatesOptional ? '未定归属人员暂不计薪。已纳入人员可继续办理。' : step.detail,
    handler: awaitingCalculation ? '' : handler, countText: rosterNote || (candidatesOptional || awaitingCalculation ? '' : countText), item,
    contact: decision === 'authorized-person' && !handler ? '请联系已授权人员。' : '' };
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
export function preparationGroup(companies: WorkspaceCompany[], key: string) {
  const states = companies.map(company => preparationCompanyState(company, key));
  const rows = states.filter(row => row.status !== 'restricted');
  return {
    rows,
    restricted: states.filter(row => row.status === 'restricted').map(row => row.companyName),
    reviewsClear: key === 'parameters' && rows.length > 0 && rows.every(row => row.decision === 'complete'),
    counts: preparationTaskCounts(states, key),
  };
}
function preparationTaskCounts(rows: PreparationCompanyState[], key: string) {
  const pending = rows.filter(row => row.canAct).length;
  const complete = key === 'parameters' ? 0 : rows.filter(row => row.status === 'complete').length;
  const other = [
    [rows.filter(row => row.decision === 'waiting').length, '等待中'],
    [rows.filter(row => row.decision === 'verify').length, '待核实'],
    [rows.filter(row => row.decision === 'authorized-person' && row.status !== 'restricted').length, '待他人办理'],
    [rows.filter(row => row.status === 'restricted').length, '无查看权限'],
    [key === 'parameters' ? rows.filter(row => row.status === 'complete').length : 0, '当前无待审'],
  ].filter(([count]) => Number(count) > 0).map(([count, label]) => `${label} ${count}`);
  const optional = rows.filter(row => row.status === 'pending' && row.decision === 'complete').length;
  if (optional) other.push(`名单可用 ${optional}（候选待核）`);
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
  const state = preparationKeys.includes(candidate.key) ? preparationCompanyState(company, candidate.key) : undefined;
  const current = candidate.key === 'calculation' ? preparationDateTask(company)
    : candidate.key === 'deductions' && state?.deductionView ? state.deductionView : state?.item;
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
    || calculation?.status !== 'pending' || !validLink(calculation.to, company)
    || !/^\/payroll\/batches(?:\/[\w-]+)?$/.test(calculation.to.path)) return undefined;
  return availableTask(company, { ...calculation, to: { ...calculation.to, label: '核对发薪日' } });
}
function readyToCalculate(company: WorkspaceCompany): boolean {
  if (!has(company, 'payroll_edit') || !baseReady(company)) return false;
  const review = sourceStep(company, 'parameters');
  const deduction = sourceStep(company, 'deductions');
  const calculation = sourceStep(company, 'calculation');
  return review?.status === 'complete' && review.count === 0
    && !!deduction && (deduction.status === 'complete' && deduction.count === 0 || auditedAwaitingCalculation(deduction))
    && !!calculation && ['pending', 'complete'].includes(calculation.status) && validLink(calculation.to, company);
}

export function preparationHasCalculation(companies: WorkspaceCompany[]): boolean {
  return companies.length > 0 && companies.every(readyToCalculate);
}

export function preparationNextState(companies: WorkspaceCompany[]) {
  if (!companies.length) return { ready: false, kind: 'empty', detail: '请选择发薪公司。' };
  // Count each company once, even if several of its preparation tasks are blocked.
  const counts = { 已就绪: 0, 待准备: 0, 待审核: 0, 无核算权限: 0, 待核实: 0 };
  for (const company of companies) {
    if (!validSummary(company)) counts.待核实++;
    else if (!has(company, 'payroll_edit')) counts.无核算权限++;
    else if (readyToCalculate(company)) counts.已就绪++;
    else {
      const review = sourceStep(company, 'parameters');
      if (review && ['waiting', 'pending'].includes(review.status) && (review.count ?? 0) > 0) counts.待审核++;
      else counts.待准备++;
    }
  }
  if (counts.已就绪 === companies.length) {
    return { ready: true, kind: 'ready', detail: `${counts.已就绪} 家资料已就绪。计算实发工资时，系统会检查社保、公积金和个税资料。` };
  }
  const summary = Object.entries(counts).filter(([, count]) => count).map(([label, count]) => `${count} 家${label}`).join('，');
  const hint = counts.待核实 ? '请刷新重试。' : counts.待准备 ? '请核对准备事项。'
    : counts.待审核 ? '请查看资料审核进度。' : '请由工资经办人核算。';
  return { ready: false, kind: counts.待核实 ? 'unknown' : 'incomplete', detail: summary + '。' + hint };
}
