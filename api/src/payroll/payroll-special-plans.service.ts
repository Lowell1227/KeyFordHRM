import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import type { PayrollDomain } from './payroll-contracts';
import { dateText, planDates, PlanDraft, PlanRange, PlanRef, planTarget, PlanWindow,
  readSpecialRoster, specialCoverage, SpecialScope } from './payroll-special-plans';
import { lockPayrollAuthorization, lockPayrollSubject, payrollMonth } from './payroll-transaction';

type Tx = Prisma.TransactionClient;
type Page = PlanRange & { page?: number; pageSize?: number };
type TargetQuery = PlanRange & { scope: SpecialScope; keyword?: string };
type Scope = { subjectId: string; domain: PayrollDomain };

function period(month: string) {
  const { start, end } = payrollMonth(month);
  return { startsOn: { lte: end }, OR: [{ endsOn: null }, { endsOn: { gte: start } }] };
}

@Injectable()
export class PayrollSpecialPlansService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  private async authorized<T>(input: PlanRange, actor: AuthUser, write: boolean, run: (tx: Tx, scope: Scope) => Promise<T>) {
    payrollMonth(input.month);
    const { subjectId } = input;
    const domain = await this.access.assertDomain(this.prisma, this.access.maintenancePurpose());
    if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式账号办理特殊计薪方案');
    await this.access.assert(this.prisma, actor, subjectId, 'payroll_edit');
    return this.prisma.$transaction(async tx => {
      if (write) {
        await lockPayrollSubject(tx, subjectId, domain);
        await lockPayrollAuthorization(tx, subjectId);
      }
      if (await this.access.assertDomain(tx, this.access.maintenancePurpose()) !== domain) {
        throw new ConflictException('薪酬环境已变化，请刷新页面');
      }
      await this.access.assert(tx, actor, subjectId, 'payroll_edit');
      return run(tx, { subjectId, domain });
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 30000 });
  }

  list(input: Page, actor: AuthUser) {
    return this.authorized(input, actor, false, async (tx, scope) => {
      const { page = 1, pageSize = 20 } = input;
      const where = { ...scope, ...period(input.month) };
      const total = await tx.payrollSpecialPlan.count({ where });
      const rows = await tx.payrollSpecialPlan.findMany({ where, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: pageSize, skip: (page - 1) * pageSize });
      const users = rows.length ? await tx.user.findMany({ where: { id: { in: rows.map(row => row.updatedById) } },
        select: { id: true, name: true } }) : [];
      const names = new Map(users.map(row => [row.id, row.name]));
      return { total, items: rows.map(row => ({
        id: row.id, name: row.name, scope: row.scope, targetId: row.targetId, targetLabel: row.targetLabel,
        startsOn: dateText(row.startsOn), endsOn: row.endsOn && dateText(row.endsOn), note: row.note,
        version: row.version, status: row.status, updatedAt: row.updatedAt, operator: names.get(row.updatedById),
      })) };
    });
  }

  targets(input: TargetQuery, actor: AuthUser) {
    return this.authorized(input, actor, false, async (tx, { domain }) => {
      const roster = await readSpecialRoster(tx, input, domain);
      const search = input.keyword?.trim().toLowerCase() ?? '';
      const items = Array.from(roster.targets[input.scope], ([id, label]) => ({ id, label }))
        .filter(row => row.label.toLowerCase().includes(search)).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
      return { items: items.slice(0, 50), total: items.length };
    });
  }

  preview(input: PlanWindow, actor: AuthUser) {
    return this.authorized(input, actor, false, async (tx, scope) => {
      const dates = planDates(input);
      if (input.version) await this.current(tx, scope, input);
      const roster = await readSpecialRoster(tx, input, scope.domain);
      planTarget(roster, input);
      const peers = await tx.payrollSpecialPlan.findMany({ where: { ...scope, ...period(input.month),
        status: 'draft', ...(input.version && { id: { not: input.id } }) },
        select: { scope: true, targetId: true, name: true, startsOn: true, endsOn: true } });
      return specialCoverage(input.month, roster, { ...dates, targetId: input.targetId, scope: input.scope }, peers);
    });
  }

  private async current(tx: Tx, scope: Scope, input: PlanRef) {
    const where = { ...scope, id: input.id, version: input.version, status: 'draft', ...period(input.month) };
    const current = await tx.payrollSpecialPlan.findFirst({ where });
    if (!current) throw new ConflictException('草稿已变更、已作废或不在本月，请关闭后刷新列表');
    return current;
  }

  save(input: PlanDraft, actor: AuthUser) {
    return this.authorized(input, actor, true, async (tx, scope) => {
      const dates = planDates(input), name = input.name.trim();
      if (!name) throw new BadRequestException('请填写方案名称');
      const before = input.version ? await this.current(tx, scope, input) : null;
      const targetLabel = planTarget(await readSpecialRoster(tx, input, scope.domain), input);
      const data = { ...dates, name, scope: input.scope, targetId: input.targetId, targetLabel, note: input.note.trim() };
      const action = before ? 'special_plan_edited' : 'special_plan_created';
      const fields = (Object.keys(data) as Array<keyof typeof data>).filter(key =>
        !before || JSON.stringify(data[key]) !== JSON.stringify(before[key]));
      if (before) {
        if (!fields.length) return { id: input.id, version: input.version };
        await this.revise(tx, scope, input, actor, data);
      } else {
        await tx.payrollSpecialPlan.create({ data: { ...scope, ...data, id: input.id,
          createdById: actor.id, updatedById: actor.id } });
      }
      return this.audit(tx, scope, input, actor, action, fields);
    });
  }

  voidDraft(input: PlanRef, actor: AuthUser) {
    return this.authorized(input, actor, true, async (tx, scope) => {
      await this.current(tx, scope, input);
      await this.revise(tx, scope, input, actor, { status: 'void' });
      return this.audit(tx, scope, input, actor, 'special_plan_voided', ['status']);
    });
  }

  private async revise(tx: Tx, scope: Scope, input: PlanRef, actor: AuthUser, data: Prisma.PayrollSpecialPlanUpdateManyMutationInput) {
    const result = await tx.payrollSpecialPlan.updateMany({
      where: { ...scope, id: input.id, status: 'draft', version: input.version },
      data: { ...data, version: { increment: 1 }, updatedById: actor.id },
    });
    if (result.count !== 1) throw new ConflictException('草稿已更新，请关闭后刷新列表');
  }

  private async audit(tx: Tx, scope: Scope, input: PlanRef, actor: AuthUser, action: string, fields: string[]) {
    const version = input.version + 1;
    await tx.payrollEvent.create({ data: { subjectId: scope.subjectId, action, actorId: actor.id,
      metadata: { domain: scope.domain, month: input.month, planId: input.id, version, fields } } });
    return { id: input.id, version };
  }
}
