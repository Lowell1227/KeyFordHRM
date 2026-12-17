import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional, StreamableFile } from '@nestjs/common';
import { EmployeeAccountAccessService } from './employee-account-access.service';
import { Prisma } from '@prisma/client';
import { archiveIssueSourceSystems, archiveIssueStates } from '@/employee-archives/employee-archive-issues';
import { currentArchiveFactsSelect, loadCurrentArchiveIssues } from '@/employee-archives/employee-archive-current-issues';
import { approvedEmploymentSourceWhere } from '@/employee-archives/employment-timeline';
import { AccountType, ExternalIdentityProvider, SysRole, UserStatus, EmploymentType } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import { DataScopeService } from '@/common/services/data-scope.service';
import { PaginationDto, paginated, Paginated } from '@/common/dto/pagination.dto';
import { AuthUser } from '@/common/types/auth.types';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { buildRosterWorkbook, parseRosterExportColumns, RosterWorkbookItem } from './users.excel';
import { canExportArchiveFields, rosterExportFieldGroups, SENSITIVE_ROSTER_EXPORT_COLUMNS } from './roster-export-catalog';
import { rosterArchiveCells } from './roster-export-data';
import { companyTenure, type CompanyTenureSubject } from '@/common/personnel/company-tenure';
import { UserQueryDto } from './dto/user-query.dto';
import { UpdateManagerDto } from './dto/update-manager.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { UpdateUserSettingsDto } from './dto/update-user-settings.dto';
import { SetPasswordDto } from './dto/set-password.dto';
import {
  BusinessCapabilitiesService,
  BusinessIdentity,
} from '@/auth/business-capabilities.service';
import { hasHrCapability } from '@/auth/hr-capabilities';
import { currentWorkerWhere, CURRENT_WORKER_STATUSES } from '@/common/personnel/current-worker';
import { cancelledOnboardingIds, firstHireArrivalCount, firstHireArrivalUnconfirmed } from '@/employee-archives/cancelled-onboarding-directory';
import { activeApplicationWhere } from '@/employee-archives/employee-data-change-view';
import { RosterSensitiveExportService } from './roster-sensitive-export.service';
import { SensitiveRosterExportDto } from './dto/sensitive-roster-export.dto';

export type SystemPermission = 'standard_user' | 'hr_user' | 'hr_admin' | 'system_admin';

const EDITABLE_SYSTEM_ROLES = new Set<SysRole>([
  SysRole.employee,
  SysRole.hr_user,
  SysRole.hr,
  SysRole.system_admin,
]);

export function toSystemPermission(sysRole: SysRole): SystemPermission {
  if (sysRole === SysRole.system_admin) return 'system_admin';
  if (sysRole === SysRole.hr) return 'hr_admin';
  if (sysRole === SysRole.hr_user) return 'hr_user';
  return 'standard_user';
}

/** 花名册单次导出上限，超出需缩小筛选范围。 */
export const ROSTER_EXPORT_MAX = 5000;

function directoryArrivalFields(person: CompanyTenureSubject & {
  entryDate: Date | null; _count: { employeeChangeRequests: number };
}) {
  const unconfirmed = firstHireArrivalUnconfirmed(person);
  return {
    firstHireArrivalUnconfirmed: unconfirmed,
    entryDate: unconfirmed ? null : person.entryDate,
    companyTenure: unconfirmed ? '' : companyTenure(person),
  };
}

/** 用户列表项字段（参考后端文档 3.2） */
export interface UserListItem {
  id: string;
  employeeNo: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  deptId: string | null;
  deptName: string | null;
  position: string | null;
  sysRole: SysRole;
  systemPermission: SystemPermission;
  hrCapabilities: string[];
  businessIdentities: BusinessIdentity[];
  status: UserStatus;
  employmentType: EmploymentType;
  directManagerId: string | null;
  directManagerName: string | null;
  directReportCount: number;
  isAssessorOnly: boolean;
  canViewAll: boolean;
  entryDate: Date | null;
  companyTenure: string;
  dingtalkBindingState: 'unbound' | 'enabled' | 'disabled';
  accountAccessState?: string;
  archivedAt: Date | null;
  matchedHistoricalEmployeeNo: string | null;
  archiveWarnings?: Array<{ field: string; message: string }>;
  archiveIssueCount?: number;
  cancelledOnboardingId?: string;
  firstHireArrivalUnconfirmed?: boolean;
  currentApplications?: Array<{ id: string; sourceType: string; onboardingStatus: string | null;
    profileReviewStatus: string; performanceReviewStatus: string; updatedAt: Date }>;
}

