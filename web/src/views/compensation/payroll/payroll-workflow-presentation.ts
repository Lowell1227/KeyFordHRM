import type { PayrollLine, PayrollNetRow, PayrollParameterRelease, PayrollVersion } from '@/types/payroll.types';
import { taxAmountFields } from './payroll-deduction-form';
import { itemLabels } from './payroll-state';

export interface PayrollDisplayRow { label: string; value: string }
export interface PayrollChangeRow { label: string; before: string; after: string; changed: boolean }
type Data = Record<string, unknown>;
const object = (value: unknown): Data => value && typeof value === 'object' && !Array.isArray(value) ? value as Data : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown): string => value === null || value === undefined || value === '' ? '待配置' : String(value);
const keys = (a: Data, b: Data) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
const performanceMode = (value: unknown) => (({ additional: '固定月薪之外另计', none: '不适用', included: '含薪（历史配置）', included_fixed: '含在月薪' } as Record<string, string>)[String(value)] ?? '待配置');
const hourlyLabels: Record<string, string> = { unpaid_leave: '事假', sick_leave: '病假', absence: '确认旷工', late: '迟到', early: '早退' };
const overtimeLabels: Record<string, string> = { hourlyBase: '小时基数', weekday: '工作日倍率', restday: '休息日倍率', holiday: '节假日倍率' };
export const payrollTracePerson = (id: string) => `人员待核（${id.slice(-8)}）`;

