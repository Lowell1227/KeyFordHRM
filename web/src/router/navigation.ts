import type { RouteRecordRaw } from 'vue-router';
import type { SysRole } from '@/types/enums';
import type { BusinessCapabilities, HrCapability } from '@/types/api.types';
import type { PayrollAccess } from '@/types/payroll.types';
import type { PayrollReturnTarget } from './payroll-return-context';
import { companySelectionQuery, parseCompanySelection } from '../views/compensation/payroll/payroll-company-selection';
import type {
  NavigationGroup,
  NavigationItem,
  NavigationMeta,
  NavigationModule,
  NavigationModuleKey,
} from './navigation.types';

export type NavigationUser = {
  sysRole: SysRole;
  canViewAll: boolean;
  businessCapabilities?: BusinessCapabilities;
  hrCapabilities?: HrCapability[];
  isAssessorOnly?: boolean;
  payrollAccess?: PayrollAccess;
  canManageEmployeeAccounts?: boolean;
  loginMode?: 'test' | 'formal';
};

export function navigationTarget(path: string, current: { path: string; query: Record<string, unknown> }, monthlyReturn?: PayrollReturnTarget | null): string | { path: string; query: Record<string, string> } {
  if (path === '/payroll/my-access' || !path.startsWith('/payroll/') || !current.path.startsWith('/payroll/')) return path;
  if (path === '/payroll/monthly' && monthlyReturn?.path === '/payroll/monthly') return monthlyReturn;
  const query: Record<string, string> = {};
  if (path === '/payroll/monthly') Object.assign(query, companySelectionQuery(parseCompanySelection(current.query)) ?? { subjectIds: '' });
  else if ((path !== '/payroll/approvals' || current.path === path || current.path.startsWith(`${path}/`))
    && typeof current.query.subjectId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(current.query.subjectId)) {
    query.subjectId = current.query.subjectId;
  }
  if (typeof current.query.month === 'string' && /^[2-9]\d{3}-(0[1-9]|1[0-2])$/.test(current.query.month)) query.month = current.query.month;
  return { path, query };
}

export function canAccessAppealLedger(user: NavigationUser): boolean {
  return user.sysRole === 'hr' || (user.sysRole === 'hr_user'
    && Boolean(user.hrCapabilities?.includes('cycle_plan_edit') && user.hrCapabilities.includes('performance_publish')));
}

const moduleDefinitions: Record<
  NavigationModuleKey,
  Pick<NavigationModule, 'label' | 'order' | 'status'>
> = {
  workbench: { label: '工作台', order: 10 },
  performance: { label: '绩效', order: 20 },
  people: { label: '人员', order: 30 },
  recruitment: { label: '招聘', order: 40 },
  compensation: { label: '薪酬', order: 50, status: 'paused' },
  system: { label: '系统管理', order: 60 },
};

export function canAccessRoute(
  route: Pick<RouteRecordRaw, 'meta'> & { name?: unknown },
  user: NavigationUser,
): boolean {
  if (route.name === 'Users' && user.loginMode === 'formal' && user.canManageEmployeeAccounts && !user.isAssessorOnly) return true;
  const access = user.payrollAccess;
  if (route.meta?.myPayslipsOnly) return user.loginMode === 'formal' && !!access?.enabled && !user.isAssessorOnly;
  if (route.meta?.payrollOnly) {
    return Boolean(access?.enabled && route.meta.payrollCapabilities?.length
      && access.subjects.some(subject => route.meta!.payrollCapabilities!.some(cap => subject.capabilities.includes(cap))));
  }
  if (route.meta?.navigation?.module === 'compensation' && !route.meta.payrollOnly
    && access?.enabled && access.subjects.some(subject => subject.capabilities.length)) return false;
  if (route.meta?.talentHiringOnly) return canConfirmHiring(user);
  if (route.meta?.recruitmentEditorOnly) return !user.isAssessorOnly && (['hr', 'system_admin'].includes(user.sysRole)
    || Boolean(user.hrCapabilities?.includes('recruitment_edit'))
    || (user.sysRole === 'hr_user' && Boolean(user.hrCapabilities?.includes('employee_archive_edit'))));
  if (route.meta?.recruitmentDemandOnly) return canReadTalent(user)
    || (!user.isAssessorOnly && Boolean(user.hrCapabilities?.includes('recruitment_demand_review')));
  if (route.meta?.talentPoolOnly) return canReadTalent(user);
  if (route.meta?.recruitmentEntry) return canReadTalent(user) || canConfirmHiring(user)
    || (!user.isAssessorOnly && Boolean(user.hrCapabilities?.includes('recruitment_demand_review')));
  if (route.meta?.appealLedgerOnly) return canAccessAppealLedger(user);
  const scopedCapability = route.meta?.scopedCapability;
  if (scopedCapability && user.businessCapabilities?.[scopedCapability]) return true;
  const capability = route.meta?.capability;
  if (capability) {
    return Boolean(user.businessCapabilities?.[capability]);
  }
  const roles = route.meta?.roles;
  const hrCapabilities = route.meta?.hrCapabilities;
  if (hrCapabilities?.length) {
    return Boolean(
      roles?.includes(user.sysRole)
      || (user.sysRole === 'hr_user' && hrCapabilities.some((item) => user.hrCapabilities?.includes(item))),
    );
  }
  return !roles || roles.includes(user.sysRole);
}

