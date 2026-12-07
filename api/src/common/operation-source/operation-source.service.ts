import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { OperationLoginMode } from './operation-source-context.service';

export interface OperationSourceListQuery {
  page?: number | string;
  pageSize?: number | string;
  tableName?: string;
  createdLoginMode?: OperationLoginMode;
  lastLoginMode?: OperationLoginMode;
  hasTestMutation?: boolean | string;
  actorUserId?: string;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const modes = new Set(['test', 'formal', 'unknown']);
const recordColumns = Prisma.sql`id,table_name AS "tableName",entity_id AS "entityId",generation,
  created_login_mode AS "createdLoginMode",created_auth_method AS "createdAuthMethod",created_actor_user_id AS "createdActorUserId",
  created_request_id AS "createdRequestId",created_at AS "createdAt",first_seen_at AS "firstSeenAt",
  last_login_mode AS "lastLoginMode",last_auth_method AS "lastAuthMethod",last_actor_user_id AS "lastActorUserId",
  last_request_id AS "lastRequestId",last_changed_at AS "lastChangedAt",deleted_at AS "deletedAt",
  has_test_mutation AS "hasTestMutation",test_mutation_count AS "testMutationCount"`;

/** Internal read service. Its HTTP controller must enforce the formal account-manager policy. */
@Injectable()
export class OperationSourceService {
  constructor(private readonly prisma: PrismaService) {}

  private window(query: Pick<OperationSourceListQuery, 'page' | 'pageSize'>) {
    const page = query.page === undefined ? 1 : Number(query.page);
    const pageSize = query.pageSize === undefined ? 20 : Number(query.pageSize);
    if (!Number.isInteger(page) || page < 1 || page > 100000 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
      throw new BadRequestException('来源清单分页范围无效，每页最多100条');
    }
    return { page, pageSize, offset: (page - 1) * pageSize };
  }

  async list(query: OperationSourceListQuery = {}) {
    const { page, pageSize, offset } = this.window(query);
    const filters: Prisma.Sql[] = [Prisma.sql`TRUE`];
    if (query.tableName !== undefined) {
      if (!/^[a-z][a-z0-9_]{0,99}$/.test(query.tableName)) throw new BadRequestException('业务表标识无效');
      filters.push(Prisma.sql`table_name=${query.tableName}`);
    }
    for (const field of ['createdLoginMode', 'lastLoginMode'] as const) {
      if (query[field] === undefined) continue;
      if (!modes.has(query[field]!)) throw new BadRequestException('来源模式无效');
      filters.push(field === 'createdLoginMode' ? Prisma.sql`created_login_mode=${query[field]}` : Prisma.sql`last_login_mode=${query[field]}`);
    }
    if (query.hasTestMutation !== undefined) {
      if (![true, false, 'true', 'false'].includes(query.hasTestMutation)) throw new BadRequestException('测试修改筛选无效');
      filters.push(Prisma.sql`has_test_mutation=${query.hasTestMutation === true || query.hasTestMutation === 'true'}`);
    }
    if (query.actorUserId !== undefined) {
      if (!uuid.test(query.actorUserId)) throw new BadRequestException('操作账号标识无效');
      filters.push(Prisma.sql`last_actor_user_id=${query.actorUserId}::uuid`);
    }
    const where = Prisma.join(filters, ' AND ');
    return this.prisma.$transaction(async tx => {
      const [{ total }] = await tx.$queryRaw<Array<{ total: number }>>`SELECT count(*)::int AS total FROM operation_source_records WHERE ${where}`;
      const items = await tx.$queryRaw`SELECT ${recordColumns} FROM operation_source_records WHERE ${where}
        ORDER BY last_changed_at DESC,id DESC LIMIT ${pageSize} OFFSET ${offset}`;
      return { items, total, page, pageSize };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async events(recordId: string, query: Pick<OperationSourceListQuery, 'page' | 'pageSize'> = {}) {
    const { page, pageSize, offset } = this.window(query);
    if (!uuid.test(recordId)) throw new BadRequestException('来源记录标识无效');
    return this.prisma.$transaction(async tx => {
      const record = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM operation_source_records WHERE id=${recordId}::uuid`;
      if (!record.length) throw new NotFoundException('来源记录不存在');
      const [{ total }] = await tx.$queryRaw<Array<{ total: number }>>`SELECT count(*)::int AS total FROM operation_source_events WHERE source_record_id=${recordId}::uuid`;
      const items = await tx.$queryRaw`SELECT id,source_record_id AS "sourceRecordId",generation,operation,login_mode AS "loginMode",
        auth_method AS "authMethod",actor_user_id AS "actorUserId",request_id AS "requestId",occurred_at AS "occurredAt"
        FROM operation_source_events WHERE source_record_id=${recordId}::uuid ORDER BY occurred_at DESC,id DESC LIMIT ${pageSize} OFFSET ${offset}`;
      return { items, total, page, pageSize };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async coverage() {
    return this.prisma.$queryRaw<Array<{ tableName: string; tracked: boolean }>>`SELECT c.relname::text AS "tableName",
      EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND t.tgname='operation_source_capture' AND t.tgenabled IN ('O','A')
        AND t.tgfoid='public.capture_operation_source()'::regprocedure) AS tracked
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND c.relname NOT IN ('_prisma_migrations','operation_source_records','operation_source_events') ORDER BY c.relname`;
  }
}
