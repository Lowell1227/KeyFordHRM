import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type RecruitmentDemand } from '@prisma/client';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import type { ChangeRecruitmentLifecycleDto, DeleteRecruitmentDemandDto } from './recruitment-lifecycle.dto';
import { RECRUITMENT_TRACKING_STATES, type RecruitmentLifecycleSummary, type RecruitmentLifecycleView, type RecruitmentTrackingState } from './recruitment-lifecycle.types';
import { assertRecruitmentReader, canEditRecruitment, type RecruitmentActor } from './talent-recruitment-policy';
import { lockRecruitmentSources, recruitmentSourceTx } from './recruitment-postings.service';
import { attachRecruitmentDemandSeats } from './recruitment-demand-seats';
import { currentRecruitmentDemandSql, inRecruitmentDemandScope, recruitmentSeatJoin } from './recruitment-progress-sql';
import { RecruitmentDemandsService } from './recruitment-demands.service';

@Injectable()
export class RecruitmentLifecycleService {
  constructor(private readonly prisma: PrismaService, private readonly demands: RecruitmentDemandsService) {}

  private async get(tx: Prisma.TransactionClient, id: string) {
    const row = await tx.recruitmentDemand.findUnique({ where: { id }, include: { mergedSource: { select: { id: true } } } });
    if (!row) throw new NotFoundException('招聘需求不存在');
    return row;
  }

  private async summary(tx: Prisma.TransactionClient, row: RecruitmentDemand, actor: RecruitmentActor): Promise<RecruitmentLifecycleSummary> {
    const current = await this.demands.currentIntent(tx, row.id, actor);
    const [seats] = await attachRecruitmentDemandSeats(tx, [{ id: row.id, approvedHeadcount: row.approvedHeadcount,
      usable: current?.usable ?? false, mergedSourceId: current?.mergedSourceId }]);
    const [pending] = await tx.$queryRaw<Array<{ inProgressCount: bigint }>>(Prisma.sql`
      SELECT COUNT(*)::bigint AS "inProgressCount" FROM talent_applications a ${recruitmentSeatJoin}
      WHERE ${inRecruitmentDemandScope(currentRecruitmentDemandSql, row.id)} AND a.stage <> 'hired'
        AND (a.stage IN ('screening', 'interviewing', 'reserve', 'hiring_review', 'offered', 'accepted', 'onboarding') OR seat.action = 'accept_offer')`);
    return { approvedHeadcount: row.approvedHeadcount, occupiedCount: seats.occupiedCount, acceptedCount: seats.acceptedCount,
      hiredCount: seats.hiredCount, remainingCount: seats.remainingCount, overCount: seats.overCount, inProgressCount: Number(pending.inProgressCount) };
  }

  private async view(tx: Prisma.TransactionClient, row: RecruitmentDemand, actor: RecruitmentActor, summary: RecruitmentLifecycleSummary): Promise<RecruitmentLifecycleView> {
    const editor = canEditRecruitment(actor), canEdit = editor && !row.deletedAt && !row.mergedIntoId;
    const postings = editor ? await tx.recruitmentPosting.findMany({ where: { demandId: row.id },
      select: { id: true, channel: true, name: true, url: true, active: true, ownerId: true }, orderBy: [{ active: 'desc' }, { updatedAt: 'desc' }, { id: 'asc' }] }) : [];
    const events = await tx.recruitmentDemandEvent.findMany({ where: { demandId: row.id, action: 'tracking_change' }, orderBy: { revision: 'asc' } });
    const actorIds = [...new Set([row.trackingChangedById, ...postings.map(p => p.ownerId), ...events.map(e => e.actorId)].filter((id): id is string => !!id))];
    const names = new Map((actorIds.length ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : []).map(person => [person.id, person.name]));
    return { id: row.id, revision: row.revision, trackingState: row.trackingState as RecruitmentTrackingState,
      trackingChangedAt: row.trackingChangedAt?.toISOString() ?? null, trackingChangedByName: row.trackingChangedById ? names.get(row.trackingChangedById) ?? null : null,
      trackingReason: row.trackingReason, canEdit, summary,
      externalPostings: postings.map(({ ownerId, ...posting }) => ({ ...posting, ownerName: names.get(ownerId) ?? null })),
      events: events.map(event => {
        const snapshot = event.snapshot as Record<string, unknown> | null;
        return { id: event.id, action: event.action, revision: event.revision, createdAt: event.createdAt.toISOString(), actorName: names.get(event.actorId) ?? null,
          reason: event.reason, previousTrackingState: typeof snapshot?.previousTrackingState === 'string' ? snapshot.previousTrackingState : null,
          trackingState: typeof snapshot?.trackingState === 'string' ? snapshot.trackingState : null };
      }) };
  }

