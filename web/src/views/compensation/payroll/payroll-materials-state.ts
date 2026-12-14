import type { PayrollParameterRelease, PayrollRule, PayrollStandard } from '@/types/payroll.types';
import { parameterAppliesInMonth } from './payroll-state';

interface RuleMonthEvidence {
  title: string;
  detail: string;
  ready: false;
  action: 'create' | 'waiting' | 'supplement' | 'standards';
  records: PayrollRule[];
  source?: PayrollRule;
}

// Published date ranges are facts, not a replacement for the calculation's source checks.
export function ruleMonthEvidence(rules: PayrollRule[], month: string): RuleMonthEvidence {
  const records = rules.filter(row => row.status === 'active' && parameterAppliesInMonth(row, month));
  const waiting = rules.some(row => row.status === 'pending' && parameterAppliesInMonth(row, month));
  if (!records.length) {
    if (waiting) return { title: '工资规则待主管审核', detail: '审核发布后才可用于算薪。需要修改时，先撤回原申请。', ready: false, action: 'waiting', records };
    return { title: rules.length ? '本月暂无适用的已发布规则' : '先设置公司工资规则',
      detail: rules.length ? '请核对已有规则的生效期间；制度或适用期间变化时，再保存新草稿并送审。' : '先设置发薪范围、计算口径与审批人，保存后提交直属主管审核。',
      ready: false, action: 'create', records };
  }
  const source = records.length === 1 ? records[0] : undefined;
  if (source?.config.fixedSalaryBasis === 'monthly_workdays' && !source.config.workCalendars?.[month]) {
    return { title: '本月应出勤日历待补充', detail: '已有已发布规则，但未配置本月应出勤日历。以已有规则补充草稿，审核后适用；原已发布版本保留。',
      ready: false, action: 'supplement', records, source };
  }
  return { title: '本月有已发布工资规则', detail: '按生效期间适用，无需每月重建。仍需核对本月应出勤日历和另计人工绩效，最终由算薪时校验。',
    ready: false, action: 'standards', records, source };
}

export function ownPendingMaterialRelease(releases: PayrollParameterRelease[], row: PayrollStandard | PayrollRule, actorId: string | undefined): PayrollParameterRelease | undefined {
  if (!actorId || row.status !== 'pending') return undefined;
  const kind = 'config' in row ? 'rule' : 'standard';
  const matching = releases.filter(release => release.status === 'pending' && release.subjectId === row.subjectId
    && release.submittedById === actorId && release.kind === kind && release.parameterVersion === row.version
    && (kind === 'rule' ? release.ruleId : release.standardId) === row.id);
  return matching.length === 1 ? matching[0] : undefined;
}
