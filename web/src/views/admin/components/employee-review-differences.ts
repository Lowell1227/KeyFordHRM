import type { EmployeeArchiveEvent, EmployeeDataReview, EmployeeReviewRevision } from '@/api/employee-archives.api';
import { contractTitle } from '@/utils/employee-contract-presentation';
import { employmentChangeLabels } from './employment-presentation';

type RecordValue = Record<string, unknown>;
export type ReviewNames = Partial<Record<'deptId' | 'positionId' | 'managerId' | 'contractSubjectId', Record<string, string>>>;
export type ReviewDifference = { key: string; label: string; kind: '新增' | '修改' | '清空' | '移除' | '未记录'; before: string; after: string };
export type ReviewDifferenceGroup = { key: string; title: string; kind?: '新增' | '修改' | '移除'; fields: ReviewDifference[] };

// 与申请详情使用相同业务字段；只展示允许公开的字段，不遍历未知或加密信息。
const fieldLabels: Record<string, string> = {
  employeeNo: '工号', name: '姓名', phone: '手机号', company: '所属公司', companyText: '所属公司', contractSubjectId: '公司关联',
  deptId: '部门', positionId: '岗位关联', position: '岗位', jobGrade: '职级', jobFamily: '职系', workLocation: '工作地点',
  employeeStatus: '任职状态', status: '任职状态', employmentType: '用工类型', entryDate: '入职日期', effectiveFrom: '生效日期', effectiveDate: '生效日期', effectiveTo: '结束日期', leaveDate: '离职日期', lastWorkingDate: '最后工作日',
  managerId: '花名册直属上级', probationMonths: '试用期（月）', plannedRegularDate: '预计转正日期', actualRegularDate: '实际转正日期', reason: '原因', changeType: '变更类型',
  gender: '性别', birthDate: '出生日期', ethnicity: '民族', education: '学历', professionalTitle: '职称', school: '毕业院校', graduationDate: '毕业日期', major: '专业',
  maritalStatus: '婚姻状况', childrenStatus: '子女状况', childrenCount: '子女数量', politicalStatus: '政治面貌', nativePlace: '籍贯', householdType: '户籍类型', idAddress: '身份证地址', currentAddress: '现住址',
  emergencyContactName: '紧急联系人', emergencyContactRelation: '与联系人关系', emergencyContactPhone: '紧急联系电话', socialSecurityStatus: '社保状态', socialSecurityStartDate: '社保起始日期',
  housingFundStatus: '公积金状态', housingFundStartDate: '公积金起始日期', bankName: '开户行', bankBranch: '开户支行', idNumberConfigured: '身份证', bankAccountConfigured: '银行卡',
};
const contractLabels: Record<string, string> = {
  name: '名称', contractType: '类型', sequence: '顺序', reference: '材料说明', signingCompany: '签约公司', contractSubjectId: '合同主体关联',
  signedAt: '签订日期', effectiveFrom: '生效日期', expiresAt: '到期日期', termType: '期限', originalCompany: '原公司', newCompany: '新公司',
  confidentialityAgreement: '保密协议', nonCompeteAgreement: '竞业协议', portraitAgreement: '肖像协议', images: '图片', attachments: '附件',
};
const dateFields = new Set(['entryDate', 'effectiveFrom', 'effectiveDate', 'effectiveTo', 'lastWorkingDate', 'leaveDate', 'plannedRegularDate', 'actualRegularDate', 'birthDate', 'graduationDate', 'socialSecurityStartDate', 'housingFundStartDate', 'signedAt', 'expiresAt']);
const enumLabels: Record<string, Record<string, string>> = {
  company: { fuede: '孚德', fuede_sports: '孚德体育文化', beijing_fuede: '北京孚德', fansibao: '凡思堡' },
  employeeStatus: { active: '在职', probation: '试用期', pending_entry: '待入职', resigned: '已离职' },
  employmentType: { full_time: '全职', part_time: '兼职', internship: '实习', rehire: '返聘', external: '外部' },
  contractType: { contract: '首签', attachment: '附件', renewal: '续签', transfer: '转签', unclassified: '待分类合同', confidentiality: '保密协议' },
  changeType: employmentChangeLabels,
};

