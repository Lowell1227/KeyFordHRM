import http from './http';

export const insightLabels = {
  fixed: '固定工资', absence: '假勤差额', overtime: '加班工资', performance: '个人绩效', adjustment: '授权调整',
};
type Item = { code: keyof typeof insightLabels; amount: string };
type Summary = {
  gross: string; people: number; batches: number; overtimePeople: number; items: Item[];
  departments: { name: string | null; people: number; gross: string }[];
};
type Period = { month: string; review: boolean; summary: Summary | null };
export type PayrollInsights = {
  subjectId: string; month: string; domain: 'formal' | 'validation';
  current: Period; previous: Period; change: string | null;
};

const money = (value: unknown) => typeof value === 'string' && /^-?\d+\.\d{2}$/.test(value);
const cents = (value: string) => BigInt(value.replace('.', ''));
const count = (value: number) => Number.isSafeInteger(value) && value > 0;
function valid(period: Period, month: string) {
  if (period?.month !== month || typeof period.review !== 'boolean') return false;
  const summary = period.summary;
  if (summary === null) return true;
  if (period.review || !summary || !money(summary.gross) || !count(summary.people) || !count(summary.batches)
    || !Number.isSafeInteger(summary.overtimePeople) || summary.overtimePeople < 0 || summary.overtimePeople > summary.people
    || !Array.isArray(summary.items) || !Array.isArray(summary.departments)) return false;
  const codes = Object.keys(insightLabels);
  return codes.length === summary.items.length && codes.every(code => summary.items.some(item => item?.code === code && money(item.amount)))
    && summary.items.reduce((sum, item) => sum + cents(item.amount), BigInt(0)) === cents(summary.gross)
    && summary.departments.every(row => count(row?.people) && money(row.gross) && (row.name === null || typeof row.name === 'string'))
    && summary.departments.reduce((sum, row) => sum + row.people, 0) === summary.people
    && summary.departments.reduce((sum, row) => sum + cents(row.gross), BigInt(0)) === cents(summary.gross);
}

export async function readPayrollInsights(subjectId: string, month: string) {
  const result = await http.get<never, PayrollInsights>('/payroll/insights', { params: { subjectId, month }, skipErrorMessage: true });
  const previousMonth = new Date(Date.parse(month + '-01T00:00:00Z') - 1).toISOString().slice(0, 7);
  if (result?.subjectId !== subjectId || result.month !== month || !['validation', 'formal'].includes(result.domain)
    || !valid(result.current, month) || !valid(result.previous, previousMonth)
    || (result.current.summary && result.previous.summary
      ? result.change === null || !money(result.change) || cents(result.change) !== cents(result.current.summary.gross) - cents(result.previous.summary.gross)
      : result.change !== null)) {
    throw new Error('金额或范围无法核实，请重新读取薪酬分析');
  }
  return result;
}
