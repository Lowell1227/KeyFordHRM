import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '@/common/types/auth.types';
import { PrismaService } from '@/prisma/prisma.service';
import { PayrollAccessService } from './payroll-access.service';
import { lockPayrollAuthorization, lockPayrollSubject, payrollMonth } from './payroll-transaction';

type Range = { subjectId: string; month: string };
type Search = Range & {
  keyword?: string; status?: 'pending' | 'done' | 'all'; includePrevious?: boolean; page?: number; pageSize?: number;
};
type Change = Range & { id: string; title: string; note: string; done: boolean; version: number };
const fields = { id: true, month: true, title: true, note: true, done: true, version: true, updatedAt: true };
const conflict = () => new ConflictException('备忘已变化，请刷新列表后再修改');

@Injectable()
export class PayrollMemosService {
  constructor(private readonly prisma: PrismaService, private readonly access: PayrollAccessService) {}

  private async scope(tx: Prisma.TransactionClient, actor: AuthUser, subjectId: string) {
    const domain = await this.access.assertDomain(tx, this.access.maintenancePurpose());
    if (domain === 'formal' && actor.loginMode !== 'formal') throw new ForbiddenException('请使用正式账号查看薪资备忘录');
    await this.access.assert(tx, actor, subjectId, 'payroll_edit');
    return { actorId: actor.id, domain, subjectId };
  }

  search(input: Search, actor: AuthUser) {
    const { month, subjectId, status = 'pending' } = input;
    payrollMonth(month);
    const page = input.page ?? 1, take = input.pageSize ?? 20;
    const keyword = input.keyword?.trim().replace(/[\\%_]/g, '\\$&');
    return this.prisma.$transaction(async tx => {
      const scope = await this.scope(tx, actor, subjectId);
      const where: Prisma.PayrollMemoWhereInput = {
        ...scope,
        ...(status === 'all' ? {} : { done: status === 'done' }),
        OR: [{ month }, ...(input.includePrevious ? [{ month: { lt: month }, done: false }] : [])],
        ...(keyword ? { AND: { OR: [
          { title: { contains: keyword, mode: 'insensitive' } },
          { note: { contains: keyword, mode: 'insensitive' } },
        ] } } : {}),
      };
      const total = await tx.payrollMemo.count({ where });
      const items = await tx.payrollMemo.findMany({
        where, select: fields, orderBy: [{ done: 'asc' }, { updatedAt: 'desc' }, { id: 'asc' }],
        skip: (page - 1) * take, take,
      });
      return { total, items };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  save(input: Change, actor: AuthUser) {
    const { subjectId, month, id, version, done } = input;
    payrollMonth(month);
    const values = { title: input.title.trim(), note: input.note.trim(), done };
    return this.prisma.$transaction(async tx => {
      const scope = await this.scope(tx, actor, subjectId);
      await lockPayrollSubject(tx, subjectId, scope.domain);
      await lockPayrollAuthorization(tx, subjectId);
      if ((await this.scope(tx, actor, subjectId)).domain !== scope.domain) throw conflict();

      const where = { ...scope, month, id };
      const previous = await tx.payrollMemo.findFirst({ where, select: fields });
      // A retry after a lost response must not create a second record or audit event.
      if (previous?.version === version + 1 && previous.title === values.title &&
          previous.note === values.note && previous.done === done) return previous;
      if (previous ? previous.version !== version : version !== 0) throw conflict();
      if (!previous) {
        const result = await tx.payrollMemo.createMany({ data: [{ ...where, ...values }], skipDuplicates: true });
        if (result.count !== 1) throw conflict();
      } else {
        const result = await tx.payrollMemo.updateMany({ where: { ...where, version }, data: { ...values, version: { increment: 1 } } });
        if (result.count !== 1) throw conflict();
      }
      await tx.payrollEvent.create({ data: {
        actorId: actor.id, action: 'payroll_memo_saved', subjectId, version: version + 1,
        metadata: { month, domain: scope.domain, memoId: id, done },
      } });
      return tx.payrollMemo.findFirstOrThrow({ where, select: fields });
    });
  }
}