export function parameterChanges(release: Pick<PayrollParameterRelease, 'kind' | 'snapshot' | 'previousParameterId' | 'previousSnapshot'>,
  person: (id: string) => string = payrollTracePerson, company: (id: string) => string = id => `公司待核（${id.slice(-8)}）`): PayrollChangeRow[] {
  const before = object(release.previousSnapshot), after = object(release.snapshot);
  const missing = release.previousParameterId ? '原值未提供' : '首次配置';
  const rows: PayrollChangeRow[] = [];
  function add(label: string, old: unknown, next: unknown) {
    const previous = release.previousSnapshot ? text(old) : missing, current = text(next);
    rows.push({ label, before: previous, after: current, changed: previous !== current });
  }
  if (release.kind !== 'deduction') {
    add('生效日期', before.effectiveFrom, after.effectiveFrom);
    add('结束日期', before.effectiveTo ?? '长期', after.effectiveTo ?? '长期');
  }
  if (release.kind === 'deduction') {
    add('发薪日', before.payDate, after.payDate);
    const a = object(before.settings), b = object(after.settings);
    const rounding = (value: unknown) => value === 'component_half_up' ? '分项四舍五入到分' : text(value);
    add('扣缴舍入', rounding(a.rounding), rounding(b.rounding));
    for (const [key, label] of [['socialInsurance', '个人社保'], ['housingFund', '个人公积金']] as const) {
      const old = object(a[key]), next = object(b[key]);
      const status = (value: unknown) => value === 'applicable' ? '适用' : value === 'not_applicable' ? '不适用（须有依据）' : text(value);
      add(`${label}适用性`, status(old.status), status(next.status));
      for (const [field, name] of Object.entries({ contributionDate: '缴费归属日', ruleVersion: '规则版本', evidenceRef: '确认依据', effectiveFrom: '规则开始日', effectiveTo: '规则结束日' })) add(`${label}${name}`, old[field], next[field]);
      const items = (value: unknown) => Object.fromEntries(list(value).map(item => [String(object(item).code), object(item)]));
      const oldItems = items(old.items), nextItems = items(next.items);
      for (const code of keys(oldItems, nextItems)) {
        add(`${label} · ${code}基数`, object(oldItems[code]).base, object(nextItems[code]).base);
        add(`${label} · ${code}个人比例`, object(oldItems[code]).rate, object(nextItems[code]).rate);
      }
    }
    const oldTax = object(a.tax), nextTax = object(b.tax);
    const method = (value: unknown) => value === 'resident_cumulative_wage' ? '居民工资累计预扣' : text(value);
    add('计税方式', method(oldTax.method), method(nextTax.method));
    for (const [field, name] of Object.entries({ ruleVersion: '个税规则版本', evidenceRef: '个税规则依据', effectiveFrom: '个税规则开始日', effectiveTo: '个税规则结束日' })) add(name, oldTax[field], nextTax[field]);
    const oldBrackets = list(oldTax.brackets), nextBrackets = list(nextTax.brackets);
    for (let i = 0; i < Math.max(oldBrackets.length, nextBrackets.length); i++) {
      const old = object(oldBrackets[i]), next = object(nextBrackets[i]);
      for (const [field, name] of Object.entries({ upTo: '累计应税额上限', rate: '税率', quickDeduction: '速算扣除数' })) add(`个税分档 ${i + 1} · ${name}`, old[field] === null ? '无上限' : old[field], next[field] === null ? '无上限' : next[field]);
    }
    const oldOpening = object(oldTax.opening), nextOpening = object(nextTax.opening);
    for (const [field, name] of Object.entries({ sourceVersion: '累计来源版本', evidenceRef: '累计期初依据', income: '累计收入', taxPaid: '累计已扣个税' })) add(name, oldOpening[field], nextOpening[field]);
    const confirmed = (value: unknown) => value === true ? '已核对' : value === false ? '未核对' : text(value);
    add('累计期初确认', confirmed(oldOpening.confirmed), confirmed(nextOpening.confirmed));
    for (const { key, label } of taxAmountFields) {
      add(`累计${label}`, oldOpening[key], nextOpening[key]);
      add(`本月${label}`, object(oldTax.current)[key], object(nextTax.current)[key]);
      add(`基准月既有${label}`, object(object(a.ledger).priorInPayMonth)[key], object(object(b.ledger).priorInPayMonth)[key]);
    }
    for (const [field, name] of Object.entries({ startDate: '台账基准日', priorSocialInsurance: '接管前外部已扣个人社保', priorHousingFund: '接管前外部已扣个人公积金' })) add(name, object(a.ledger)[field], object(b.ledger)[field]);
    return rows.filter(row => row.changed);
  }
  if (release.kind === 'standard') {
    add('固定月薪', before.fixedMonthly, after.fixedMonthly);
    add('个人绩效基数', before.performanceMode === 'included_fixed' ? '不适用' : before.performanceBase,
      after.performanceMode === 'included_fixed' ? '不适用' : after.performanceBase);
    add('绩效结构', performanceMode(before.performanceMode), performanceMode(after.performanceMode));
    add('确认依据', before.evidence, after.evidence);
  }
  if (release.kind === 'rule') {
    const a = object(before.config), b = object(after.config);
    const oldScope = object(a.employeeScope), nextScope = object(b.employeeScope);
    const oldIds = list(oldScope.employeeIds).map(String), nextIds = list(nextScope.employeeIds).map(String);
    const names = (ids: string[]) => ids.length ? ids.map(person).join('、') : '无';
    add('发薪人员', names(oldIds), names(nextIds));
    const companies = (value: unknown) => list(value).map(id => company(String(id))).join('、') || '无';
    if (list(oldScope.affiliationCompanyIds).length || list(nextScope.affiliationCompanyIds).length) {
      add('按归属公司纳入', companies(oldScope.affiliationCompanyIds), companies(nextScope.affiliationCompanyIds));
    }
    if (list(oldScope.excludedEmployeeIds).length || list(nextScope.excludedEmployeeIds).length) {
      add('从归属公司范围排除', names(list(oldScope.excludedEmployeeIds).map(String)), names(list(nextScope.excludedEmployeeIds).map(String)));
    }
    add('发薪范围依据', oldScope.evidenceRef, nextScope.evidenceRef);
    if (release.previousSnapshot || !release.previousParameterId) {
      const added = nextIds.filter(id => !oldIds.includes(id)), removed = oldIds.filter(id => !nextIds.includes(id));
      if (added.length) add('发薪人员 · 新增', '无', names(added));
      if (removed.length) add('发薪人员 · 移除', names(removed), '无');
    }
    const basis = (value: unknown) => value === 'monthly_workdays' ? '按当月应出勤工作日' : '待配置';
    add('固定工资折算', basis(a.fixedSalaryBasis), basis(b.fixedSalaryBasis));
    const rounding = (value: unknown) => value === 'item_half_up' ? '工资项汇总后四舍五入到分' : '待配置';
    add('舍入规则', rounding(a.rounding), rounding(b.rounding));
    add('正式启用归属月', a.cutoverMonth, b.cutoverMonth);
    add('正常计薪小时单价', a.normalHourly, b.normalHourly);
    for (const [key, label] of Object.entries(hourlyLabels)) add(`${label}小时待遇`, object(a.paidHourly)[key], object(b.paidHourly)[key]);
    const oldMissingPunch = object(a.missingPunch), nextMissingPunch = object(b.missingPunch);
    if (oldMissingPunch.mode || nextMissingPunch.mode) {
      const missingPunchLabel = (mode: unknown) => mode === 'no_deduction' ? '缺卡不扣款' : '待核对';
      add('缺卡计薪口径', missingPunchLabel(oldMissingPunch.mode), missingPunchLabel(nextMissingPunch.mode));
      add('缺卡制度依据', oldMissingPunch.evidenceRef, nextMissingPunch.evidenceRef);
    }
    for (const [key, label] of Object.entries(overtimeLabels)) add(`加班 · ${label}`, object(a.overtime)[key], object(b.overtime)[key]);
    const path = (value: unknown) => list(value).map(id => person(String(id))).join(' → ') || '待配置';
    const mode = (config: Record<string, unknown>) => config.approvalMode === 'approval_only' ? '直接审批' : '先复核后审批';
    add('工资审批方式', mode(a), mode(b));
    add('工资复核路径（按顺序）', a.approvalMode === 'approval_only' ? '无需复核' : path(a.reviewers), b.approvalMode === 'approval_only' ? '无需复核' : path(b.reviewers));
    add('工资审批路径（按顺序）', path(a.approvers), path(b.approvers));
    for (const month of keys(object(a.monthlyUnits), object(b.monthlyUnits))) add(`${month} 计薪单位`, object(a.monthlyUnits)[month], object(b.monthlyUnits)[month]);
    for (const month of keys(object(a.workCalendars), object(b.workCalendars))) {
      const old = object(object(a.workCalendars)[month]), next = object(object(b.workCalendars)[month]);
      const days = (value: unknown) => list(value).map(day => { const row = object(day); return `${text(row.workDate)}：${text(row.units)}天`; }).join('；');
      add(`${month} 工作日日历`, days(old.days), days(next.days));
      add(`${month} 日历版本与依据`, `${text(old.sourceVersion)} · ${text(old.evidenceRef)}`, `${text(next.sourceVersion)} · ${text(next.evidenceRef)}`);
    }
    for (const month of keys(object(a.performance), object(b.performance))) {
      const old = object(object(a.performance)[month]), next = object(object(b.performance)[month]);
      const source = (value: unknown) => (({ manual: 'HR填写金额', official: '正式公示结果', fictional: '虚构验收来源' } as Record<string, string>)[String(value)] ?? '待配置');
      add(`${month} 绩效来源`, source(old.sourceKind), source(next.sourceKind));
      add(`${month} 绩效确认依据`, old.evidenceRef, next.evidenceRef);
      for (const id of keys(object(old.manualAmounts), object(next.manualAmounts))) add(`${month} 人工绩效 · ${person(id)}`, object(old.manualAmounts)[id], object(next.manualAmounts)[id]);
      for (const grade of keys(object(old.coefficients), object(next.coefficients))) add(`${month} ${grade}等系数`, object(old.coefficients)[grade], object(next.coefficients)[grade]);
      if (old.coefficientVersion || next.coefficientVersion) add(`${month} 系数表版本`, old.coefficientVersion, next.coefficientVersion);
    }
  }
  return rows;
}