  async detail(id: string, user: AuthUser): Promise<RecruitmentLifecycleView> {
    return this.prisma.$transaction(async tx => {
      const actor = await assertRecruitmentReader(tx, user);
      const row = await this.get(tx, id);
      return this.view(tx, row, actor, await this.summary(tx, row, actor));
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 10000 });
  }

  async change(id: string, input: ChangeRecruitmentLifecycleDto, user: AuthUser): Promise<RecruitmentLifecycleView> {
    return this.prisma.$transaction(async tx => {
      const actor = await lockRecruitmentSources(tx, user);
      const old = await this.get(tx, id);
      if (old.deletedAt) throw new ConflictException('招聘需求已删除，历史记录不可修改');
      if (old.mergedIntoId) throw new ConflictException('请在归并主单登记招聘进度');
      const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1 || input.expectedRevision > 2147483646 || !RECRUITMENT_TRACKING_STATES.includes(input.trackingState)
        || !reason || reason.length > 2000) throw new BadRequestException('请选择招聘进度并填写变更原因');
      if (old.revision !== input.expectedRevision) throw new ConflictException('招聘需求已更新，请刷新核对后再登记进度，原输入请保留');
      if (old.trackingState === input.trackingState) throw new BadRequestException('招聘进度未变化，无需重复登记');
      const summary = await this.summary(tx, old, actor);
      const row = await tx.recruitmentDemand.update({ where: { id }, data: { trackingState: input.trackingState, trackingChangedAt: new Date(),
        trackingChangedById: actor.id, trackingReason: reason, revision: old.revision + 1 } });
      const snapshot = { previousTrackingState: old.trackingState, trackingState: row.trackingState, ...summary };
      await tx.recruitmentDemandEvent.create({ data: { demandId: id, revision: row.revision, actorId: actor.id, action: 'tracking_change', reason, snapshot } });
      await tx.auditLog.create({ data: { userId: actor.id, action: 'recruitment_tracking_change', entityType: 'recruitment_demand', entityId: id,
        oldValue: { revision: old.revision, trackingState: old.trackingState }, newValue: { revision: row.revision, ...snapshot } } });
      return this.view(tx, row, actor, summary);
    }, recruitmentSourceTx);
  }

  async remove(id: string, input: DeleteRecruitmentDemandDto, user: AuthUser) {
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!reason || reason.length > 1000 || !Number.isSafeInteger(input.expectedRevision)
      || input.expectedRevision < 1 || input.expectedRevision > 2147483646) throw new BadRequestException('请填写删除原因并重新核对招聘需求');
    return this.prisma.$transaction(async tx => {
      const actor = await lockRecruitmentSources(tx, user);
      const old = await this.get(tx, id);
      if (old.deletedAt) return { id, revision: old.revision, deletedAt: old.deletedAt.toISOString(), deletedById: old.deletedById, deletionReason: old.deletionReason };
      if (old.mergedIntoId || old.mergedSource) throw new ConflictException('请先取消需求归并，再删除单条需求');
      if (old.revision !== input.expectedRevision) throw new ConflictException('招聘需求已更新，删除原因已保留，请重新核对后再删除');
      const now = new Date();
      const row = await tx.recruitmentDemand.update({ where: { id }, data: {
        deletedAt: now, deletedById: actor.id, deletionReason: reason, revision: old.revision + 1, updatedAt: now,
      } });
      const snapshot = { deletedAt: now.toISOString(), deletedById: actor.id, deletionReason: reason, sourceState: old.sourceState };
      await tx.recruitmentDemandEvent.create({ data: { demandId: id, revision: row.revision, actorId: actor.id, action: 'logical_delete', reason, snapshot } });
      await tx.auditLog.create({ data: { userId: actor.id, action: 'recruitment_demand_logical_delete', entityType: 'recruitment_demand', entityId: id,
        oldValue: { revision: old.revision }, newValue: { revision: row.revision, ...snapshot } } });
      return { id, revision: row.revision, ...snapshot };
    }, recruitmentSourceTx);
  }
}
