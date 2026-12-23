import { Controller, Get, Header, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { AuthUser } from '@/common/types/auth.types';
import { PayrollMonthDto } from './dto/payroll.dto';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollInsightsService } from './payroll-insights.service';

@Controller('payroll/insights')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollInsightsController {
  constructor(private readonly insights: PayrollInsightsService) {}

  @Get()
  @Header('Cache-Control', 'no-store, private')
  read(@Query(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })) query: PayrollMonthDto,
    @CurrentUser() actor: AuthUser) {
    return this.insights.read(query.subjectId, query.month, actor);
  }
}
