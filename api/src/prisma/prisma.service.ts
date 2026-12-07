import { Inject, Injectable, OnModuleInit, OnModuleDestroy, Optional } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';
import { OperationSourceContextService } from '../common/operation-source/operation-source-context.service';

const writes = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(@Optional() @Inject('PRISMA_OPTIONS') options?: Prisma.PrismaClientOptions) {
    super(options);
    const context = new OperationSourceContextService();
    const transaction = super.$transaction.bind(this);
    const setting = () => Prisma.sql`SELECT set_config('app.operation_source', ${JSON.stringify(context.get())}, true)::text`;

    // Keep lazy PrismaPromises intact in batch transactions; root next() cannot join an interactive transaction.
    this.$transaction = ((input: any, transactionOptions?: any) => {
      const source = setting();
      if (typeof input === 'function') {
        return transaction(async (tx: Prisma.TransactionClient) => {
          await tx.$queryRaw(source);
          return input(tx);
        }, transactionOptions);
      }
      return transaction([this.$queryRaw(source), ...input], transactionOptions).then((results: unknown[]) => results.slice(1));
    }) as typeof this.$transaction;

    this.$use(async (params, next) => {
      if (params.runInTransaction) return next(params);
      const raw = params.action === 'queryRaw' || params.action === 'executeRaw';
      if (!raw && (!params.model || !writes.has(params.action))) return next(params);
      return this.$transaction(async tx => {
        if (raw) {
          const [query, ...values] = params.args;
          const method = params.action === 'queryRaw' ? '$queryRaw' : '$executeRaw';
          // Prisma 5.20 maps raw middleware args to [strings,...values], [Sql], or positional SQL.
          if (typeof query === 'string') return (tx as any)[`${method}Unsafe`](query, ...values);
          return (tx as any)[method](Array.isArray(query) ? Prisma.sql(query, ...values) : query);
        }
        const delegate = params.model![0].toLowerCase() + params.model!.slice(1);
        return (tx as any)[delegate][params.action](params.args);
      });
    });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