export function payrollTime(value: unknown): string {
  if (typeof value !== 'string' || !value || !Number.isFinite(new Date(value).getTime())) return '时间未记录';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));
}

export function payrollEvidenceRows(value: unknown): PayrollDisplayRow[] {
  const evidence = object(value), rows: PayrollDisplayRow[] = [];
  const add = (label: string, value: unknown) => { if (value !== undefined && value !== null) rows.push({ label, value: text(value) }); };
  const manual = object(evidence.manualPerformance);
  add('人工绩效工资（元）', manual.amount); add('绩效确认依据', manual.evidenceRef);
  add('本工资项调整（元）', evidence.adjustment);
  if ('openingBalanceId' in evidence) add('历史入薪依据', evidence.openingBalanceId ? '已关联期初记录' : '未关联期初记录');
  const calculated = object(evidence.calculated), calculation = object(calculated.evidence);
  for (const [index, entry] of list(calculation.entries).entries()) {
    const row = object(entry), input = object(row.input), prefix = `分段 ${index + 1}`;
    if ('fixedMonthly' in input) {
      add(`${prefix} 期间`, `${text(input.from)} 至 ${text(input.to)}`);
      add(`${prefix} 固定月薪（元）`, input.fixedMonthly);
      if (input.performanceMode === 'included_fixed') add(`${prefix} 绩效结构`, '含在月薪');
      add(`${prefix} 应出勤 / 完整月工作日`, `${text(input.units)} / ${text(input.monthUnits)}`);
    }
    if ('performanceBase' in row) {
      add(`${prefix} 绩效基数 / 系数`, `${text(input.performanceBase)} / ${text(input.coefficient)}`);
    }
    if ('hours' in input) {
      add(`${prefix} 时长（小时）`, input.hours);
      if ('normalHourly' in input) add(`${prefix} 正常单价 / 假勤待遇`, `${text(input.normalHourly)} / ${text(input.paidHourly)}`);
      if ('hourlyBase' in input) add(`${prefix} 加班基数 / 倍率`, `${text(input.hourlyBase)} / ${text(input.multiplier)}`);
    }
    add(`${prefix} 计算金额（元）`, row.amount);
  }
  add('工资项合计（元）', calculated.amount);
  const input = object(evidence.input), parameter = object(evidence.parameter);
  if (parameter.version !== undefined) add('已审扣缴资料版本', `V${parameter.version}`);
  for (const [key, label] of [['socialInsurance', '个人社保'], ['housingFund', '个人公积金']] as const) {
    const contribution = object(evidence[key]);
    const rule = object(input[key]);
    add(`${label}规则版本`, rule.ruleVersion); add(`${label}确认依据`, rule.evidenceRef); add(`${label}缴费日期`, rule.contributionDate);
    add(`${label}合计（元）`, contribution.amount);
    for (const [index, entry] of list(contribution.entries).entries()) add(`${label}项目 ${index + 1}（元）`, object(entry).amount);
  }
  const tax = object(evidence.tax), cumulative = object(tax.cumulative);
  const taxRule = object(input.tax), opening = object(taxRule.opening);
  add('个税规则版本', taxRule.ruleVersion); add('个税确认依据', taxRule.evidenceRef);
  add('累计期初来源版本', opening.sourceVersion); add('累计期初确认依据', opening.evidenceRef);
  const taxLabels: Record<string, string> = { income: '累计收入', exemptIncome: '累计免税收入', standardDeduction: '累计减除费用', specialDeduction: '累计专项扣除', additionalDeduction: '累计专项附加扣除', otherDeduction: '累计其他扣除', taxRelief: '累计减免税额', taxPaid: '累计已扣个税' };
  for (const [key, label] of Object.entries(taxLabels)) add(`${label}（元）`, cumulative[key]);
  add('累计应纳税所得额（元）', tax.taxableIncome);
  add('结转抵减（不自动退款）（元）', tax.carryForwardCredit);
  return rows;
}

