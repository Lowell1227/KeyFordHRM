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
    prepare: '核实实际发薪日，逐人准备个人社保、公积金、个税扣除及本年累计期初和依据，未知值不能默认填0。',
    where: '社保、公积金与个税 → 人员与发薪日、个人缴费、个税与累计',
    done: '资料审核后还需税后核算校验累计期初；此项可能在计算后才显示完成。' },
  { key: 'attendance', title: '考勤核对与封账',
    prepare: '按已审名单和日历读取本月考勤，核对漏取、补卡、请假和加班终审记录，处理缺项与例外。',
    where: '考勤核对',
    done: '本月应核对的人日完整覆盖、待核问题处理完毕，并由获授权人员封账。' },
];
const preparationKeys = [...preparationTopics.map(topic => topic.key), 'parameters'];
const statuses: PayrollMonthlyStatus[] = ['complete', 'pending', 'blocked', 'waiting', 'unavailable'];
const labels: Record<PayrollMonthlyStatus, string> = { complete: '已完成', pending: '待办理', blocked: '需先补齐', waiting: '等待办理', unavailable: '待核实' };
export interface PreparationCompanyState {
  subjectId: string; companyName: string; status: PayrollMonthlyStatus | 'loading' | 'restricted';
  statusLabel: string; detail: string; handler: string; countText: string; contact: string; item: PreparationTaskItem | null;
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
export function preparationCompanyState(company: WorkspaceCompany, key: string): PreparationCompanyState {
  const base = { subjectId: company.subject.id, companyName: company.subject.name, handler: '', countText: '', contact: '', item: null };
  if (company.state === 'loading') return { ...base, status: 'loading', statusLabel: '正在读取', detail: '正在核对本公司的本月资料，请稍候。' };
  if (company.state === 'error') return { ...base, status: 'unavailable', statusLabel: '读取失败', detail: company.error || '本公司状态未读到，请重试读取后再办理。' };
  if (!validSummary(company)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '本公司资料状态尚未核实，请重新读取。' };
  const steps = company.summary!.steps.filter(step => step.key === key);
  if (!steps.length) return { ...base, status: 'restricted', statusLabel: '按授权查看', detail: '当前授权摘要未提供此项状态，请联系已授权人员核对。' };
  if (steps.length !== 1 || !statuses.includes(steps[0]!.status)) return { ...base, status: 'unavailable', statusLabel: '待核实', detail: '此项状态尚未核实，请重新读取。' };
  const step = steps[0]!;
  const handler = step.status === 'complete' ? '' : step.handler?.trim() || '';
  const countText = step.status !== 'complete' && Number.isInteger(step.count) && step.count! > 0
    ? `待处理 ${step.count}${['roster', 'standards', 'deductions'].includes(key) ? '人' : key === 'parameters' ? '份' : '项'}` : '';
  const to = validLink(step.to, company) ? step.to : null;
  const item: PreparationTaskItem = { ...step, to, id: `${company.subject.id}:${key}`, subjectId: company.subject.id, companyName: company.subject.name, handler, countText };
  return { ...base, status: step.status, statusLabel: key === 'parameters' && step.status === 'complete' ? '当前无待审' : labels[step.status],
    detail: step.detail, handler, countText, item,
    contact: !to && step.status !== 'complete' ? '当前没有可用办理入口，请联系已授权的经办人或当前办理人。' : '' };
}
export function preparationPrimary(companies: WorkspaceCompany[]): PreparationTaskItem | undefined {
  for (const key of preparationKeys) {
    for (const company of companies) {
      const { item } = preparationCompanyState(company, key);
      if (item?.to && ['pending', 'blocked'].includes(item.status)) return item;
    }
  }
  return undefined;
}
export function preparationOverview(companies: WorkspaceCompany[], key: string) {
  const rows = companies.map(company => preparationCompanyState(company, key));
  const complete = rows.filter(row => row.status === 'complete').length;
  const waiting = rows.filter(row => row.status === 'waiting').length;
  const todo = rows.filter(row => row.status === 'pending' || row.status === 'blocked').length;
  const restricted = rows.filter(row => row.status === 'restricted').length;
  const unknown = rows.filter(row => row.status === 'unavailable' || row.status === 'loading').length;
  const label = rows.length ? [todo && `${todo}家待办`, waiting && `${waiting}家等待`, complete && `${complete}家${key === 'parameters' ? '当前无待审' : '已完成'}`, unknown && `${unknown}家待核实`, restricted && `${restricted}家按授权查看`].filter(Boolean).join(' · ') : '暂无公司范围';
  return { complete, waiting, todo, unknown, restricted, label };
}
function sameLink(left: PayrollMonthlyLink, right: PayrollMonthlyLink) {
  const entries = (query: Record<string, string>) => Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
  return left.path === right.path && JSON.stringify(entries(left.query)) === JSON.stringify(entries(right.query));
}
export function currentPreparationTask(companies: WorkspaceCompany[], candidate: PreparationTaskItem, suspended: boolean): PreparationTaskItem | undefined {
  if (suspended || !candidate.to || !preparationKeys.includes(candidate.key)) return undefined;
  const company = companies.find(row => row.subject.id === candidate.subjectId);
  if (!company) return undefined;
  const current = preparationCompanyState(company, candidate.key).item;
  return current?.to && sameLink(current.to, candidate.to) ? current : undefined;
}
export function preparationHasCalculation(companies: WorkspaceCompany[]): boolean {
  return companies.some(company => validSummary(company) && company.summary!.steps.some(step => step.key === 'calculation' && validLink(step.to, company)));
}