function record(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
}
function records(value: unknown): RecordValue[] { return Array.isArray(value) ? value.map(record) : []; }
function empty(value: unknown): boolean { return value == null || value === '' || (Array.isArray(value) && value.length === 0); }
function comparable(key: string, value: unknown): string {
  if (empty(value) || (key.endsWith('Configured') && !value)) return '';
  if (dateFields.has(key) && typeof value === 'string') return value.slice(0, 10);
  if (key === 'images' || key === 'attachments') return JSON.stringify(records(value).map(item => [item.name, item.url, item.size, item.mimeType]));
  return JSON.stringify(value);
}
export function employeeReviewValuesEqual(key: string, before: unknown, after: unknown): boolean {
  return comparable(key, before) === comparable(key, after);
}
function text(value: unknown): string { return typeof value === 'string' || typeof value === 'number' ? String(value) : ''; }

export function employeeReviewValueDisplay(key: string, value: unknown, source: RecordValue, names: ReviewNames = {}): string {
  if (empty(value) || (key.endsWith('Configured') && !value)) return '未填写';
  if (key === 'phone' || key === 'emergencyContactPhone' || key.endsWith('Configured')) return '已保存';
  if (key === 'deptId') return text(source.departmentName || source.deptName) || names.deptId?.[String(value)] || '已设置（历史名称未记录）';
  if (key === 'positionId') return text(source.positionName || source.position) || names.positionId?.[String(value)] || '已设置（历史岗位未记录）';
  if (key === 'managerId') return text(source.managerName) || names.managerId?.[String(value)] || '已设置（历史姓名未记录）';
  if (key === 'contractSubjectId') return `${text(source.contractSubjectName) || names.contractSubjectId?.[String(value)] || text(source.companyText || source.signingCompany) || '合同主体'} · 已关联`;
  if (key === 'images' || key === 'attachments') return records(value).map(item => text(item.name) || '未命名材料').join('、');
  if (dateFields.has(key)) return text(value).slice(0, 10);
  if (key === 'sequence' && typeof value === 'number') return String(value + 1);
  return enumLabels[key === 'status' ? 'employeeStatus' : key]?.[String(value)] || text(value) || '无法展示';
}

function differences(before: RecordValue, after: RecordValue, labels: Record<string, string>, names: ReviewNames, prefix = '', removed = false): ReviewDifference[] {
  return Object.entries(labels).flatMap(([key, label]) => {
    if (!(key in after) && !removed) return [];
    const previous = before[key], next = after[key];
    if (employeeReviewValuesEqual(key, previous, next)) return [];
    return [{ key: `${prefix}${key}`, label, kind: removed ? '移除' : empty(next) || (key.endsWith('Configured') && !next) ? '清空' : empty(previous) || (key.endsWith('Configured') && !previous) ? '新增' : '修改',
      before: employeeReviewValueDisplay(key, previous, before, names), after: removed ? '已移除' : employeeReviewValueDisplay(key, next, after, names) }];
  });
}

function normalizeContract(value: RecordValue): RecordValue {
  return { ...value, contractType: value.contractType ?? value.kind ?? 'contract', termType: value.termType ?? value.termText };
}

function managerReference(source: RecordValue): RecordValue {
  if (!empty(source.managerId) || !('managerName' in source)) return source;
  // 导入可按姓名提交待解析关系；仅用于对照展示，不把显示名称当成实际用户 ID。
  const name = typeof source.managerName === 'string' ? source.managerName.trim() : '';
  return { ...source, managerId: name ? `name:${name}` : null, managerName: name || null };
}

