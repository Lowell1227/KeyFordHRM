import { Body, Controller, Get, Header, Post, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { specialScopes, type SpecialScope } from './payroll-special-plans';
import { PayrollSpecialPlansService } from './payroll-special-plans.service';

class CompanyMonth {
  @IsUUID() subjectId!: string;
  @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) month!: string;
}
class PlanList extends CompanyMonth {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
}
class Targets extends CompanyMonth {
  @IsIn(specialScopes) scope!: SpecialScope;
  @IsOptional() @IsString() @MaxLength(80) keyword?: string;
}
class Reference extends CompanyMonth {
  @IsUUID() id!: string;
  @IsInt() @Min(0) @Max(2147483646) version!: number;
}
class PlanPreview extends Reference {
  @IsIn(specialScopes) scope!: SpecialScope;
  @IsUUID() targetId!: string;
  @Matches(/^[2-9]\d{3}-\d{2}-\d{2}$/) startsOn!: string;
  @IsOptional() @Matches(/^[2-9]\d{3}-\d{2}-\d{2}$/) endsOn?: string | null;
}
class PlanSave extends PlanPreview {
  @IsString() @MaxLength(80) name!: string;
  @IsString() @MaxLength(500) note!: string;
}
const strict = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('payroll/special-plans')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollSpecialPlansController {
  constructor(private readonly plans: PayrollSpecialPlansService) {}

  @Get() @Header('Cache-Control', 'no-store, private')
  list(@Query(strict) input: PlanList, @CurrentUser() actor: AuthUser) {
    return this.plans.list(input, actor);
  }

  @Get('targets') @Header('Cache-Control', 'no-store, private')
  targets(@Query(strict) input: Targets, @CurrentUser() actor: AuthUser) {
    return this.plans.targets(input, actor);
  }

  @Post('preview') @Header('Cache-Control', 'no-store, private')
  preview(@Body(strict) input: PlanPreview, @CurrentUser() actor: AuthUser) {
    return this.plans.preview(input, actor);
  }

  @Post('save') @Header('Cache-Control', 'no-store, private')
  save(@Body(strict) input: PlanSave, @CurrentUser() actor: AuthUser) {
    return this.plans.save(input, actor);
  }

  @Post('void') @Header('Cache-Control', 'no-store, private')
  voidDraft(@Body(strict) input: Reference, @CurrentUser() actor: AuthUser) {
    return this.plans.voidDraft(input, actor);
  }
}