/** 用户详情字段 */
export interface UserDetail {
  accountAccessState?: string | null;
  id: string;
  employeeNo: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  avatarUrl: string | null;
  deptId: string | null;
  deptName: string | null;
  deptPath: string | null;
  position: string | null;
  sysRole: SysRole;
  systemPermission: SystemPermission;
  hrCapabilities: string[];
  businessIdentities: BusinessIdentity[];
  status: UserStatus;
  employmentType: EmploymentType;
  directManagerId: string | null;
  directManagerName: string | null;
  isAssessorOnly: boolean;
  canViewAll: boolean;
  entryDate: Date | null;
  leaveDate: Date | null;
  createdAt: Date;
  archivedAt: Date | null;
}

/** 用户摘要（用于更新后返回） */
export interface UserSummary {
  id: string;
  employeeNo: string | null;
  name: string;
  sysRole: SysRole;
  status: UserStatus;
  deptId: string | null;
  directManagerId: string | null;
}

/** Direct report roster item used by manager workspaces. */
export interface DirectReportItem extends UserSummary {
  avatarUrl: string | null;
  deptName: string | null;
  position: string | null;
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dataScope: DataScopeService,
    private readonly businessCapabilities: BusinessCapabilitiesService,
    private readonly sensitiveExport?: RosterSensitiveExportService,
    @Optional() private readonly accounts?: EmployeeAccountAccessService,
  ) {}

  /** 构建用户列表查询条件（列表与导出共用，保证所见即所得）。 */
  private async buildUserListWhere(dto: UserQueryDto, viewer: AuthUser): Promise<{
    where: Prisma.UserWhereInput;
    scopeFilter: Prisma.UserWhereInput;
    cancelled?: Map<string, string>;
  }> {
    if (dto.needsMaintenance && !hasHrCapability(viewer, 'employee_archive_view')) {
      throw new ForbiddenException('无权限查看员工档案待完善事项');
    }
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(dto.accountAccessState ? { accountAccessState: dto.accountAccessState } : {}),
      archivedAt: dto.archived ? { not: null } : null,
      ...(dto.includeTestAccounts
        ? { accountType: { in: [AccountType.employee, AccountType.test] } }
        : { accountType: AccountType.employee }),
    };

    // 部门过滤（含子部门）
    if (dto.unassigned) {
      where.deptId = null;
    } else if (dto.deptId) {
      const subDeptIds = await this.dataScope.getSubDeptIds(dto.deptId);
      where.deptId = { in: subDeptIds };
    }

    // 状态过滤
    if (dto.archived) {
      where.status = UserStatus.resigned;
    } else if (dto.status) {
      where.status = dto.status;
    } else if (!dto.includeResigned) {
      where.status = { not: UserStatus.resigned };
    }

    // 用工类型过滤
    if (dto.employmentType) {
      where.employmentType = dto.employmentType;
    }

    // 系统权限过滤（employee 同时兼容尚未归一化的历史业务角色值）
    if (dto.sysRole) {
      where.sysRole = dto.sysRole === SysRole.employee
        ? { notIn: [SysRole.hr_user, SysRole.hr, SysRole.system_admin] }
        : dto.sysRole;
    }

    // 关键词过滤（name / employeeNo 不区分大小写）
    if (dto.keyword) {
      where.OR = [
        { name: { contains: dto.keyword, mode: 'insensitive' } },
        { employeeNo: { contains: dto.keyword, mode: 'insensitive' } },
        { employeeNumberAssignments: { some: {
          employeeNo: { contains: dto.keyword, mode: 'insensitive' },
          status: 'historical',
        } } },
      ];
    }

    // 数据权限范围叠加（viewer 只能看到自己有权限的数据）
    const scopeFilter = await this.dataScope.getVisibleEmployeeFilter(viewer, 'directory');
    if (Object.keys(scopeFilter).length > 0) {
      where.AND = [scopeFilter];
    }
    if (dto.eligibleFor === 'cycle_owner') {
      where.AND = [scopeFilter, { status: { in: CURRENT_WORKER_STATUSES }, archivedAt: null, deletedAt: null,
        isAssessorOnly: false, hrCapabilities: { has: 'cycle_plan_edit' } }];
    }
    if (dto.eligibleFor === 'direct_manager') {
      Object.assign(where, currentWorkerWhere, { accountType: AccountType.employee });
    }
    let cancelled: Map<string, string> | undefined;
    if (dto.cancelledOnboarding !== undefined) {
      if (!hasHrCapability(viewer, 'employee_archive_view') && !hasHrCapability(viewer, 'employee_lifecycle_manage')) {
        throw new ForbiddenException('无权限查看入职办理状态');
      }
      cancelled = await cancelledOnboardingIds(this.prisma);
      const ids = [...cancelled.keys()];
      where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        { status: UserStatus.pending_entry, id: dto.cancelledOnboarding ? { in: ids } : { notIn: ids } }];
    }
    if (dto.needsMaintenance) {
      // Evaluate the authorized result set before pagination; never filter only the visible page.
      const candidates = await this.prisma.user.findMany({ where, select: { ...currentArchiveFactsSelect,
        name: true, employeeNo: true, employmentType: true, position: true, positionId: true,
        directManagerId: true, plannedRegularDate: true } });
      const warnings = await this.getArchiveWarnings(candidates);
      const ids = candidates.filter(u => (warnings.get(u.id)?.length ?? 0) > 0).map(u => u.id);
      where.AND = [...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []), { id: { in: ids } }];
    }
    return { where, scopeFilter, cancelled };
  }

  /** GET /users — 查询用户列表 */
  async findAll(dto: UserQueryDto, viewer: AuthUser): Promise<Paginated<UserListItem>> {
    if (hasHrCapability(viewer, 'employee_account_manage') && !['hr', 'system_admin'].includes(viewer.sysRole)
      && !viewer.hrCapabilities?.some(value => ['employee_archive_edit', 'employee_archive_review', 'organization_edit', 'cycle_plan_edit', 'cycle_plan_review'].includes(value))) {
      if (!this.accounts) throw new ForbiddenException('账号管理目录尚未就绪');
      await this.accounts.assertManager(this.prisma, viewer);
      const where: Prisma.UserWhereInput = { deletedAt: null, archivedAt: null, accountType: 'employee',
        ...(dto.status ? { status: dto.status } : !dto.includeResigned ? { status: { not: UserStatus.resigned } } : {}),
        ...(dto.accountAccessState ? { accountAccessState: dto.accountAccessState } : {}),
        ...(dto.keyword ? { OR: [{ name: { contains: dto.keyword, mode: 'insensitive' } }, { employeeNo: { contains: dto.keyword, mode: 'insensitive' } }] } : {}) };
      const [users, total] = await this.prisma.$transaction([
        this.prisma.user.findMany({ where, skip: dto.skip, take: dto.take, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true, name: true, employeeNo: true, status: true, accountAccessState: true, sysRole: true, deptId: true, position: true,
            dept: { select: { name: true } }, employmentType: true, externalIdentityBindings: { where: { provider: 'dingtalk', endedAt: null }, select: { status: true }, take: 1 } } }),
        this.prisma.user.count({ where }),
      ]);
      return paginated(users.map(u => ({ id: u.id, employeeNo: u.employeeNo, name: u.name, phone: null, email: null, avatarUrl: null,
        deptId: u.deptId, deptName: u.dept?.name ?? null, position: u.position, sysRole: u.sysRole, systemPermission: toSystemPermission(u.sysRole),
        hrCapabilities: [], businessIdentities: [], status: u.status, employmentType: u.employmentType, directManagerId: null, directManagerName: null,
        directReportCount: 0, isAssessorOnly: false, canViewAll: false, entryDate: null, companyTenure: '', archivedAt: null,
        matchedHistoricalEmployeeNo: null, accountAccessState: u.accountAccessState,
        dingtalkBindingState: (u.externalIdentityBindings[0]?.status ?? 'unbound') as UserListItem['dingtalkBindingState'] })), total, dto);
    }
    const { where, scopeFilter, cancelled } = await this.buildUserListWhere(dto, viewer);

    const [total, users] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        skip: dto.skip,
        take: dto.take,
        include: {
          _count: firstHireArrivalCount,
          employmentHistory: {
            where: approvedEmploymentSourceWhere,
            select: { id: true, effectiveFrom: true, effectiveTo: true, entryDate: true, leaveDate: true, employeeStatus: true },
          },
          dept: { select: { name: true } },
          directManager: { select: { name: true } },
          externalIdentityBindings: {
            where: { provider: ExternalIdentityProvider.dingtalk, endedAt: null },
            select: { status: true },
            take: 1,
          },
          employeeNumberAssignments: {
            where: { status: 'historical' },
            select: { employeeNo: true },
            orderBy: { effectiveFrom: 'desc' },
          },
          employeeChangeRequests: {
            where: activeApplicationWhere(),
            select: { id: true, sourceType: true, onboardingStatus: true, profileReviewStatus: true,
              performanceReviewStatus: true, updatedAt: true, intakeType: true, appliedAt: true,
              proposedValue: true }, orderBy: { updatedAt: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const userIds = users.map((user) => user.id);
    const [identitiesByUser, directReportGroups] = await Promise.all([
      this.businessCapabilities.getIdentitySummariesForUsers(userIds),
      userIds.length ? this.prisma.user.groupBy({
        by: ['directManagerId'],
        where: { ...this.directReportWhere(scopeFilter), directManagerId: { in: userIds } },
        _count: { _all: true },
      }) : [],
    ]);
    const directReportCounts = new Map<string | null, number>(
      directReportGroups.map((group) => [group.directManagerId, group._count._all] as const),
    );
    const canViewArchive = hasHrCapability(viewer, 'employee_archive_view');
    const cancelledIds = cancelled ?? (canViewArchive
      ? await cancelledOnboardingIds(this.prisma, users.filter(u => u.status === UserStatus.pending_entry).map(u => u.id))
      : undefined);
    const archiveWarnings = canViewArchive ? await this.getArchiveWarnings(users) : new Map();
    const items: UserListItem[] = users.map((u) => ({
      id: u.id,
      employeeNo: u.employeeNo,
      name: u.name,
      phone: canViewArchive ? u.phone : null,
      email: canViewArchive ? u.email : null,
      avatarUrl: u.avatarUrl,
      deptId: u.deptId,
      deptName: u.dept?.name ?? null,
      position: u.position,
      sysRole: u.sysRole,
      systemPermission: toSystemPermission(u.sysRole),
      hrCapabilities: viewer.sysRole === SysRole.system_admin ? u.hrCapabilities : [],
      businessIdentities: identitiesByUser.get(u.id) ?? [],
      status: u.status,
      cancelledOnboardingId: cancelledIds?.get(u.id),
      ...directoryArrivalFields(u),
      employmentType: u.employmentType,
      directManagerId: u.directManagerId,
      directManagerName: u.directManager?.name ?? null,
      directReportCount: directReportCounts.get(u.id) ?? 0,
      isAssessorOnly: u.isAssessorOnly,
      canViewAll: u.canViewAll,
      dingtalkBindingState: u.externalIdentityBindings[0]?.status ?? 'unbound',
      accountAccessState: u.accountAccessState,
      archivedAt: u.archivedAt,
      ...(canViewArchive ? { archiveWarnings: archiveWarnings.get(u.id) ?? [], archiveIssueCount: archiveWarnings.get(u.id)?.length ?? 0 } : {}),
      currentApplications: hasHrCapability(viewer, 'employee_archive_edit') || hasHrCapability(viewer, 'employee_archive_review')
        ? (u.employeeChangeRequests ?? []).map(({ proposedValue, ...request }) => ({ ...request,
          proposedValue: { employee: {
            changeType: (proposedValue as any)?.employee?.changeType,
            employeeStatus: (proposedValue as any)?.employee?.employeeStatus,
            effectiveFrom: (proposedValue as any)?.employee?.effectiveFrom,
          } },
        })) : undefined,
      matchedHistoricalEmployeeNo: dto.keyword
        ? (u.employeeNumberAssignments.find((item) => item.employeeNo.toLowerCase().includes(dto.keyword!.toLowerCase()))?.employeeNo ?? null)
        : null,
    }));

    return paginated(items, total, dto);
  }

  exportFields(viewer: AuthUser) {
    return rosterExportFieldGroups(viewer);
  }

  /** GET /users/export — 按当前查询范围和所选模块字段导出花名册。 */
  async exportRoster(dto: UserQueryDto, viewer: AuthUser): Promise<StreamableFile> {
    const columns = parseRosterExportColumns(dto.columns, viewer);
    if (columns.some(key => SENSITIVE_ROSTER_EXPORT_COLUMNS.includes(key))) throw new BadRequestException('导出身份证号或银行卡号需要验证账号密码并设置Excel打开密码');
    return this.createRosterExport(dto, viewer);
  }

  async exportSensitiveRoster(dto: SensitiveRosterExportDto, viewer: AuthUser): Promise<StreamableFile> {
    const columns = parseRosterExportColumns(dto.columns, viewer);
    if (!columns.some(key => SENSITIVE_ROSTER_EXPORT_COLUMNS.includes(key))) throw new BadRequestException('请选择身份证号或银行卡号，或使用普通导出');
    if (!this.sensitiveExport) throw new ForbiddenException('敏感导出不可用');
    await this.sensitiveExport.authorize(viewer, dto);
    return this.createRosterExport(dto, viewer, dto.filePassword);
  }

  private async createRosterExport(dto: UserQueryDto, viewer: AuthUser, filePassword?: string): Promise<StreamableFile> {
    const columns = parseRosterExportColumns(dto.columns, viewer);
    const archiveAccess = canExportArchiveFields(viewer);
    const { where, scopeFilter, cancelled } = await this.buildUserListWhere(dto, viewer);
    const total = await this.prisma.user.count({ where });
    if (total > ROSTER_EXPORT_MAX) {
      throw new BadRequestException(`导出范围 ${total} 人超过上限 ${ROSTER_EXPORT_MAX}，请缩小筛选范围`);
    }
    const users = await this.prisma.user.findMany({
        where,
        take: ROSTER_EXPORT_MAX,
        include: {
          _count: firstHireArrivalCount,
          employmentHistory: {
            where: approvedEmploymentSourceWhere,
            select: { id: true, effectiveFrom: true, effectiveTo: true, createdAt: true, entryDate: true, leaveDate: true, employeeStatus: true,
              ...(archiveAccess ? { company: true, companyText: true, jobGrade: true, jobFamily: true, workLocation: true,
                plannedRegularDate: true, actualRegularDate: true,
                probationMonths: true, directManager: { select: { name: true } }, contractSubject: { select: { name: true } } } as const : {}),
            },
          },
          dept: { select: { name: true, ...(archiveAccess ? { fullPath: true, company: true } as const : {}) } },
          ...(archiveAccess ? {
            employeeProfile: { select: {
              phone: true, gender: true, birthDate: true, ethnicity: true, education: true, professionalTitle: true,
              school: true, graduationDate: true, major: true, maritalStatus: true, childrenStatus: true, childrenCount: true,
              politicalStatus: true, nativePlace: true, householdType: true, idAddress: true, idNumberFingerprint: true,
              ...(filePassword && columns.includes('idNumber') ? { idNumberEncrypted: true } as const : {}),
              ...(filePassword && columns.includes('bankAccount') ? { bankAccountEncrypted: true } as const : {}),
              currentAddress: true, emergencyContactName: true, emergencyContactRelation: true, emergencyContactPhone: true,
              socialSecurityStatus: true, socialSecurityStartDate: true, housingFundStatus: true, housingFundStartDate: true,
              bankName: true, bankBranch: true, bankAccountFingerprint: true,
            } },
            employeeContracts: { select: {
              id: true, sequence: true, contractType: true, name: true, signingCompany: true, signedAt: true, effectiveFrom: true,
              expiresAt: true, termType: true, originalCompany: true, newCompany: true, confidentialityAgreement: true,
              nonCompeteAgreement: true, portraitAgreement: true, isActive: true, createdAt: true,
              contractSubject: { select: { name: true } },
            } },
          } as const : {}),
          directManager: { select: { name: true } },
          externalIdentityBindings: {
            where: { provider: ExternalIdentityProvider.dingtalk, endedAt: null },
            select: { status: true },
            take: 1,
          },
        },
        orderBy: { createdAt: 'desc' },
      });
    const directReportGroups = users.length ? await this.prisma.user.groupBy({
      by: ['directManagerId'],
      where: { ...this.directReportWhere(scopeFilter), directManagerId: { in: users.map((user) => user.id) } },
      _count: { _all: true },
    }) : [];
    const directReportCounts = new Map<string | null, number>(
      directReportGroups.map((group) => [group.directManagerId, group._count._all] as const),
    );
    const cancelledIds = cancelled ?? (archiveAccess
      ? await cancelledOnboardingIds(this.prisma, users.filter(u => u.status === UserStatus.pending_entry).map(u => u.id))
      : undefined);
    const items: RosterWorkbookItem[] = users.map((u) => ({
      id: u.id,
      employeeNo: u.employeeNo,
      name: u.name,
      phone: u.phone,
      email: u.email,
      avatarUrl: u.avatarUrl,
      deptId: u.deptId,
      deptName: u.dept?.name ?? null,
      position: u.position,
      sysRole: u.sysRole,
      systemPermission: toSystemPermission(u.sysRole),
      hrCapabilities: u.hrCapabilities,
      businessIdentities: [],
      status: u.status,
      cancelledOnboardingId: cancelledIds?.get(u.id),
      ...directoryArrivalFields(u),
      employmentType: u.employmentType,
      directManagerId: u.directManagerId,
      directManagerName: u.directManager?.name ?? null,
      directReportCount: directReportCounts.get(u.id) ?? 0,
      isAssessorOnly: u.isAssessorOnly,
      canViewAll: u.canViewAll,
      dingtalkBindingState: u.externalIdentityBindings[0]?.status ?? 'unbound',
      archivedAt: u.archivedAt,
      matchedHistoricalEmployeeNo: null,
      ...(archiveAccess ? { archiveFields: { ...rosterArchiveCells(u), ...(filePassword && columns.includes('idNumber') ? {
        idNumber: this.sensitiveExport!.decryptIdentity(u.employeeProfile?.idNumberEncrypted),
      } : {}), ...(filePassword && columns.includes('bankAccount') ? {
        bankAccount: this.sensitiveExport!.decryptIdentity(u.employeeProfile?.bankAccountEncrypted, '银行卡'),
      } : {}) }, contracts: u.employeeContracts ?? [] } : {}),
    }));
    const workbook = await buildRosterWorkbook(items, columns);
    const plain = Buffer.from(await workbook.xlsx.writeBuffer());
    let buffer: Buffer = plain;
    if (filePassword) {
      try { buffer = await this.sensitiveExport!.encryptWorkbook(plain, filePassword); }
      finally { plain.fill(0); }
    }
    if (filePassword) {
      try { await this.sensitiveExport!.assertCurrentPermission(viewer); }
      catch (error) { buffer.fill(0); throw error; }
    }
    await this.prisma.auditLog.create({ data: {
      userId: viewer.id,
      action: 'export_employee_roster',
      entityType: 'employee_roster_export',
      newValue: { total: items.length, columns, ...(filePassword ? { encrypted: true, identityIncluded: columns.includes('idNumber'), bankAccountIncluded: columns.includes('bankAccount') } : {}), filters: {
        deptId: dto.deptId ?? null, status: dto.status ?? null,
        ...(dto.cancelledOnboarding !== undefined ? { cancelledOnboarding: dto.cancelledOnboarding } : {}),
        sysRole: dto.sysRole ?? null, archived: dto.archived ?? false,
        includeResigned: dto.includeResigned ?? false,
        employmentType: dto.employmentType ?? null, unassigned: dto.unassigned ?? false,
        includeTestAccounts: dto.includeTestAccounts ?? false, eligibleFor: dto.eligibleFor ?? null,
      } },
    } });
    const date = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const filename = encodeURIComponent(`花名册-${date}.xlsx`);
    if (filePassword) {
      try { await this.sensitiveExport!.assertCurrentPermission(viewer); }
      catch (error) { buffer.fill(0); throw error; }
    }
    return new StreamableFile(buffer as unknown as Buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="roster-export.xlsx"; filename*=UTF-8''${filename}`,
    });
  }

  private async getArchiveWarnings(users: Array<{ id: string } & Record<string, unknown>>) {
    const result = new Map<string, Array<{ field: string; message: string }>>();
    if (!users.length) return result;
    const requests = await this.prisma.employeeDataChangeRequest.findMany({
      where: { userId: { in: users.map((user) => user.id) }, sourceSystem: { in: archiveIssueSourceSystems },
        profileReviewStatus: 'approved', appliedAt: { not: null }, archivedAt: null, cancelledAt: null },
      select: { id: true, userId: true, requestVersion: true, sourceSystem: true, profileReviewStatus: true, appliedAt: true,
        proposedValue: true, validationWarnings: true, user: { select: {
        employeeProfile: true,
        employmentHistory: { where: { AND: [approvedEmploymentSourceWhere, { effectiveFrom: { lte: new Date() } }] }, orderBy: { effectiveFrom: 'desc' }, take: 1 },
        employeeContracts: true,
      } } },
    });
    const usersById = new Map(users.map((user) => [user.id, user]));
    const seen = new Set<string>();
    for (const request of requests) {
      if (!request.userId || !Array.isArray(request.validationWarnings)) continue;
      const user = usersById.get(request.userId);
      for (const { issue, warningIndex } of archiveIssueStates(request, { ...user, ...request.user })) {
        const warning = request.validationWarnings[warningIndex] as Prisma.JsonObject;
        const { field, message } = issue;
        const identity = issue.kind === 'conflict' ? issue.id : JSON.stringify([request.userId, field, message, warning.contractId]);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const warnings = result.get(request.userId) ?? [];
        warnings.push({ field, message });
        result.set(request.userId, warnings);
      }
    }
    const current = await loadCurrentArchiveIssues(this.prisma, users.filter(u => u.accountType === AccountType.employee && !u.archivedAt).map(u => u.id));
    for (const [userId, issues] of current) {
      if (issues.length) result.set(userId, [...(result.get(userId) ?? []), ...issues.map(({ field, message }) => ({ field, message }))]);
    }
    return result;
  }

  /** GET /users/:id — 查询用户详情 */
  async findOne(id: string, viewer: AuthUser): Promise<UserDetail> {
    if (viewer.isAssessorOnly && viewer.id !== id) throw new ForbiddenException('纯评审账号只能查看本人资料');
    // 权限检查：本人 / HR / system_admin / canViewAll
    const canViewDirectly =
      viewer.id === id ||
      viewer.sysRole === SysRole.system_admin ||
      hasHrCapability(viewer, 'employee_archive_view') ||
      hasHrCapability(viewer, 'employee_lifecycle_manage') ||
      hasHrCapability(viewer, 'organization_edit') ||
      viewer.canViewAll === true;

    if (!canViewDirectly) {
      const target = await this.prisma.user.findUnique({
        where: { id, deletedAt: null },
        select: { directManagerId: true },
      });
      if (!target) {
        throw new NotFoundException({
          code: ERROR_CODE.NOT_FOUND,
          message: '用户不存在',
        });
      }
      if (target.directManagerId !== viewer.id) {
        throw new ForbiddenException({
          code: ERROR_CODE.FORBIDDEN,
          message: '无权限查看该用户',
        });
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
      include: {
        _count: firstHireArrivalCount,
        employmentHistory: { where: approvedEmploymentSourceWhere, select: { id: true }, take: 1 },
        dept: { select: { name: true, fullPath: true } },
        directManager: { select: { name: true } },
      },
    });

    if (!user) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '用户不存在',
      });
    }

    const identities = await this.businessCapabilities.getIdentitySummariesForUsers([user.id]);
    const canReadPersonal = viewer.id === id || hasHrCapability(viewer, 'employee_archive_view');
    return {
      accountAccessState: user.accountType === AccountType.service ? null : user.accountAccessState,
      id: user.id,
      employeeNo: user.employeeNo,
      name: user.name,
      phone: canReadPersonal ? user.phone : null,
      email: canReadPersonal ? user.email : null,
      avatarUrl: user.avatarUrl,
      deptId: user.deptId,
      deptName: user.dept?.name ?? null,
      deptPath: user.dept?.fullPath ?? null,
      position: user.position,
      sysRole: user.sysRole,
      systemPermission: toSystemPermission(user.sysRole),
      hrCapabilities: viewer.sysRole === SysRole.system_admin || viewer.id === id ? user.hrCapabilities : [],
      businessIdentities: identities.get(user.id) ?? [],
      status: user.status,
      employmentType: user.employmentType,
      directManagerId: user.directManagerId,
      directManagerName: user.directManager?.name ?? null,
      isAssessorOnly: user.isAssessorOnly,
      canViewAll: user.canViewAll,
      entryDate: firstHireArrivalUnconfirmed(user) ? null : user.entryDate,
      leaveDate: user.leaveDate,
      createdAt: user.createdAt,
      archivedAt: user.archivedAt,
    };
  }

  private directReportWhere(scopeFilter: Prisma.UserWhereInput): Prisma.UserWhereInput {
    return {
      ...currentWorkerWhere,
      accountType: AccountType.employee,
      ...(Object.keys(scopeFilter).length ? { AND: [scopeFilter] } : {}),
    };
  }

  /**
   * GET /users/:id/subordinates — 某人的直接下属列表（主管选人用）。
   * 仅本人 / HR / system_admin / canViewAll 可查，避免泄露组织结构。
   */
  async findSubordinates(managerId: string, viewer: AuthUser): Promise<DirectReportItem[]> {
    if (viewer.isAssessorOnly) throw new ForbiddenException('纯评审账号不能查看员工下属目录');
    const privileged =
      viewer.id === managerId ||
      viewer.sysRole === SysRole.system_admin ||
      hasHrCapability(viewer, 'employee_archive_view') ||
      hasHrCapability(viewer, 'organization_edit') ||
      viewer.canViewAll === true;
    if (!privileged) {
      throw new ForbiddenException({
        code: ERROR_CODE.FORBIDDEN,
        message: '无权限查看该用户的下属',
      });
    }

    const scopeFilter = await this.dataScope.getVisibleEmployeeFilter(viewer);
    const subs = await this.prisma.user.findMany({
      where: {
        ...this.directReportWhere(scopeFilter),
        directManagerId: managerId,
      },
      select: {
        id: true,
        employeeNo: true,
        name: true,
        avatarUrl: true,
        sysRole: true,
        status: true,
        deptId: true,
        dept: { select: { name: true } },
        position: true,
        directManagerId: true,
      },
      orderBy: { name: 'asc' },
    });
    return subs.map((u) => ({
      ...this.toSummary(u),
      avatarUrl: u.avatarUrl,
      deptName: u.dept?.name ?? null,
      position: u.position,
    }));
  }

  /** @deprecated 绩效直属上级变更必须走 HR 审核。 */
  async updateManager(id: string, dto: UpdateManagerDto, operator?: AuthUser): Promise<UserSummary> {
    void id;
    void dto;
    void operator;
    throw new BadRequestException({
      code: ERROR_CODE.PARAM_INVALID,
      message: '请通过员工档案维护绩效直属上级',
    });
  }

  /** PATCH /users/:id/settings — 更新系统权限；关系字段仅为旧客户端拒绝兼容。 */
  async updateSettings(id: string, dto: UpdateUserSettingsDto, operator?: AuthUser): Promise<UserSummary> {
    if (dto.hrCapabilities !== undefined) throw new BadRequestException('请通过模块权限分别保存，不再使用整份权限覆盖');
    if (dto.directManagerId !== undefined || dto.grantManagerRole === true) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '请通过员工档案维护绩效直属上级',
      });
    }
    const targetUser = await this.prisma.user.findUnique({
      where: { id, deletedAt: null },
    });
    if (!targetUser) {
      throw new NotFoundException({
        code: ERROR_CODE.NOT_FOUND,
        message: '用户不存在',
      });
    }

    if (dto.sysRole !== undefined && operator?.sysRole !== SysRole.system_admin) {
      throw new ForbiddenException({
        code: ERROR_CODE.FORBIDDEN,
        message: '仅系统管理员可以设置系统权限',
      });
    }

    if (dto.sysRole !== undefined && dto.sysRole !== SysRole.employee && dto.sysRole !== SysRole.system_admin) {
      throw new BadRequestException({
        code: ERROR_CODE.PARAM_INVALID,
        message: '业务授权请通过模块权限维护，系统身份仅支持标准用户或系统管理员',
      });
    }

    const updateData: Prisma.UserUncheckedUpdateInput = {};
    if (dto.sysRole !== undefined) {
      updateData.sysRole = dto.sysRole;
    }
    if (dto.hrCapabilities !== undefined) {
      if (operator?.sysRole !== SysRole.system_admin) {
        throw new ForbiddenException({ code: ERROR_CODE.FORBIDDEN, message: '仅系统管理员可以设置 HR 能力' });
      }
      updateData.hrCapabilities = dto.hrCapabilities;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (!operator || operator.loginMode !== 'formal') throw new ForbiddenException('测试登录不能修改系统权限');
      await tx.$queryRaw`SELECT id FROM users WHERE id IN (${id}::uuid, ${operator.id}::uuid) ORDER BY id FOR UPDATE`;
      const actor = await tx.user.findUnique({ where: { id: operator.id } });
      const currentTarget = await tx.user.findUnique({ where: { id } });
      if (!actor || actor.sysRole !== SysRole.system_admin || actor.isAssessorOnly || actor.archivedAt || actor.deletedAt
        || !CURRENT_WORKER_STATUSES.includes(actor.status) || actor.authVersion !== operator.authVersion
        || (actor.accountType !== AccountType.service && actor.accountAccessState !== 'enabled')) throw new ForbiddenException('系统管理资格已变更，请重新登录');
      if (!currentTarget || currentTarget.deletedAt) throw new NotFoundException('用户不存在');
      if ((currentTarget.accountType === AccountType.service && dto.sysRole !== undefined && dto.sysRole !== currentTarget.sysRole)
        || (currentTarget.isAssessorOnly && dto.sysRole === SysRole.system_admin)) {
        throw new ForbiddenException('独立应急和纯评审账号不通过员工身份设置调整');
      }
      const assignedUser = await tx.user.update({
        where: { id },
        data: { ...updateData, authVersion: { increment: 1 } },
      });
      if (operator && (dto.sysRole !== undefined || dto.hrCapabilities !== undefined)) {
        await tx.auditLog.create({ data: {
          userId: operator.id,
          action: 'user_permissions_updated',
          entityType: 'user',
          entityId: id,
          oldValue: { sysRole: currentTarget.sysRole, hrCapabilities: currentTarget.hrCapabilities ?? [] },
          newValue: { sysRole: assignedUser.sysRole, hrCapabilities: assignedUser.hrCapabilities ?? [] },
        } });
      }
      return assignedUser;
    });

    return this.toSummary(updated);
  }

  /** PATCH /users/:id/role — 更新系统权限（旧路由兼容）。 */
  async updateRole(id: string, dto: UpdateRoleDto, operator?: AuthUser): Promise<UserSummary> {
    return this.updateSettings(id, { sysRole: dto.sysRole }, operator);
  }

  /** PATCH /users/:id/password — 设置密码 */
  async setPassword(_id: string, _dto: SetPasswordDto, _operator: AuthUser): Promise<{ success: boolean }> {
    throw new BadRequestException('请在账号使用管理中选择“要求本人重新设密”，不再恢复公共默认密码');
  }
  private toSummary(user: {
    id: string;
    employeeNo: string | null;
    name: string;
    sysRole: SysRole;
    status: UserStatus;
    deptId: string | null;
    directManagerId: string | null;
  }): UserSummary {
    return {
      id: user.id,
      employeeNo: user.employeeNo,
      name: user.name,
      sysRole: user.sysRole,
      status: user.status,
      deptId: user.deptId,
      directManagerId: user.directManagerId,
    };
  }
}