function employeeCompanyDifference(before: RecordValue, proposed: RecordValue, names: ReviewNames): ReviewDifference[] {
  if (!['company', 'companyText', 'contractSubjectId'].some(key => key in proposed)) return [];
  const after = { ...before, ...proposed };
  const beforeId = text(before.contractSubjectId), afterId = text(after.contractSubjectId);
  // A partial ID change must not borrow the previous company's name.
  if (beforeId !== afterId && !('companyText' in proposed)) delete after.companyText;
  const name = (value: RecordValue) => text(value.companyText) || text(value.contractSubjectName)
    || names.contractSubjectId?.[text(value.contractSubjectId)]
    || (!value.contractSubjectId ? enumLabels.company?.[text(value.company)] || text(value.company) : '')
    || (value.contractSubjectId ? '已关联公司（历史名称未记录）' : '');
  let previous = name(before), next = name(after);
  if (beforeId === afterId && previous === next) return [];
  const kind = !next && !afterId ? '清空' : !previous && !beforeId ? '新增' : '修改';
  // Two distinct directory entries can share a historical display name.
  if (previous === next && beforeId !== afterId) {
    previous += beforeId ? '（原公司关联）' : '（历史名称，未关联）';
    next += afterId ? '（新公司关联）' : '（已取消关联）';
  }
  return [{ key: 'employee.companyText', label: '所属公司', kind, before: previous || '未填写', after: next || '未填写' }];
}

const referenceFields = {
  employee: ['jobGrade', 'jobFamily', 'workLocation'],
  profile: ['education', 'maritalStatus', 'politicalStatus', 'householdType', 'emergencyContactRelation'],
  performance: [],
} as const;

function referenceDifferences(section: keyof typeof referenceFields, before: RecordValue, proposed: RecordValue): ReviewDifference[] {
  return referenceFields[section].flatMap(field => {
    const id = `${field}Id`;
    if (!(field in proposed) && !(id in proposed)) return [];
    const after = { ...before, ...proposed };
    const previousId = text(before[id]), nextId = text(after[id]);
    let previous = text(before[field]), next = text(after[field]);
    if (previousId !== nextId && !(field in proposed)) next = nextId ? '已关联目录（历史名称未记录）' : '';
    if (previous === next && previousId === nextId) return [];
    const kind = !next && !nextId ? '清空' : !previous && !previousId ? '新增' : '修改';
    if (previous === next && previousId !== nextId) {
      previous += previousId ? '（原目录关联）' : '（历史名称，未关联）';
      next += nextId ? '（已关联目录）' : '（已取消关联）';
    }
    return [{ key: `${section}.${field}`, label: fieldLabels[field]!, kind, before: previous || '未填写', after: next || '未填写' }];
  });
}

type ReviewSnapshot = Pick<EmployeeDataReview, 'baseValue' | 'proposedValue' | 'sourceType' | 'changedFields'>;

export function employeeReviewDifferences(request: ReviewSnapshot, names: ReviewNames = {}): ReviewDifferenceGroup[] {
  const groups: ReviewDifferenceGroup[] = [];
  for (const [section, title] of [['employee', '员工任职信息'], ['profile', '员工档案资料'], ['performance', '绩效关系']] as const) {
    const labels = section === 'performance' ? { managerId: '绩效直属上级' } : section === 'employee'
      ? Object.fromEntries(Object.entries(fieldLabels).filter(([key]) => !['company', 'companyText', 'contractSubjectId'].includes(key))) : fieldLabels;
    const before = record(request.baseValue[section]), after = record(request.proposedValue[section]);
    const ordinaryLabels = Object.fromEntries(Object.entries(labels).filter(([key]) => !(referenceFields[section] as readonly string[]).includes(key)));
    const fields = differences(section === 'profile' ? before : managerReference(before), section === 'profile' ? after : managerReference(after), ordinaryLabels, names, `${section}.`);
    fields.push(...referenceDifferences(section, before, after));
    if (section === 'employee') fields.unshift(...employeeCompanyDifference(before, after, names));
    if (section === 'profile') {
      for (const [key, label] of [['idNumber', '身份证'], ['bankAccount', '银行卡']] as const) {
        const configured = `${key}Configured`;
        if (fields.some(field => field.key === `profile.${configured}`)) continue;
        const changed = request.changedFields?.includes(`profile.${key}`);
        if (changed || (request.changedFields === undefined && before[configured] === true && after[configured] === true)) {
          fields.push({ key: `profile.${configured}`, label, kind: changed ? '修改' : '未记录',
            before: before[configured] === true ? '已保存' : '未记录', after: changed ? '已更换' : '变更未记录' });
        }
      }
    }
    if (fields.length) groups.push({ key: section, title, fields });
  }
  // 未携带 contracts 表示本申请不涉及合同，不能把缺省当作删除全部。
  if (!Array.isArray(request.proposedValue.contracts)) return groups;
  const before = records(request.baseValue.contracts).map(normalizeContract);
  const after = records(request.proposedValue.contracts).map(normalizeContract);
  const matched = new Set<RecordValue>();
  after.forEach((contract, index) => {
    const previous = before.find(item => !matched.has(item) && (contract.id ? item.id === contract.id
      : request.sourceType === 'employee_roster_import' && item.contractType === contract.contractType && item.sequence === contract.sequence));
    if (previous) matched.add(previous);
    const proposed = { ...contract };
    if (previous) {
      // 合同主体缺省沿用正式关联，导入不修改已有上传材料。
      for (const key of Object.keys(contractLabels)) {
        if (!(key in proposed) && key !== 'contractSubjectId' && !(['images', 'attachments'].includes(key) && request.sourceType === 'employee_roster_import')) proposed[key] = null;
      }
    }
    const fields = differences(previous ?? {}, proposed, contractLabels, names);
    if (fields.length) groups.push({ key: text(contract.id) || `new-contract-${index}`, title: contractTitle({ ...previous, ...contract }), kind: previous ? '修改' : '新增', fields });
  });
  before.filter(item => !matched.has(item)).forEach((contract, index) => groups.push({
    key: text(contract.id) || `removed-contract-${index}`, title: contractTitle(contract), kind: '移除', fields: differences(contract, {}, contractLabels, names, '', true),
  }));
  return groups;
}

