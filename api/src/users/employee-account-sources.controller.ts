import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { FormalLoginRequired } from '../common/decorators/formal-login.decorator';
import { HrCapabilities } from '../common/decorators/hr-capabilities.decorator';
import { BooleanQuery } from '../common/dto/boolean-query';
import { PaginationDto } from '../common/dto/pagination.dto';
import { AuthUser } from '../common/types/auth.types';
import { OperationSourceService } from '../common/operation-source/operation-source.service';
import { PrismaService } from '../prisma/prisma.service';
import { EmployeeAccountAccessService } from './employee-account-access.service';

class SourceQueryDto extends PaginationDto {
  @IsOptional() @IsString() @MaxLength(100) tableName?: string;
  @IsOptional() @IsIn(['test', 'formal', 'unknown']) createdLoginMode?: 'test' | 'formal' | 'unknown';
  @IsOptional() @IsIn(['test', 'formal', 'unknown']) lastLoginMode?: 'test' | 'formal' | 'unknown';
  @IsOptional() @BooleanQuery() @IsBoolean() hasTestMutation?: boolean;
  @IsOptional() @IsUUID() actorUserId?: string;
}

@Controller('employee-account-sources')
@FormalLoginRequired()
@HrCapabilities('employee_account_manage')
export class EmployeeAccountSourcesController {
  constructor(private readonly sources: OperationSourceService, private readonly accounts: EmployeeAccountAccessService,
    private readonly prisma: PrismaService) {}
  @Get()
  async list(@Query() query: SourceQueryDto, @CurrentUser() user: AuthUser) {
    await this.accounts.assertManager(this.prisma, user);
    return this.sources.list(query);
  }
  @Get(':id/events')
  async events(@Param('id', ParseUUIDPipe) id: string, @Query() query: PaginationDto, @CurrentUser() user: AuthUser) {
    await this.accounts.assertManager(this.prisma, user);
    return this.sources.events(id, query);
  }
}
