import { Body, Controller, Get, Header, Post, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollMonthlyCompaniesQueryDto, PayrollMonthlyQueryDto, PayrollMonthlyRosterConfirmDto, PayrollMonthlyRosterQueryDto } from './dto/payroll-monthly.dto';
import { PayrollMonthlyService } from './payroll-monthly.service';

@Controller('payroll/monthly')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollMonthlyController {
  constructor(private readonly monthly: PayrollMonthlyService) {}

  @Get() @Header('Cache-Control', 'no-store, private')
  board(@Query(new ValidationPipe({ expectedType: PayrollMonthlyQueryDto, whitelist: true, forbidNonWhitelisted: true, transform: true })) query: PayrollMonthlyQueryDto,
    @CurrentUser() actor: AuthUser) { return this.monthly.board(query, actor); }

  @Get('companies') @Header('Cache-Control', 'no-store, private')
  companies(@Query(new ValidationPipe({ expectedType: PayrollMonthlyCompaniesQueryDto, whitelist: true, forbidNonWhitelisted: true, transform: true })) query: PayrollMonthlyCompaniesQueryDto,
    @CurrentUser() actor: AuthUser) { return this.monthly.companies(query, actor); }

  @Get('roster') @Header('Cache-Control', 'no-store, private')
  roster(@Query(new ValidationPipe({ expectedType: PayrollMonthlyRosterQueryDto, whitelist: true, forbidNonWhitelisted: true, transform: true })) query: PayrollMonthlyRosterQueryDto,
    @CurrentUser() actor: AuthUser) { return this.monthly.roster(query, actor); }

  @Post('roster/confirm') @Header('Cache-Control', 'no-store, private')
  confirmRoster(@Body(new ValidationPipe({ expectedType: PayrollMonthlyRosterConfirmDto, whitelist: true, forbidNonWhitelisted: true, transform: true })) input: PayrollMonthlyRosterConfirmDto,
    @CurrentUser() actor: AuthUser) { return this.monthly.confirmRoster(input, actor); }
}