export interface EmployeeEventDifferences {
  differences: ReviewDifferenceGroup[];
  differenceStatus?: '已记录' | '未记录';
  revisionVersion?: number;
}

function snapshotAt(request: EmployeeDataReview, version: number): EmployeeReviewRevision | undefined {
  const matches = (request.revisionHistory ?? []).filter(item => item.version === version
    && (!item.sourceRequestId || item.sourceRequestId === request.id));
  if (request.requestVersion === version) matches.push({ version, proposedValue: request.proposedValue,
    baseValue: request.baseValue, changedFields: request.changedFields });
  // Duplicate or foreign versions are not evidence of which proposal an event used.
  return matches.length === 1 ? matches[0] : undefined;
}

export function employeeEventDifferences(event: EmployeeArchiveEvent, request?: EmployeeDataReview): EmployeeEventDifferences {
  const version = event.newValue?.requestVersion;
  const versionInfo = Number.isInteger(version) && version > 0 ? { revisionVersion: version } : {};
  if (event.action === 'employee_profile_direct_update') {
    const snapshot = (value: unknown) => {
      const source = record(value);
      return 'profile' in source || 'employee' in source ? source : { profile: source };
    };
    return { ...versionInfo, differenceStatus: event.oldValue && event.newValue ? '已记录' : '未记录',
      differences: event.oldValue && event.newValue ? employeeReviewDifferences({
        sourceType: 'manual_archive_change', baseValue: snapshot(event.oldValue), proposedValue: snapshot(event.newValue), changedFields: event.changedFields,
      }) : [] };
  }
  const revision = /^(revise|reopen)_/.test(event.action);
  if (!revision && !/^(submit|approve|reject)_/.test(event.action) && event.action !== 'apply_employee_archive_change') return { differences: [], ...versionInfo };
  const missing: EmployeeEventDifferences = { differences: [], differenceStatus: '未记录',
    ...versionInfo };
  if (!request || !Number.isInteger(version) || version < 1) return missing;
  const after = snapshotAt(request, version);
  const before = revision ? snapshotAt(request, version - 1)?.proposedValue : after?.baseValue;
  if (!after || !before) return missing;
  return { differenceStatus: '已记录', revisionVersion: version,
    differences: employeeReviewDifferences({ sourceType: request.sourceType, baseValue: before, proposedValue: after.proposedValue,
      changedFields: revision ? event.changedFields : event.changedFields ?? after.changedFields }) };
}
