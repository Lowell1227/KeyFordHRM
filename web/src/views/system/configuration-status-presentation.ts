import type { ConfigurationStatus } from '@/api/system-configuration.api';
import type { ConfigurationTarget } from '@/router/configuration-targets';

export const configurationGroups = [
  { name: '钉钉连接', ids: ['dingtalk-login', 'dingtalk-notifications', 'dingtalk-calendar'] },
  { name: '招聘接入', ids: ['recruitment-demand', 'recruitment-mail'] },
  { name: 'AI 能力', ids: ['ai-resume', 'ai-progress-kimi', 'ai-progress-deepseek', 'ai-progress-qwen'] },
  { name: '薪酬设置', ids: ['payroll-attendance', 'payroll-access'] },
] satisfies { name: string; ids: ConfigurationTarget[] }[];

const purposes: Partial<Record<ConfigurationTarget, string>> = {
  'dingtalk-login': '员工钉钉登录与账号绑定',
  'dingtalk-notifications': '向员工发送工作通知',
  'dingtalk-calendar': '同步面试安排到钉钉日程',
  'recruitment-demand': '读取获准的招聘需求审批',
  'recruitment-mail': '只读收取指定目录的招聘邮件',
  'ai-resume': '从简历提取人才资料',
  'ai-progress-kimi': '目标进展识别的可选服务商',
  'ai-progress-deepseek': '目标进展识别及简历解析的服务商',
  'ai-progress-qwen': '目标进展识别的可选服务商',
  'payroll-attendance': '读取算薪所需的钉钉考勤',
  'payroll-access': '薪酬功能开关；工资访问仍按主体授权',
};
export const configurationPurpose = (row: ConfigurationStatus): string => purposes[row.id as ConfigurationTarget] ?? row.id;
export type ConfigurationFilter = 'all' | 'pending' | 'apply' | 'inactive';

type ConfigurationWork = { kind: 'pending' | 'apply' | 'inactive' | 'current'; label: string; reason: string };
const pending = (reason: string): ConfigurationWork => ({ kind: 'pending', label: '需处理', reason });
function hasKnownVersions(row: ConfigurationStatus): row is ConfigurationStatus & { revision: number; appliedRevision: number } {
  return typeof row.revision === 'number' && Number.isInteger(row.revision) && row.revision >= 0
    && typeof row.appliedRevision === 'number' && Number.isInteger(row.appliedRevision)
    && row.appliedRevision >= 0 && row.appliedRevision <= row.revision;
}

export function configurationWork(row: ConfigurationStatus): ConfigurationWork {
  if (row.runtime && hasKnownVersions(row) && (row.runtime.source === 'database' ? row.runtime.revision : 0) !== row.appliedRevision) {
    return pending('生效记录与当前运行版本不一致，请查看配置并重新读取');
  }
  if (row.flags?.some(flag => typeof flag.enabled !== 'boolean')) return pending('部分功能开关状态待核实，请重新读取');
  if (typeof row.enabled !== 'boolean') return pending('当前生效状态待核实，请重新读取');
  if (row.fields.some(field => field.state === 'unknown')) return pending('部分配置字段状态待核实，请查看配置明细');
  if ((row.revision !== undefined || row.appliedRevision !== undefined)
    && !hasKnownVersions(row)) return pending('配置版本待核实，请重新读取');
  if (row.verification === 'failed') return pending('最近核验失败，请查看配置并重新核验');
  const unusedWithoutRecord = !row.enabled && row.revision === 0 && row.appliedRevision === 0
    && row.verification === 'unknown' && row.verifiedAt === null;
  if (!unusedWithoutRecord && !['passed', 'untested'].includes(row.verification)) {
    return pending(row.id === 'recruitment-mail' ? '请在邮箱管理核对各邮箱核验记录' : '核验状态待核实，请查看配置');
  }
  if (configurationDraft(row)) {
    return row.verification === 'passed'
      ? { kind: 'apply', label: '待应用', reason: `草稿版本 ${row.revision} 已通过核验，尚未应用` }
      : pending('草稿尚未应用，请先核验，再明确应用');
  }
  if (row.enabled) {
    const missing = row.fields.filter(field => field.state === 'missing').map(field => field.label);
    if (missing.length) return pending(`当前已启用，但缺少 ${missing.join('、')}`);
    if (row.verification === 'untested') return pending('当前已启用，尚需核验配置或连接');
    if (row.ready === false) return pending('当前已启用，但依赖尚未就绪，请查看配置');
    return { kind: 'current', label: '已启用', reason: '当前无配置待办' };
  }
  const missing = row.fields.some(field => field.state === 'missing');
  return { kind: 'inactive', label: missing ? '未配置（可选）' : '未启用', reason: '当前未使用；需使用时再配置并核验' };
}

