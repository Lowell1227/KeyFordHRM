import { ArgumentsHost, Body, Catch, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, UseFilters, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { FormalLoginRequired } from '@/common/decorators/formal-login.decorator';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollPayslipsService } from './payroll-payslips.service';

const noStore = 'no-store, private';

class PublishPayslipsDto {
  @IsUUID(undefined, { message: '请选择有效的批准工资版本' }) versionId!: string;
}

class PayslipPublicationQueryDto {
  @IsOptional() @IsUUID(undefined, { message: '请选择有效的工资版本' }) versionId?: string;
}

class MyPayslipPageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
}

@Catch()
class PayslipExceptionFilter extends PayrollExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    host.switchToHttp().getResponse().setHeader('Cache-Control', noStore);
    return super.catch(exception, host);
  }
}

@Controller('payroll/batches/:batchId/payslips')
@UseFilters(PayslipExceptionFilter)
export class PayrollPayslipsController {
  constructor(private readonly payslips: PayrollPayslipsService) {}

  @Get() @Header('Cache-Control', noStore)
  metadata(@Param('batchId', new ParseUUIDPipe()) batchId: string, @Query() query: PayslipPublicationQueryDto, @CurrentUser() actor: AuthUser) {
    return this.payslips.metadata(batchId, actor, query.versionId);
  }

  @Post() @HttpCode(200) @Header('Cache-Control', noStore)
  publish(@Param('batchId', new ParseUUIDPipe()) batchId: string,
    @Body(new ValidationPipe({ expectedType: PublishPayslipsDto, transform: true, whitelist: true, forbidNonWhitelisted: true })) input: unknown,
    @CurrentUser() actor: AuthUser) {
    return this.payslips.publish(batchId, (input as PublishPayslipsDto).versionId, actor);
  }
}

@Controller('my-payslips')
@FormalLoginRequired()
@UseFilters(PayslipExceptionFilter)
export class MyPayslipsController {
  constructor(private readonly payslips: PayrollPayslipsService) {}

  @Get() @Header('Cache-Control', noStore)
  list(@Query() input: MyPayslipPageDto, @CurrentUser() actor: AuthUser) {
    return this.payslips.listMine(input.page, input.pageSize, actor);
  }

  @Get(':id') @Header('Cache-Control', noStore)
  detail(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() actor: AuthUser) {
    return this.payslips.detailMine(id, actor);
  }

  @Post(':id/view') @HttpCode(200) @Header('Cache-Control', noStore)
  view(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() actor: AuthUser) {
    return this.payslips.viewMine(id, actor);
  }
}
