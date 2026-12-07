import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { OperationSourceContextService } from '../common/operation-source/operation-source-context.service';
import { OperationSourceService } from '../common/operation-source/operation-source.service';

@Global()
@Module({
  providers: [PrismaService, OperationSourceContextService, OperationSourceService],
  exports: [PrismaService, OperationSourceContextService, OperationSourceService],
})
export class PrismaModule {}
