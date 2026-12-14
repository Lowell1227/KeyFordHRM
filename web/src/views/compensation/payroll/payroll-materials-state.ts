import type { PayrollMaterialUsage, PayrollParameterRelease, PayrollRule, PayrollStandard } from '@/types/payroll.types';
import { parameterAppliesInMonth } from './payroll-state';

interface RuleMonthEvidence {
  title: string;
  detail: string;
  ready: false;
  action: 'create' | 'waiting' | 'supplement' | 'standards' | 'inspect';
  records: PayrollRule[];
  source?: PayrollRule;
}

// Published date ranges are facts, not a replacement for the calculation's source checks.
export function ruleMonthEvidence(rules: PayrollRule[], month: string, usage?: PayrollMaterialUsage): RuleMonthEvidence {
  const records = rules.filter(row => row.status === 'active' && parameterAppliesInMonth(row, month));
  const timeline = usage?.month === month ? usage.timelines.find(row => row.kind === 'rule') : undefined;
  if (timeline?.segments.some(segment => segment.status === 'conflict')) return { title: '本月工资规则适用存在冲突', detail: '同一日期有多份规则，尚不能确定适用版。请查看适用区段和原审核依据，不能直接按最高修订版本算薪。', ready: false, action: 'inspect', records };
  if (timeline && (!timeline.segments.length || timeline.issue || timeline.segments.some(segment => ['invalid', 'unverified'].includes(segment.status)))) return { title: '本月工资规则适用待核实', detail: timeline.issue || '已发布记录的审核依据待核实，请查看适用区段与版本依据。', ready: false, action: 'inspect', records };
  const waiting = rules.some(row => row.status === 'pending' && parameterAppliesInMonth(row, month));
  if (!records.length) {
    if (waiting) return { title: '工资规则待主管审核', detail: '审核发布后才可用于算薪。需要修改时，先撤回原申请。', ready: false, action: 'waiting', records };
    return { title: rules.length ? '本月暂无适用的已发布规则' : '先设置公司工资规则',
      detail: rules.length ? '请核对已有规则的生效期间；制度或适用期间变化时，再保存新草稿并送审。' : '先设置发薪范围、计算口径与审批人，保存后提交直属主管审核。',
      ready: false, action: 'create', records };
  }
  const usedIds = timeline ? new Set(timeline.segments.filter(segment => segment.status === 'selected').flatMap(segment => segment.parameterIds)) : undefined;
  const adopted = usedIds ? rules.filter(row => usedIds.has(row.id)) : records;
  if (timeline?.segments.some(segment => segment.status === 'missing')) return { title: '本月工资规则有未覆盖日期', detail: '部分日期没有可适用规则；已替代的旧版不会自动恢复。请查看适用区段，按实际制度补齐并送审。', ready: false, action: 'inspect', records };
  const source = adopted.length === 1 ? adopted[0] : undefined;
  if (source?.config.fixedSalaryBasis === 'monthly_workdays' && !source.config.workCalendars?.[month]) {
    return { title: '本月应出勤日历待补充', detail: '已有已发布规则，但未配置本月应出勤日历。以已有规则补充草稿，审核后适用；原已发布版本保留。',
      ready: false, action: 'supplement', records, source };
  }
  return { title: '本月有已发布工资规则', detail: '按生效期间适用，无需每月重建。仍需核对本月应出勤日历和另计人工绩效，最终由算薪时校验。',
    ready: false, action: 'standards', records, source };
}

export function materialRecordUsage(usage: PayrollMaterialUsage | undefined, row: PayrollStandard | PayrollRule) {
  const empty = { label: '待核实', tone: 'info' as const, detail: '尚未取得本月适用依据。', ranges: [] as Array<{ from: string; to: string }> };
  if (row.status !== 'active') return { ...empty, label: row.status === 'disabled' ? '历史记录' : '尚未发布', detail: '本记录保留供查证；草稿和待审核资料不用于算薪。' };
  if (!usage || usage.subjectId !== row.subjectId) return empty;
  const kind = 'config' in row ? 'rule' : 'standard';
  const record = usage.records.find(value => value.id === row.id && value.kind === kind);
  const timeline = usage.timelines.find(value => value.kind === kind && (kind === 'rule' || value.employeeId === (row as PayrollStandard).employeeId));
  if (!record || !timeline) return empty;
  const ranges = timeline.segments.filter(segment => segment.parameterIds.includes(row.id));
  if (record.status === 'conflict') return { label: '适用冲突', tone: 'danger' as const, detail: '与其他版本同时覆盖同一日期，请核对原申请与替代关系。', ranges };
  if (record.status === 'unverified') return { ...empty, label: '依据待核实', detail: timeline.issue || '审核记录或已审内容未能核实，不能当作已确认采用版。', ranges };
  if (record.status === 'unused') return { label: '本月不适用', tone: 'info' as const,
    detail: '原记录保留供查证。适用由生效日期及已审替代关系决定，已替代旧版不会自动恢复。', ranges };
  const split = timeline.segments.some(segment => segment.status === 'selected' && !segment.parameterIds.includes(row.id));
  return { label: split ? '分段适用' : '本月适用', tone: 'success' as const, detail: '以下为按当前有效任职和已审版本推算的适用期间；实际核算仍会校验考勤等来源。', ranges };
}

export function ownPendingMaterialRelease(releases: PayrollParameterRelease[], row: PayrollStandard | PayrollRule, actorId: string | undefined): PayrollParameterRelease | undefined {
  if (!actorId || row.status !== 'pending') return undefined;
  const kind = 'config' in row ? 'rule' : 'standard';
  const matching = releases.filter(release => release.status === 'pending' && release.subjectId === row.subjectId
    && release.submittedById === actorId && release.kind === kind && release.parameterVersion === row.version
    && (kind === 'rule' ? release.ruleId : release.standardId) === row.id);
  return matching.length === 1 ? matching[0] : undefined;
}
