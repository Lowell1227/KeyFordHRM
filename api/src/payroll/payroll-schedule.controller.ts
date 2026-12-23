import { Body, Controller, Get, Header, Post, Query, StreamableFile, UploadedFile, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { UploadFileInterceptor } from '@/common/upload-file.interceptor';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { scheduleFileLimit } from './payroll-schedule.excel';
import { PayrollScheduleService } from './payroll-schedule.service';

class ScheduleRange {
  @IsUUID() subjectId!: string;
  @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) month!: string;
}
class ScheduleList extends ScheduleRange {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) page?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize?: number;
  @IsOptional() @IsString() @MaxLength(80) keyword?: string;
}
class ScheduleHistory extends ScheduleRange {
  @IsUUID() id!: string;
}
class ScheduleConfirm extends ScheduleRange {
  @Matches(/^[a-f0-9]{64}$/) previewHash!: string;
}
const strict = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });
const scheduleUpload = UploadFileInterceptor('file', { fileSize: scheduleFileLimit, files: 1, fields: 3, fieldSize: 256 });

@Controller('payroll/attendance/schedules')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollScheduleController {
  constructor(private readonly schedules: PayrollScheduleService) {}

  @Get() @Header('Cache-Control', 'no-store, private')
  list(@Query(strict) input: ScheduleList, @CurrentUser() actor: AuthUser) {
    return this.schedules.list(input, actor);
  }

  @Get('history') @Header('Cache-Control', 'no-store, private')
  history(@Query(strict) input: ScheduleHistory, @CurrentUser() actor: AuthUser) {
    return this.schedules.history(input, actor);
  }

  @Get('template') @Header('Cache-Control', 'no-store, private')
  async template(@Query(strict) input: ScheduleRange, @CurrentUser() actor: AuthUser) {
    const buffer = await this.schedules.template(input, actor);
    return new StreamableFile(buffer, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="schedule-' + input.month + '.xlsx"' });
  }

  @Post('preview') @Header('Cache-Control', 'no-store, private')
  @UseInterceptors(scheduleUpload)
  preview(@Body(strict) input: ScheduleRange, @UploadedFile() file: Express.Multer.File, @CurrentUser() actor: AuthUser) {
    return this.schedules.preview(input, file, actor);
  }

  @Post('confirm') @Header('Cache-Control', 'no-store, private')
  @UseInterceptors(scheduleUpload)
  confirm(@Body(strict) input: ScheduleConfirm, @UploadedFile() file: Express.Multer.File, @CurrentUser() actor: AuthUser) {
    return this.schedules.confirm(input, file, actor);
  }
}
