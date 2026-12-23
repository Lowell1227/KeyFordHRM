import { Body, Controller, Get, Header, Post, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { IsOptional, Matches } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { FormalLoginRequired } from '@/common/decorators/formal-login.decorator';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollExportDto, PayrollMonthDto } from './dto/payroll.dto';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollAttendanceReportService } from './payroll-attendance-report.service';

class AttendanceReportQueryDto extends PayrollMonthDto {
  @IsOptional() @Matches(/^(?:0|[1-9]\d{0,9})$/) version?: string;
}

class AttendanceReportExportDto extends PayrollExportDto {
  @Matches(/^[a-f0-9]{64}$/) hash!: string;
}

const strict = { whitelist: true, forbidNonWhitelisted: true, transform: true };
@Controller('payroll/attendance/report')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollAttendanceReportController {
  constructor(private readonly reports: PayrollAttendanceReportService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  read(@Query(new ValidationPipe(strict)) query: AttendanceReportQueryDto, @CurrentUser() actor: AuthUser) {
    return this.reports.read(query.subjectId, query.month, actor, query.version === undefined ? undefined : Number(query.version));
  }

  @Post('export')
  @FormalLoginRequired()
  @Header('Cache-Control', 'no-store, private')
  download(@Query(new ValidationPipe(strict)) query: PayrollMonthDto,
    @Body(new ValidationPipe({ ...strict, expectedType: AttendanceReportExportDto })) input: unknown,
    @CurrentUser() actor: AuthUser) {
    return this.reports.download(query.subjectId, query.month, input as AttendanceReportExportDto, actor);
  }
}
