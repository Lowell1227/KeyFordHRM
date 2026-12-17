import { assertCurrentModuleSession } from '@/auth/current-module-capability';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { RecruitmentDemandsService } from './recruitment-demands.service';
import type { RecruitmentDemandSubmissionProof } from './recruitment-demands.types';
import { TALENT_SOURCE_CHANNELS } from './talent.constants';
import { readRecruitmentEntryOverdue } from './talent-workbench.service';
import { CreateTalentApplicationDto, ReturnTalentInterviewFeedbackDto, SaveTalentInterviewFeedbackDto, TalentApplicationActionDto, TalentOwnerQueryDto, TalentApplicationQueueQueryDto, UpdateTalentApplicationDto } from './dto/talent-recruitment.dto';
import { allowedApplicationActions, canConfirmTalentHiring, canEditRecruitment, canReadRecruitment, canReadTalentApplication, canWriteRecruitment, hasActiveTalentAcceptance, hasTalentHiringConfirm, isCurrentRecruitmentActor, isFeedbackOpen, talentOwnerWhere, TALENT_RESERVE_REASONS, type RecruitmentActor, type TalentReserveReason } from './talent-recruitment-policy';

const actorSelect = { id: true, name: true, sysRole: true, hrCapabilities: true, status: true, deletedAt: true, archivedAt: true, isAssessorOnly: true } satisfies Prisma.UserSelect;
const applicationInclude = {
  candidate: { select: { name: true } },
  events: { orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }] },
  onboardingRequests: { select: { id: true, onboardingStatus: true, recordStatus: true, cancelledAt: true, archivedAt: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' as const }, { id: 'asc' as const }] },
} satisfies Prisma.TalentApplicationInclude;
type Application = Prisma.TalentApplicationGetPayload<{ include: typeof applicationInclude }>;
type Interview = Prisma.TalentInterviewGetPayload<{ include: { participants: true } }>;
const activeOnboardingStatuses = ['draft', 'submitted', 'pending_entry'] as const;

@Injectable()
export class TalentRecruitmentService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly demands?: RecruitmentDemandsService) {}

  private async actor(tx: Prisma.TransactionClient, user: AuthUser) {
    const actor = await assertCurrentModuleSession(tx, user);
    if (!isCurrentRecruitmentActor(actor)) throw new ForbiddenException('当前账号不具备办理资格');
    return actor;
  }

  private assertRead(actor: RecruitmentActor) {
    if (!canReadRecruitment(actor)) throw new ForbiddenException('无权限查看应聘记录');
  }

  private assertWrite(actor: RecruitmentActor) {
    if (!canEditRecruitment(actor)) throw new ForbiddenException('无权限维护应聘记录');
  }

  async queue(query: TalentApplicationQueueQueryDto, user: AuthUser) {
    if (query.overdueOnly !== undefined && typeof query.overdueOnly !== 'boolean') throw new BadRequestException('逾期筛选参数无效');
    if (query.overdueOnly) return this.prisma.$transaction(async tx => {
      const actor = await this.actor(tx, user); this.assertRead(actor);
      return this.queueRows(tx, query, actor, await readRecruitmentEntryOverdue(tx, actor, new Date()));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 10000 });
    const actor = await this.actor(this.prisma, user);this.assertRead(actor);
    return this.queueRows(this.prisma, query, actor);
  }

  private async queueRows(db: Prisma.TransactionClient, query: TalentApplicationQueueQueryDto, actor: RecruitmentActor,
    overdue?: Awaited<ReturnType<typeof readRecruitmentEntryOverdue>>) {
    const keyword = query.keyword?.trim();
    const where: Prisma.TalentApplicationWhereInput = { candidate: { deletedAt: null },
      ...(overdue ? { id: { in: overdue.map(row => row.id) } } : {}),
      ...((query.scope ?? 'owned') === 'owned' ? { ownerId: actor.id } : {}),
      ...(query.stage ? { stage: query.stage } : {}), ...(query.deptId ? { deptId: query.deptId } : {}),
      ...(keyword ? { OR: [{ candidate: { name: { contains: keyword, mode: 'insensitive' } } },
        { positionName: { contains: keyword, mode: 'insensitive' } }, { recruitmentBatch: { contains: keyword, mode: 'insensitive' } }] } : {}) };
    const [rows, total] = await Promise.all([
      db.talentApplication.findMany({ where, select: { id: true, candidateId: true, candidate: { select: { name: true } },
        positionName: true, recruitmentBatch: true, stage: true, ownerId: true, departmentNameSnapshot: true, expectedEntryDate: true, updatedAt: true,
        revision: true, events: { where: { action: { in: ['accept_offer', 'terminate_offer'] } }, select: { action: true, version: true } },
        interviews: { where: { status: 'scheduled' }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 1,
          select: { id: true, startsAt: true, endsAt: true, status: true } } },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], skip: query.skip, take: query.take }),
      db.talentApplication.count({ where }),
    ]);
    const owners = new Map((await db.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.ownerId))] } }, select: { id: true, name: true } })).map(u => [u.id, u.name]));
    const activity = rows.length ? await db.talentInterview.findMany({ where: { applicationId: { in: rows.map(row => row.id) } },
      orderBy: [{ startsAt: 'desc' }, { id: 'asc' }], select: { id: true, applicationId: true, status: true, startsAt: true, endsAt: true,
        participants: { select: { userId: true } }, feedback: { where: { status: 'submitted' }, select: { userId: true } } } }) : [];
    const dates = new Map(overdue?.map(row => [row.id, new Date(`${row.date}T00:00:00.000Z`)]));
    return { items: rows.map(({ candidate, interviews, events, ...row }) => ({ ...row, expectedEntryDate: dates.get(row.id) ?? row.expectedEntryDate,
      offerTerminated: row.stage === 'withdrawn' && !hasActiveTalentAcceptance(events) && events.some(event => event.action === 'terminate_offer' && event.version === row.revision),
      candidateName: candidate.name, ownerName: owners.get(row.ownerId) ?? null, nextInterview: interviews[0] ?? null,
      ...this.interviewActivity(activity.filter(interview => interview.applicationId === row.id)) })),
      total, page: query.page, pageSize: query.pageSize };
  }

  private interviewActivity(activity: Array<{ id: string; status: string; startsAt: Date; endsAt: Date;
    participants: Array<{ userId: string }>; feedback: Array<{ userId: string }> }>) {
    const latest = activity[0];
    return { latestInterview: latest ? { id: latest.id, status: latest.status, startsAt: latest.startsAt, endsAt: latest.endsAt } : null,
      activitySummary: { scheduledCount: activity.filter(i => i.status === 'scheduled').length,
        completedCount: activity.filter(i => i.status === 'completed').length, cancelledCount: activity.filter(i => i.status === 'cancelled').length,
        unsubmittedFeedbackCount: activity.filter(i => i.status !== 'cancelled').reduce((n, i) => n + i.participants.filter(p => !i.feedback.some(f => f.userId === p.userId)).length, 0) } };
  }

  async owners(query: TalentOwnerQueryDto, user: AuthUser) {
    this.assertRead(await this.actor(this.prisma, user));
    const where = talentOwnerWhere();
    const keyword = query.keyword?.trim();
    if (keyword) where.AND = [{ OR: [
      { name: { contains: keyword, mode: 'insensitive' } },
      { employeeNo: { contains: keyword, mode: 'insensitive' } },
    ] }];
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({ where, select: { id: true, name: true, employeeNo: true, dept: { select: { name: true } } },
        orderBy: [{ name: 'asc' }, { employeeNo: 'asc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      this.prisma.user.count({ where }),
    ]);
    return { items: rows.map(row => ({ id: row.id, name: row.name, employeeNo: row.employeeNo, deptName: row.dept?.name ?? null })),
      total, page: query.page, pageSize: query.pageSize };
  }

  async assertOwner(tx: Prisma.TransactionClient, ownerId: string) {
    const owner = await tx.user.findUnique({ where: { id: ownerId }, select: actorSelect });
    if (!owner || !canEditRecruitment(owner)) throw new BadRequestException('请选择当前在职或试用、具备招聘经办权限的负责人');
    return owner;
  }

  async list(candidateId: string, user: AuthUser) {
    const actor = await this.actor(this.prisma, user);
    this.assertRead(actor);
    const candidate = await this.prisma.talentCandidate.findUnique({ where: { id: candidateId }, select: { id: true } });
    if (!candidate) throw new NotFoundException('候选人不存在');
    const rows = await this.prisma.talentApplication.findMany({ where: { candidateId }, include: applicationInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    const activeOnboarding = await this.hasActiveOnboarding(this.prisma, candidateId);
    return Promise.all(rows.map(row => this.view(this.prisma, row, actor, activeOnboarding)));
  }

  async detail(id: string, user: AuthUser) {
    const actor = await this.actor(this.prisma, user);
    const row = await this.prisma.talentApplication.findUnique({ where: { id }, include: applicationInclude });
    if (!row) throw new NotFoundException('应聘记录不存在');
    if (!canReadTalentApplication(actor, row)) throw new ForbiddenException('无权限查看此应聘记录');
    return this.view(this.prisma, row, actor);
  }

  async hiringReviews(user: AuthUser) {
    const actor = await this.actor(this.prisma, user);
    if (!hasTalentHiringConfirm(actor)) throw new ForbiddenException('无录用确认权限');
    const rows = await this.prisma.talentApplication.findMany({
      where: { stage: 'hiring_review', hiringRequestedById: { not: actor.id } }, include: applicationInclude,
      orderBy: [{ hiringRequestedAt: 'asc' }, { id: 'asc' }],
    });
    return Promise.all(rows.map(row => this.view(this.prisma, row, actor)));
  }

  private async hasActiveOnboarding(tx: Prisma.TransactionClient, candidateId: string) {
    return Boolean(await tx.employeeDataChangeRequest.findFirst({ where: { talentCandidateId: candidateId,
      archivedAt: null, cancelledAt: null, onboardingStatus: { in: [...activeOnboardingStatuses] } }, select: { id: true } }));
  }

  private async view(tx: Prisma.TransactionClient, row: Application, actor: RecruitmentActor, activeOnboarding?: boolean) {
    const ids = [...new Set([row.ownerId, row.createdById, ...row.events.map(event => event.actorId)])];
    const names = new Map((await tx.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map(user => [user.id, user.name]));
    const { events, onboardingRequests, candidate, requestId, creationFingerprint, ...fields } = row;
    const visibleEvents = canReadRecruitment(actor) ? events : events.filter(event => !event.action.endsWith('_feedback'));
    const request = onboardingRequests.find(request => !request.cancelledAt && !request.archivedAt
      && activeOnboardingStatuses.includes(request.onboardingStatus as typeof activeOnboardingStatuses[number])) ?? onboardingRequests[0];
    const activity = canReadRecruitment(actor) ? await tx.talentInterview.findMany({ where: { applicationId: row.id },
      orderBy: [{ startsAt: 'desc' }, { id: 'asc' }], select: { id: true, status: true, startsAt: true, endsAt: true,
        participants: { select: { userId: true } }, feedback: { where: { status: 'submitted' }, select: { userId: true } } } }) : [];
    const recruitmentDemandCurrent = this.demands && canReadTalentApplication(actor, row) ? await this.demands.currentForApplication(tx, row, actor) : null;
    const intentDemandCurrent = this.demands && canReadRecruitment(actor) ? await this.demands.currentIntent(tx, row.intentDemandId ?? null, actor) : null;
    return { ...fields, intentDemandId: row.intentDemandId ?? null, sourceChannel: row.sourceChannel ?? null, intentDemandCurrent,
      recruitmentDemandId: row.recruitmentDemandId ?? null, recruitmentDemandRevision: row.recruitmentDemandRevision ?? null,
      recruitmentDemandSnapshot: row.recruitmentDemandSnapshot ?? null, recruitmentDemandCurrent,
      offerTerminated: row.stage === 'withdrawn' && !hasActiveTalentAcceptance(events) && events.some(event => event.action === 'terminate_offer' && event.version === row.revision),
      ...(canReadRecruitment(actor) ? this.interviewActivity(activity) : {}), candidateName: candidate.name, ownerName: names.get(row.ownerId) ?? null, creatorName: names.get(row.createdById) ?? null,
      allowedActions: allowedApplicationActions(actor, row, activeOnboarding ?? await this.hasActiveOnboarding(tx, row.candidateId)),
      events: visibleEvents.map(event => ({ ...event, actorName: names.get(event.actorId) ?? null })),
      onboardingRequest: request ? { id: request.id, onboardingStatus: request.onboardingStatus, recordStatus: request.recordStatus, cancelledAt: request.cancelledAt } : null };
  }

  private async lockCandidate(tx: Prisma.TransactionClient, candidateId: string) {
    await tx.$queryRaw`SELECT id FROM talent_candidates WHERE id = ${candidateId}::uuid FOR UPDATE`;
  }

  private async lockLedger(tx: Prisma.TransactionClient) {
    // Intake confirmation already takes this lock before candidate/application locks.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('recruitment-demand-ledger', 0))`;
  }

  private async lockApplication(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM talent_applications WHERE id = ${id}::uuid FOR UPDATE`;
  }

  private async applicationForUpdate(tx: Prisma.TransactionClient, id: string) {
    const reference = await tx.talentApplication.findUnique({ where: { id }, select: { candidateId: true } });
    if (!reference) throw new NotFoundException('应聘记录不存在');
    await this.lockCandidate(tx, reference.candidateId);
    await this.lockApplication(tx, id);
    const row = await tx.talentApplication.findUnique({ where: { id }, include: applicationInclude });
    if (!row) throw new NotFoundException('应聘记录不存在');
    if (row.candidateId !== reference.candidateId) throw new ConflictException('应聘来源已变化，请刷新后重试');
    return row;
  }

  private revision(actual: number, expected: number) {
    if (!Number.isInteger(expected) || expected < 0 || actual !== expected) throw new ConflictException('记录已更新，请刷新后重试');
  }

  private text(value: unknown, label: string, max: number, required = false): string | null {
    if (value !== null && value !== undefined && typeof value !== 'string') throw new BadRequestException(`${label}格式不正确`);
    const result = (value as string | null | undefined)?.trim() || null;
    if ((required && !result) || (result && result.length > max)) throw new BadRequestException(`${label}${required ? '不能为空，且' : ''}最多${max}字`);
    return result;
  }

  private date(value: string | null | undefined) {
    if (value == null) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
      throw new BadRequestException('预计入职日期格式不正确');
    }
    return date;
  }

  private async editableFields(tx: Prisma.TransactionClient, input: Partial<CreateTalentApplicationDto>) {
    const data: Prisma.TalentApplicationUncheckedUpdateManyInput = {};
    if (input.positionName !== undefined) data.positionName = this.text(input.positionName, '应聘岗位', 100, true)!;
    if (input.recruitmentBatch !== undefined) data.recruitmentBatch = this.text(input.recruitmentBatch, '招聘批次', 100);
    if (input.expectedEntryDate !== undefined) data.expectedEntryDate = this.date(input.expectedEntryDate);
    if (input.intentDemandId !== undefined) data.intentDemandId = input.intentDemandId;
    if (input.sourceChannel !== undefined) data.sourceChannel = this.sourceChannel(input.sourceChannel);
    if (input.ownerId !== undefined) {
      if (!input.ownerId) throw new BadRequestException('请选择负责人');
      await this.assertOwner(tx, input.ownerId);
      data.ownerId = input.ownerId;
    }
    if (input.deptId !== undefined) {
      const dept = input.deptId ? await tx.department.findUnique({ where: { id: input.deptId }, select: { id: true, name: true, isActive: true } }) : null;
      if (input.deptId && !dept?.isActive) throw new BadRequestException('请选择有效的应聘部门');
      data.deptId = dept?.id ?? null;
      data.departmentNameSnapshot = dept?.name ?? null;
    }
    return data;
  }

  private sourceChannel(value: string | null | undefined) {
    if (value == null) return null;
    if (!(TALENT_SOURCE_CHANNELS as readonly string[]).includes(value)) throw new BadRequestException('请选择本次应聘的实际来源渠道');
    return value;
  }

  private async intent(tx: Prisma.TransactionClient, id: string | null | undefined, application: { deptId: string | null; positionName: string },
    user: AuthUser, intakeDemandId?: string | null) {
    if (!id) return;
    if (!this.demands) throw new ServiceUnavailableException('招聘需求关联尚未就绪，请稍后重试');
    if (intakeDemandId) await this.demands.assertIntent(tx, id, application, user, intakeDemandId);
    else await this.demands.assertIntent(tx, id, application, user);
  }

  async create(candidateId: string, input: CreateTalentApplicationDto, user: AuthUser) {
    return this.prisma.$transaction(tx => this.createInTransaction(tx, candidateId, input, user));
  }

  /** Source confirmation shares this transaction and the original creation/event rules. */
  async createInTransaction(tx: Prisma.TransactionClient, candidateId: string, input: CreateTalentApplicationDto, user: AuthUser, intakeDemandId?: string | null) {
      await this.lockLedger(tx);
      await this.lockCandidate(tx, candidateId);
      if (input.requestId) {
        // Different candidate locks cannot serialize a reused global request UUID.
        await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.requestId.toLowerCase()}, 0))`;
      }
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR SHARE`;
      const actor = await this.actor(tx, user);
      this.assertWrite(actor);
      const candidate = await tx.talentCandidate.findUnique({ where: { id: candidateId }, select: { id: true, deletedAt: true } });
      if (!candidate || candidate.deletedAt) throw new NotFoundException('候选人不存在或已删除');
      const ownerId = input.ownerId ?? actor.id;
      const positionName = this.text(input.positionName, '应聘岗位', 100, true)!;
      const recruitmentBatch = this.text(input.recruitmentBatch, '招聘批次', 100);
      const expectedEntryDate = this.date(input.expectedEntryDate);
      const intentDemandId = input.intentDemandId ?? null, sourceChannel = this.sourceChannel(input.sourceChannel);
      const creationFields: unknown[] = [positionName, recruitmentBatch, input.deptId?.toLowerCase() ?? null, ownerId.toLowerCase(), expectedEntryDate];
      if (intentDemandId || sourceChannel) creationFields.push(intentDemandId, sourceChannel);
      const creationFingerprint = input.requestId ? createHash('sha256').update(JSON.stringify(creationFields)).digest('hex') : null;
      if (input.requestId) {
        const existing = await tx.talentApplication.findUnique({ where: { requestId: input.requestId }, include: applicationInclude });
        if (existing) {
          if (existing.candidateId !== candidate.id || existing.createdById !== actor.id || existing.creationFingerprint !== creationFingerprint) {
            throw new ConflictException('本次新建请求已用于其他应聘内容，请重新发起');
          }
          return this.view(tx, existing, actor);
        }
      }
      const fields = await this.editableFields(tx, { ownerId, deptId: input.deptId });
      await this.intent(tx, intentDemandId, { deptId: (fields.deptId as string | null) ?? null, positionName }, user, intakeDemandId);
      const row = await tx.talentApplication.create({ data: {
        candidateId, createdById: actor.id, ownerId, stage: 'screening', revision: 0,
        requestId: input.requestId ?? null, creationFingerprint, positionName, recruitmentBatch, expectedEntryDate, intentDemandId, sourceChannel,
        deptId: fields.deptId as string | null | undefined, departmentNameSnapshot: fields.departmentNameSnapshot as string | null | undefined,
      }, include: applicationInclude });
      await this.event(tx, row, actor.id, 'create', null, null);
      await this.audit(tx, actor.id, 'create_application', 'talent_application', row.id, null, { candidateId, stage: row.stage, revision: row.revision, intentDemandId, sourceChannel });
      return this.reloadView(tx, row.id, actor);
  }

  async update(id: string, input: UpdateTalentApplicationDto, user: AuthUser) {
    return this.prisma.$transaction(async tx => {
      await this.lockLedger(tx);
      const row = await this.applicationForUpdate(tx, id);
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR SHARE`;
      const actor = await this.actor(tx, user);
      this.assertWrite(actor);
      this.revision(row.revision, input.expectedRevision);
      if (!['screening', 'interviewing', 'reserve'].includes(row.stage)) throw new BadRequestException('当前应聘阶段不能编辑');
      const candidate = await tx.talentCandidate.findUnique({ where: { id: row.candidateId }, select: { deletedAt: true } });
      if (!candidate || candidate.deletedAt) throw new NotFoundException('候选人已失效，不能修改应聘');
      const changedIntent = input.intentDemandId !== undefined && input.intentDemandId !== (row.intentDemandId ?? null);
      if (changedIntent && hasActiveTalentAcceptance(row.events)) throw new BadRequestException('本次录用仍有效，不能更换意向需求，请先核对录用办理状态');
      const reason = this.text(input.intentChangeReason, '改归属原因', 2000, changedIntent);
      const fields = await this.editableFields(tx, input);
      const intentDemandId = input.intentDemandId === undefined ? row.intentDemandId : input.intentDemandId;
      if (intentDemandId && (changedIntent || input.positionName !== undefined && input.positionName.trim() !== row.positionName
        || input.deptId !== undefined && input.deptId !== row.deptId)) {
        await this.intent(tx, intentDemandId, { deptId: input.deptId === undefined ? row.deptId : input.deptId,
          positionName: input.positionName ?? row.positionName }, user);
      }
      await this.changeApplication(tx, row, fields);
      const updated = { ...row, revision: row.revision + 1 };
      await this.event(tx, updated, actor.id, changedIntent ? 'change_intent' : 'update', row.stage, reason);
      await this.audit(tx, actor.id, 'update_application', 'talent_application', id,
        { stage: row.stage, revision: row.revision, intentDemandId: row.intentDemandId ?? null, sourceChannel: row.sourceChannel ?? null },
        { stage: row.stage, revision: updated.revision, intentDemandId: intentDemandId ?? null,
          sourceChannel: input.sourceChannel === undefined ? row.sourceChannel ?? null : input.sourceChannel, reason });
      return this.reloadView(tx, id, actor);
    });
  }

  async reuseForIntake(tx: Prisma.TransactionClient, id: string, candidateId: string,
    input: CreateTalentApplicationDto, expectedRevision: number | undefined, user: AuthUser, intakeDemandId?: string | null) {
    await this.lockLedger(tx);
    const row = await this.applicationForUpdate(tx, id);
    const actor = await this.actor(tx, user); this.assertWrite(actor);
    if (row.candidateId !== candidateId || row.deptId !== (input.deptId ?? null) || row.positionName !== input.positionName.trim()) {
      throw new ConflictException('选择复用的应聘与本人才、部门或岗位不一致，请重新核对');
    }
    if (expectedRevision !== undefined) this.revision(row.revision, expectedRevision);
    if (!input.intentDemandId || input.intentDemandId === row.intentDemandId) return;
    if (row.intentDemandId || !['screening', 'interviewing', 'reserve'].includes(row.stage) || hasActiveTalentAcceptance(row.events)) {
      throw new ConflictException('原应聘已有不同意向或已进入录用，请打开原应聘核对，不会自动更换招聘需求');
    }
    if (expectedRevision === undefined) throw new ConflictException('请重新选择并核对原应聘的当前版本，再关联本次意向需求');
    await this.intent(tx, input.intentDemandId, row, user, intakeDemandId);
    await this.changeApplication(tx, row, { intentDemandId: input.intentDemandId });
    await this.event(tx, { ...row, revision: row.revision + 1 }, actor.id, 'change_intent', row.stage, '收件核对后关联意向需求');
    await this.audit(tx, actor.id, 'update_application', 'talent_application', row.id,
      { revision: row.revision, intentDemandId: null, sourceChannel: row.sourceChannel },
      { revision: row.revision + 1, intentDemandId: input.intentDemandId, sourceChannel: row.sourceChannel, source: 'intake_confirmation' });
  }

  async act(id: string, input: TalentApplicationActionDto, user: AuthUser) {
    let demandProof: RecruitmentDemandSubmissionProof | undefined;
    if (input.action === 'submit_hiring') {
      const actor = await this.actor(this.prisma, user); this.assertWrite(actor);
      const row = await this.prisma.talentApplication.findUnique({ where: { id }, include: applicationInclude });
      if (!row) throw new NotFoundException('应聘记录不存在');
      const candidate = await this.prisma.talentCandidate.findUnique({ where: { id: row.candidateId }, select: { deletedAt: true } });
      if (!candidate || candidate.deletedAt) throw new NotFoundException('候选人已失效，不能提交录用');
      this.revision(row.revision, input.expectedRevision);
      if (!allowedApplicationActions(actor, row, await this.hasActiveOnboarding(this.prisma, row.candidateId)).includes('submit_hiring')) throw new BadRequestException('当前阶段不支持提交录用');
      this.text(input.note, '操作说明', 4000, true);
      const seatEvent = row.events.filter(event => ['accept_offer', 'terminate_offer'].includes(event.action)).sort((a, b) => b.version - a.version)[0];
      if (row.recruitmentDemandId !== input.recruitmentDemandId && seatEvent?.action === 'accept_offer') throw new BadRequestException('本次录用已接受且尚未明确终止，不能更换招聘需求');
      if (!this.demands) throw new ServiceUnavailableException('招聘需求校验尚未就绪，不能提交录用');
      demandProof = await this.demands.prepareSubmission(input.recruitmentDemandId, input.expectedDemandRevision, user);
    }
    return this.prisma.$transaction(async tx => {
      await this.lockLedger(tx);
      const row = await this.applicationForUpdate(tx, id);
      if (input.action === 'terminate_offer') await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR SHARE`;
      const actor = await this.actor(tx, user);
      if (!canReadTalentApplication(actor, row)) throw new ForbiddenException('无权限查看此应聘记录');
      this.revision(row.revision, input.expectedRevision);
      const confirmation = input.action === 'approve_hiring' || input.action === 'return_hiring';
      if (confirmation) {
        if (!canConfirmTalentHiring(actor, row.hiringRequestedById)) throw new ForbiddenException('需由独立的录用确认人办理，不能确认本人提交的申请');
      } else this.assertWrite(actor);
      const activeOnboarding = await this.hasActiveOnboarding(tx, row.candidateId);
      if (input.action === 'submit_hiring' || input.action === 'terminate_offer') {
        const candidate = await tx.talentCandidate.findUnique({ where: { id: row.candidateId }, select: { deletedAt: true } });
        if (!candidate || candidate.deletedAt) throw new NotFoundException('候选人已失效，不能办理本次操作');
      }
      if (input.action === 'terminate_offer') {
        if (activeOnboarding) throw new BadRequestException('仍有在办入职，请先由有入职权限的人员撤回该次入职；撤回入职不会释放录用名额。');
        if (row.stage === 'hired' || row.onboardingRequests.some(request => request.onboardingStatus === 'effective' && !request.cancelledAt)
          || !hasActiveTalentAcceptance(row.events)) throw new BadRequestException('本次录用没有可释放的有效占用，或已经到岗，不能终止释放。');
      }
      if (!allowedApplicationActions(actor, row, activeOnboarding).includes(input.action)) throw new BadRequestException('当前阶段不支持此操作，或候选人仍有进行中的入职申请');
      if (input.action === 'accept_offer' && row.recruitmentDemandId && this.demands) {
        await this.demands.assertMergedSeatAvailable(tx, row.recruitmentDemandId, row.id, row.candidateId);
      }
      const note = this.text(input.note, '操作说明', 4000, ['submit_hiring', 'return_hiring', 'reject', 'terminate_offer'].includes(input.action));
      const reserveReasons = input.reserveReasons ?? [];
      if (!Array.isArray(reserveReasons) || reserveReasons.length > 4 || new Set(reserveReasons).size !== reserveReasons.length
        || reserveReasons.some(reason => !TALENT_RESERVE_REASONS.includes(reason)) || (input.action !== 'reserve' && reserveReasons.length > 0)) {
        throw new BadRequestException('储备原因无效，请选择有效选项且不要重复；仅转储备时可填写原因');
      }
      const destinations = {
        start_interview: 'interviewing', submit_hiring: 'hiring_review', approve_hiring: 'offered', return_hiring: row.reviewReturnStage,
        accept_offer: 'accepted', decline_offer: 'declined', reject: 'rejected', reserve: 'reserve', withdraw: 'withdrawn', terminate_offer: 'withdrawn', reopen: 'screening',
      };
      const stage = destinations[input.action];
      if (!stage || (input.action === 'return_hiring' && !['screening', 'interviewing'].includes(stage))) throw new BadRequestException('录用申请的退回阶段无效');
      const fields: Prisma.TalentApplicationUncheckedUpdateManyInput = { stage };
      if (input.expectedEntryDate !== undefined) fields.expectedEntryDate = this.date(input.expectedEntryDate);
      if (input.action === 'submit_hiring') {
        if (!input.recruitmentDemandId || input.expectedDemandRevision === undefined) throw new BadRequestException('提交录用前请选择已批准并核对的招聘需求');
        const seatEvent = row.events.filter(event => ['accept_offer', 'terminate_offer'].includes(event.action))
          .sort((a, b) => b.version - a.version)[0];
        if (row.recruitmentDemandId !== input.recruitmentDemandId && seatEvent?.action === 'accept_offer') {
          throw new BadRequestException('本次录用已接受且尚未明确终止，不能更换招聘需求');
        }
        if (!this.demands) throw new ServiceUnavailableException('招聘需求校验尚未就绪，不能提交录用');
        const selected = await this.demands.assertSubmission(tx, row, input.recruitmentDemandId, input.expectedDemandRevision, user, demandProof);
        Object.assign(fields, { intentDemandId: selected.id, recruitmentDemandId: selected.id, recruitmentDemandRevision: selected.revision, recruitmentDemandSnapshot: { ...selected.snapshot } });
      }
      if (input.action === 'submit_hiring') Object.assign(fields, { hiringReason: note, hiringRequestedById: actor.id,
        hiringRequestedAt: new Date(), reviewReturnStage: row.stage, hiringReviewedById: null, hiringReviewedAt: null });
      if (confirmation) Object.assign(fields, { hiringReviewedById: actor.id, hiringReviewedAt: new Date() });
      await this.changeApplication(tx, row, fields);
      const updated = { ...row, stage, revision: row.revision + 1 };
      await this.event(tx, updated, actor.id, input.action, row.stage, note, reserveReasons);
      await this.audit(tx, actor.id, input.action, 'talent_application', id,
        { stage: row.stage, revision: row.revision, ...(input.action === 'submit_hiring' ? { intentDemandId: row.intentDemandId ?? null, recruitmentDemandSnapshot: row.recruitmentDemandSnapshot ?? null } : {}),
          ...(input.action === 'terminate_offer' ? { recruitmentDemandId: row.recruitmentDemandId ?? null, seatOccupied: true } : {}) },
        { stage, revision: updated.revision, ...(input.action === 'submit_hiring' ? { intentDemandId: input.recruitmentDemandId!, recruitmentDemandSnapshot: fields.recruitmentDemandSnapshot as Prisma.InputJsonValue } : {}),
          ...(input.action === 'terminate_offer' ? { recruitmentDemandId: row.recruitmentDemandId ?? null, seatReleased: Boolean(row.recruitmentDemandId), offerTerminated: true } : {}) });
      return this.reloadView(tx, id, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 30000, maxWait: 10000 });
  }

  private async changeApplication(tx: Prisma.TransactionClient, row: Application, fields: Prisma.TalentApplicationUncheckedUpdateManyInput) {
    const result = await tx.talentApplication.updateMany({ where: { id: row.id, candidateId: row.candidateId, revision: row.revision, stage: row.stage }, data: { ...fields, revision: row.revision + 1 } });
    if (result.count !== 1) throw new ConflictException('应聘记录已更新，请刷新后重试');
  }

  private async reloadView(tx: Prisma.TransactionClient, id: string, actor: RecruitmentActor) {
    const row = await tx.talentApplication.findUnique({ where: { id }, include: applicationInclude });
    if (!row) throw new NotFoundException('应聘记录不存在');
    return this.view(tx, row, actor);
  }

  private async event(tx: Prisma.TransactionClient, row: Application, actorId: string, action: string, fromStage: string | null, note: string | null, reserveReasons: TalentReserveReason[] = []) {
    await tx.talentApplicationEvent.create({ data: { applicationId: row.id, actorId, action, fromStage, toStage: row.stage, version: row.revision, note, reserveReasons } });
  }

  private async audit(tx: Prisma.TransactionClient, userId: string, action: string, entityType: string, entityId: string,
    oldValue: Prisma.InputJsonObject | null, newValue: Prisma.InputJsonObject) {
    await tx.auditLog.create({ data: { userId, action, entityType, entityId, oldValue: oldValue ?? undefined, newValue } });
  }

  private async feedbackContext(tx: Prisma.TransactionClient, id: string, user: AuthUser, lock = false, feedbackUserId = user.id) {
    const reference = await tx.talentInterview.findUnique({ where: { id }, select: { candidateId: true, applicationId: true } });
    if (!reference) throw new NotFoundException('面试邀约不存在或无权查看');
    if (lock) {
      await this.lockCandidate(tx, reference.candidateId);
      if (reference.applicationId) await this.lockApplication(tx, reference.applicationId);
      await tx.$queryRaw`SELECT id FROM talent_interviews WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.$queryRaw`SELECT interview_id FROM talent_interview_feedback WHERE interview_id = ${id}::uuid AND user_id = ${feedbackUserId}::uuid FOR UPDATE`;
    }
    const actor = await this.actor(tx, user);
    const interview = await tx.talentInterview.findUnique({ where: { id }, include: { participants: true } });
    if (!interview) throw new NotFoundException('面试邀约不存在或无权查看');
    if (interview.candidateId !== reference.candidateId || interview.applicationId !== reference.applicationId) throw new ConflictException('面试来源已变化，请刷新后重试');
    const participant = interview.participants.some(participant => participant.userId === actor.id);
    if (!canReadRecruitment(actor) && !participant) throw new NotFoundException('面试邀约不存在或无权查看');
    const application = interview.applicationId ? await tx.talentApplication.findUnique({ where: { id: interview.applicationId }, include: applicationInclude }) : null;
    if (interview.applicationId && (!application || application.candidateId !== interview.candidateId)) throw new ConflictException('面试关联的应聘来源不一致');
    return { actor, interview, participant, application };
  }

  async feedback(id: string, user: AuthUser) {
    return this.prisma.$transaction(async tx => {
      const context = await this.feedbackContext(tx, id, user);
      return this.feedbackView(tx, context);
    });
  }

  private async feedbackView(tx: Prisma.TransactionClient, context: { actor: RecruitmentActor; interview: Interview; participant: boolean; application: Application | null }) {
    const { actor, interview, participant, application } = context;
    const isHr = canReadRecruitment(actor);
    const where = { interviewId: interview.id, ...(!isHr ? { userId: actor.id } : {}) };
    const rows = await tx.talentInterviewFeedback.findMany({ where,
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }] });
    const history = rows.length ? await tx.talentInterviewFeedbackEvent.findMany({ where,
      orderBy: [{ createdAt: 'asc' }, { revision: 'asc' }, { id: 'asc' }] }) : [];
    const names = new Map(interview.participants.map(participant => [participant.userId, participant.userNameSnapshot]));
    const missingIds = rows.filter(row => !names.has(row.userId)).map(row => row.userId);
    if (missingIds.length) {
      for (const user of await tx.user.findMany({ where: { id: { in: missingIds } }, select: { id: true, name: true } })) names.set(user.id, user.name);
    }
    const items = rows.map(row => ({ ...row, userName: names.get(row.userId) ?? null, history: history.filter(event => event.userId === row.userId) }));
    const own = items.find(row => row.userId === actor.id) ?? null;
    const open = isFeedbackOpen(application?.stage ?? null, interview.status);
    return { interviewVersion: interview.version, own, items, canEdit: participant && isCurrentRecruitmentActor(actor) && open && own?.status !== 'submitted',
      canReturn: canWriteRecruitment(actor) && open && items.some(row => row.status === 'submitted') };
  }

  async saveFeedback(id: string, input: SaveTalentInterviewFeedbackDto, user: AuthUser) {
    return this.prisma.$transaction(async tx => {
      const context = await this.feedbackContext(tx, id, user, true);
      const { actor, interview, application } = context;
      if (!context.participant) throw new ForbiddenException('只有实际参与人可以填写本人反馈');
      this.revision(interview.version, input.interviewVersion);
      if (!isFeedbackOpen(application?.stage ?? null, interview.status)) throw new BadRequestException('面试已取消或应聘已进入录用及后续阶段，不能修改反馈');
      const before = await tx.talentInterviewFeedback.findUnique({ where: { interviewId_userId: { interviewId: id, userId: actor.id } } });
      this.revision(before?.revision ?? 0, input.expectedRevision);
      if (before?.status === 'submitted') throw new BadRequestException('反馈已提交，请由HR退回后再修改');
      if (typeof input.submit !== 'boolean') throw new BadRequestException('请选择保存草稿或提交反馈');
      const outcome = input.outcome === undefined ? before?.outcome ?? null : input.outcome;
      const summary = input.summary === undefined ? before?.summary ?? null : this.text(input.summary, '反馈说明', 4000);
      if (outcome !== null && !['pass', 'reject', 'pending'].includes(outcome)) throw new BadRequestException('反馈结论不正确');
      if (input.submit && (!outcome || !summary?.trim())) throw new BadRequestException('提交反馈必须填写结论和说明');
      const data = { status: input.submit ? 'submitted' : 'draft', outcome, summary, revision: (before?.revision ?? 0) + 1, submittedAt: input.submit ? new Date() : null };
      if (!before) await tx.talentInterviewFeedback.create({ data: { interviewId: id, userId: actor.id, ...data } });
      else {
        const changed = await tx.talentInterviewFeedback.updateMany({ where: { interviewId: id, userId: actor.id, revision: before.revision, status: 'draft' }, data });
        if (changed.count !== 1) throw new ConflictException('反馈已更新，请刷新后重试');
      }
      const action = input.submit ? 'submit_feedback' : 'save_feedback';
      if (input.submit) await tx.talentInterviewFeedbackEvent.create({ data: { interviewId: id, userId: actor.id, actorId: actor.id,
        action, revision: data.revision, status: data.status, outcome, summary, note: null } });
      if (application && input.submit) await this.event(tx, application, actor.id, action, application.stage, `${outcome}\n${summary}`);
      await this.audit(tx, actor.id, action, 'talent_interview_feedback', id,
        before ? { userId: actor.id, status: before.status, revision: before.revision } : null,
        { interviewId: id, userId: actor.id, status: data.status, revision: data.revision });
      return this.feedbackView(tx, context);
    });
  }

  async returnFeedback(id: string, userId: string, input: ReturnTalentInterviewFeedbackDto, user: AuthUser) {
    return this.prisma.$transaction(async tx => {
      const context = await this.feedbackContext(tx, id, user, true, userId);
      const { actor, interview, application } = context;
      if (!canWriteRecruitment(actor)) throw new ForbiddenException('无权限退回面试反馈');
      this.revision(interview.version, input.interviewVersion);
      if (!isFeedbackOpen(application?.stage ?? null, interview.status)) throw new BadRequestException('录用送审或面试取消后不能退回反馈');
      const note = this.text(input.note, '退回说明', 4000, true);
      const before = await tx.talentInterviewFeedback.findUnique({ where: { interviewId_userId: { interviewId: id, userId } } });
      if (!before) throw new NotFoundException('反馈不存在');
      this.revision(before.revision, input.expectedRevision);
      if (before.status !== 'submitted') throw new BadRequestException('只能退回已提交的反馈');
      const changed = await tx.talentInterviewFeedback.updateMany({ where: { interviewId: id, userId, revision: before.revision, status: 'submitted' },
        data: { status: 'draft', revision: before.revision + 1, submittedAt: null } });
      if (changed.count !== 1) throw new ConflictException('反馈已更新，请刷新后重试');
      await tx.talentInterviewFeedbackEvent.create({ data: { interviewId: id, userId, actorId: actor.id, action: 'return_feedback',
        revision: before.revision + 1, status: 'draft', outcome: before.outcome, summary: before.summary, note } });
      if (application) await this.event(tx, application, actor.id, 'return_feedback', application.stage, note);
      await this.audit(tx, actor.id, 'return_feedback', 'talent_interview_feedback', id,
        { userId, status: before.status, revision: before.revision }, { interviewId: id, userId, status: 'draft', revision: before.revision + 1 });
      return this.feedbackView(tx, context);
    });
  }
}
