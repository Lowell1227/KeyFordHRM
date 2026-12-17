import type { HrCapability } from './hr-capabilities';

export interface ModulePermissionOption {
  value: HrCapability; label: string; description: string; risk?: 'high'; implies?: HrCapability[];
}
export interface PermissionModule {
  key: string; label: string; scope: string; options: ModulePermissionOption[];
}
const option = (value: HrCapability, label: string, description: string, risk?: 'high', implies?: HrCapability[]): ModulePermissionOption =>
  ({ value, label, description, ...(risk ? { risk } : {}), ...(implies ? { implies } : {}) });
export const PERMISSION_MODULES: PermissionModule[] = [
  { key: 'archives', label: '档案与合同', scope: '全体员工档案；身份证号和银行卡号明文导出仍须验密并加密文件', options: [
    option('employee_archive_view', '档案查看', '查看员工档案，不授予维护、导出、招聘或工资权限。'),
    option('employee_archive_edit', '档案资料维护', '维护员工基础资料，保存即生效。', undefined, ['employee_archive_view']),
    option('employee_archive_review', '档案历史申请审核', '处理现有档案申请，不为日常资料或合同新增审核。', undefined, ['employee_archive_view']),
    option('employee_contract_manage', '合同维护', '新签、续签、转签、更正及删除错误合同；保留变更记录。', undefined, ['employee_archive_view']),
    option('employee_archive_export', '花名册导出', '按所选字段导出；敏感字段沿用本人验密及文件加密。', 'high', ['employee_archive_view']),
  ] },
  { key: 'lifecycle', label: '入离职与转正', scope: '入离职办理按实际人员；转正管理沿用当前全公司办理范围，审批仍检查具体环节', options: [
    option('employee_lifecycle_manage', '入离职办理', '办理入职、再入职、到岗与离职；不自动授予完整档案维护。'),
    option('confirmation_manage', '转正管理与 HR 审批', '在已有转正流程中办理指定环节，不替代员工直属上级。'),
  ] },
  { key: 'organization', label: '组织与基础资料', scope: '公司、部门、岗位和基础字典；不附带招聘、个人敏感资料或薪酬办理', options: [
    option('organization_review', '组织历史申请审核', '审核原有部门和岗位历史申请；不授予组织日常维护，也不新增审批流程。'),
    option('organization_edit', '组织架构维护', '维护公司、部门与岗位，组织负责人不自动变成员工绩效上级。'),
    option('personnel_reference_edit', '基础资料维护', '维护启用的合同主体及人员基础字典，不授予员工合同维护。'),
    option('employee_directory_export', '基础名册导出', '仅导出姓名、工号、部门、岗位等原有基础列，不包含完整档案或身份证、银行卡。'),
  ] },
  { key: 'recruitment', label: '招聘', scope: '招聘查看、经办及导出涉及全部招聘资料；面试参与人仍仅看本人参与内容', options: [
    option('recruitment_view', '招聘查看', '查看人才、应聘与面试资料，不允许维护或导出。'),
    option('recruitment_edit', '招聘经办', '维护人才、简历、应聘和面试，不授予录用确认或档案维护。', undefined, ['recruitment_view']),
    option('recruitment_manage', '招聘资料管理', '删除人才、管理对外分享、退回他人面试反馈；不授予录用确认、需求审核或导出。', 'high', ['recruitment_view', 'recruitment_edit']),
    option('recruitment_demand_review', '招聘需求审核', '审核招聘需求，不自动授予全量人才资料。'),
    option('talent_hiring_confirm', '人才录用确认', '处理录用确认，保留原经办人不得自审的限制。'),
    option('recruitment_export', '招聘资料导出', '导出招聘资料，不授予员工花名册导出。', 'high', ['recruitment_view']),
  ] },
  { key: 'performance', label: '绩效', scope: '具体周期的办理人、审批关系和已启动任务快照仍然有效；流程全局查看单独授权', options: [
    option('cycle_plan_edit', '周期与绩效基础维护', '创建及维护本人负责的周期、指标模板与绩效面谈台账，不自动成为员工评分人。'),
    option('cycle_plan_review', '周期审核', '处理已有流程的周期审核。'),
    option('performance_calibration', '绩效校准', '在已有周期和校准流程内办理。'),
    option('performance_publish', '结果公示', '仅按已有审批结果发布。'),
    option('performance_lifecycle_view', '绩效流程全局查看', '查看全局绩效流程，不授予修改或删除。'),
    option('performance_global_manage', '绩效全局维护', '承接全局目标与办理协调，不替代指定审批人、不改已启动任务快照。', 'high'),
    option('cycle_terminate', '终止考核周期', '终止符合现有业务条件的周期。', 'high'),
    option('cycle_delete', '删除已终止周期', '仅删除满足现有条件的已终止周期。', 'high'),
    option('performance_lifecycle_terminate', '终止绩效流程', '按原规则终止具体流程。', 'high'),
    option('performance_lifecycle_delete', '删除绩效记录', '按原规则删除允许删除的记录。', 'high'),
  ] },
  { key: 'accounts', label: '员工账号', scope: '员工账号开通、暂停、恢复及本人重新设密；不允许分配模块权限', options: [
    option('employee_account_manage', '管理员工账号', '正式身份下直接办理账号；试用期同样支持，开通前须已核验钉钉关联。', 'high'),
  ] },
];

export function permissionModule(key: string) { return PERMISSION_MODULES.find(module => module.key === key); }
export function modulePermissionProjection(user: { authVersion: number; hrCapabilities: string[] }) {
  return { version: user.authVersion, capabilities: [...user.hrCapabilities], modules: PERMISSION_MODULES };
}