export function matchesConfiguration(row: ConfigurationStatus, filter: ConfigurationFilter, keyword: string, name = row.id): boolean {
  const work = configurationWork(row);
  if (filter === 'pending' && !['pending', 'apply'].includes(work.kind)) return false;
  if (filter === 'apply' && !configurationDraft(row)) return false;
  if (filter === 'inactive' && work.kind !== 'inactive') return false;
  const text = [name, row.id, configurationPurpose(row), work.label, work.reason, ...row.fields.map(field => field.label)].join(' ').toLocaleLowerCase();
  return text.includes(keyword.trim().toLocaleLowerCase());
}

const timestamp = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Shanghai' });
export function verificationTime(value: string | null): string {
  if (!value) return '无核验记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '核验时间待核实' : timestamp.format(date);
}

export function configurationSource(row: ConfigurationStatus): string | null {
  if (row.id === 'recruitment-mail' || (row.revision === undefined && row.appliedRevision === undefined)) return null;
  if (row.runtime) {
    if (row.runtime.source === 'database') return row.runtime.revision > 0 ? `当前使用系统配置 · 版本 ${row.runtime.revision}` : '当前运行版本待核实';
    return row.runtime.source === 'deployment' ? '当前运行时读取部署设置' : '当前尚未配置';
  }
  if (!hasKnownVersions(row)) return '当前生效来源待核实';
  if (row.appliedRevision) return `当前使用系统配置 · 版本 ${row.appliedRevision}`;
  return '系统内配置尚未应用；运行时读取部署设置';
}

export function configurationDraft(row: ConfigurationStatus): string | null {
  if (row.id === 'recruitment-mail' || !hasKnownVersions(row) || row.revision === row.appliedRevision) return null;
  return `草稿版本 ${row.revision} · 尚未应用`;
}

export function verificationText(row: ConfigurationStatus): string {
  if (row.id === 'recruitment-mail') return '各邮箱核验状态请查看邮箱管理';
  const provider = row.id.startsWith('ai-progress-');
  if (!provider && (row.revision === 0 || row.revision === undefined) && !row.verifiedAt
    && ['unknown', 'untested'].includes(row.verification)) return '本页面无核验记录';
  const name = provider ? '服务商连接' : row.testKind === 'connection' ? '连接'
    : row.testKind === 'scope' ? '指定样本' : '配置';
  const subject = configurationDraft(row) ? '草稿' : '';
  if (row.verification === 'untested') return `${subject}尚未核验`;
  if (row.verification !== 'passed' && row.verification !== 'failed') return `${subject}核验状态待核实`;
  return `${subject}${name}核验${row.verification === 'passed' ? '通过' : '失败'}`;
}

export function businessState(row: ConfigurationStatus): string {
  if (row.id === 'payroll-access' && row.flags?.length) {
    return row.flags.map(flag => `${flag.label}${typeof flag.enabled !== 'boolean' ? '待核实' : flag.enabled ? '已开启' : '已关闭'}`).join(' · ');
  }
  if (row.id === 'recruitment-mail' && row.configuredCount !== undefined && row.enabledCount !== undefined) {
    return `已配置 ${row.configuredCount} 个 · 已启用 ${row.enabledCount} 个`;
  }
  if (typeof row.enabled !== 'boolean') return '状态待核实';
  if (row.id.startsWith('ai-progress-')) return row.enabled ? '目标进展识别使用中' : '目标进展识别未使用';
  if (row.id === 'recruitment-demand') return row.enabled ? '审批表接入配置已填写' : '审批表接入配置不完整';
  if (row.id === 'dingtalk-login') return row.enabled ? '登录入口已启用' : '登录入口未启用';
  if (row.id === 'dingtalk-notifications') return row.enabled ? '通知实际开关已启用' : '通知实际开关未启用';
  return row.enabled ? '业务开关已启用' : '业务开关未启用';
}

export function configurationAction(row: ConfigurationStatus): string {
  if (row.id === 'recruitment-mail') return '管理招聘邮箱';
  if (row.id === 'recruitment-demand') return '配置审批表接入';
  if (row.id.startsWith('ai-progress-')) return '配置 AI 服务';
  return '查看与配置';
}
