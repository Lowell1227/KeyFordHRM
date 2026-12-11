import { Body, Controller, Get, Header, Post, Put, Query, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { IsInt, IsObject, IsOptional, IsUUID, Matches, Min } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollAttendanceWindowService, SaveAttendanceWindow } from './payroll-attendance-window.service';
import { PayrollAttendanceWindowWorker } from './payroll-attendance-window.worker';

class AttendanceWindowQuery {
  @IsUUID() subjectId!: string;
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month!: string;
}
class AttendanceWindowBody extends AttendanceWindowQuery implements SaveAttendanceWindow {
  @IsInt() @Min(0) expectedRevision!: number;
  @IsOptional() @IsObject() default?: SaveAttendanceWindow['default'];
  @IsOptional() @IsObject() override?: SaveAttendanceWindow['override'];
  @IsOptional() @IsObject() sources?: SaveAttendanceWindow['sources'];
}
const strict = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });

@Controller('payroll/attendance/window')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollAttendanceWindowController {
  constructor(private readonly windows: PayrollAttendanceWindowService, private readonly worker: PayrollAttendanceWindowWorker) {}

  @Get() @Header('Cache-Control', 'no-store, private')
  read(@Query(strict) request: AttendanceWindowQuery, @CurrentUser() actor: AuthUser) {
    return this.windows.read(request.subjectId, request.month, actor);
  }

  @Put() @Header('Cache-Control', 'no-store, private')
  save(@Body(strict) request: AttendanceWindowBody, @CurrentUser() actor: AuthUser) {
    return this.windows.save(request, actor);
  }

  @Get('reminders') @Header('Cache-Control', 'no-store, private')
  reminders(@Query(strict) request: AttendanceWindowQuery, @CurrentUser() actor: AuthUser) {
    return this.worker.reminderStatus(request.subjectId, request.month, actor);
  }

  @Post('reminders/retry') @Header('Cache-Control', 'no-store, private')
  retry(@Body(strict) request: AttendanceWindowQuery, @CurrentUser() actor: AuthUser) {
    return this.worker.retryReminders(request.subjectId, request.month, actor);
  }
}