function canConfirmHiring(user: NavigationUser): boolean {
  return !user.isAssessorOnly && (user.sysRole === 'hr' || Boolean(user.hrCapabilities?.includes('talent_hiring_confirm')));
}

function canReadTalent(user: NavigationUser): boolean {
  return !user.isAssessorOnly && (['hr', 'system_admin'].includes(user.sysRole)
    || Boolean(user.hrCapabilities?.includes('recruitment_view'))
    || Boolean(user.hrCapabilities?.includes('recruitment_edit'))
    || (user.sysRole === 'hr_user' && Boolean(user.hrCapabilities?.some(capability =>
      capability === 'employee_archive_edit' || capability === 'employee_archive_review'))));
}

function navigationMeta(route: RouteRecordRaw): NavigationMeta | null {
  const meta = route.meta?.navigation;
  if (!meta || typeof route.name !== 'string') return null;
  return meta;
}

function groupKey(meta: NavigationMeta, route: RouteRecordRaw): string {
  return meta.group ?? `${meta.module}:${String(route.name)}`;
}

export function buildNavigation(
  routes: readonly RouteRecordRaw[], user: NavigationUser,
  visibility: { canMonitorGoals?: boolean; canSeeGoalChanges?: boolean } = {},
): NavigationModule[] {
  const modules = new Map<NavigationModuleKey, NavigationModule>();

  for (const route of routes) {
    const primary = navigationMeta(route);
    if (!primary || !canAccessRoute(route, user)) continue;
    for (const meta of [primary, ...(route.meta?.navigationViews ?? [])]) {
      if (meta.audience === 'recruitment' && !canReadTalent(user)) continue;
      if (meta.audience === 'goal-monitor' && !visibility.canMonitorGoals) continue;
      if (meta.audience === 'goal-changes' && !visibility.canSeeGoalChanges) continue;

      const moduleDefinition = moduleDefinitions[meta.module];
      const module = modules.get(meta.module) ?? {
        key: meta.module,
        ...moduleDefinition,
        defaultPath: route.path,
        groups: [],
      };
      const key = groupKey(meta, route);
      let group = module.groups.find((candidate) => candidate.key === key);
      if (!group) {
        group = { key, label: meta.groupLabel ?? '', collapsedByDefault: meta.collapsedByDefault, items: [] };
        module.groups.push(group);
      }
      if (group.items.some((item) => item.label === meta.label)) continue;

      const item: NavigationItem = {
        name: route.name as NavigationItem['name'],
        path: meta.path ?? route.path,
        label: meta.label,
        order: meta.order,
      };
      group.items.push(item);
      modules.set(meta.module, module);
    }
  }

  return [...modules.values()]
    .map((module) => {
      const groups = module.groups
        .map((group): NavigationGroup => ({
          ...group,
          items: [...group.items].sort((left, right) => left.order - right.order),
        }))
        .sort((left, right) => left.items[0].order - right.items[0].order);
      const status = module.key === 'compensation' && user.payrollAccess?.enabled ? undefined : module.status;
      return { ...module, status, defaultPath: groups[0].items[0].path, groups };
    })
    .sort((left, right) => left.order - right.order);
}