const eventLabels: Record<string, string> = { created: '创建核算批次', calculated: '完成工资核算', submitted: '提交工资审批流程', reviewed: '工资复核通过', approved: '工资审批通过', returned: '退回经办', withdrawn: '撤回重算', voided: '作废未付款版本', settled: '确认税前入薪', net_paid: '确认实发与扣缴', remainder_cancelled: '撤销未付安排', approve: '当前环节通过', return: '退回经办', exported: '下载批准工资表（不代表付款）' };
type TimelineContext = { versions?: PayrollVersion[]; lines?: Pick<PayrollLine, 'id' | 'employeeId' | 'attributionMonth' | 'itemCode' | 'evidence'>[]; netRows?: Pick<PayrollNetRow, 'employeeId' | 'employeeName' | 'employeeNo'>[] };
export function payrollTimeline(records: unknown[], person: (id: string) => string = payrollTracePerson, context: TimelineContext = {}) {
  return records.map(value => {
    const row = object(value), metadata = object(row.metadata);
    const version = context.versions?.find(version => version.version === row.version);
    const lines = context.versions ? version?.lines : context.lines, netRows = context.versions ? version?.netSnapshot?.rows : context.netRows;
    const line = lines?.find(line => line.id === metadata.lineId);
    const employeeId = typeof metadata.employeeId === 'string' ? metadata.employeeId : line?.employeeId;
    const netRow = netRows?.find(value => value.employeeId === employeeId);
    const evidence = object(line?.evidence ?? lines?.find(value => value.employeeId === employeeId)?.evidence);
    const recordedName = netRow?.employeeName || (typeof evidence.employeeName === 'string' ? evidence.employeeName : '');
    const name = recordedName === employeeId ? '' : recordedName;
    const employeeNo = netRow?.employeeNo || evidence.employeeNo;
    const target = [employeeId || metadata.lineId ? name ? `${name}${employeeNo ? ` · ${employeeNo}` : ''}` : '历史人员或工资项未记录，待核对' : '',
      line ? `${line.attributionMonth} · ${itemLabels[line.itemCode] ?? '历史工资项待核对'}` : '',
      typeof metadata.payDate === 'string' ? `发薪日 ${metadata.payDate.slice(0, 10)}` : ''].filter(Boolean).join(' · ');
    return { title: `${eventLabels[String(row.action)] ?? '其他业务记录'}${row.version !== null && row.version !== undefined ? ` · V${row.version}` : ''}`,
      time: payrollTime(row.createdAt), actor: row.actorId ? person(String(row.actorId)) : '办理人未记录',
      target, note: [row.note, metadata.note, metadata.reference].filter((value, index, values) => typeof value === 'string' && value && values.indexOf(value) === index).join('；') };
  });
}
