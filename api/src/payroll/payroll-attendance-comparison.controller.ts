import { Controller, Get, Header, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollMonthDto } from './dto/payroll.dto';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollAttendanceComparisonService } from './payroll-attendance-comparison.service';

@Controller('payroll/attendance')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollAttendanceComparisonController {
  constructor(private readonly comparison: PayrollAttendanceComparisonService) {}

  @Get('comparison')
  @Header('Cache-Control', 'no-store, private')
  read(@Query(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })) query: PayrollMonthDto,
    @CurrentUser() actor: AuthUser) {
    return this.comparison.read(query.subjectId, query.month, actor);
  }
}
