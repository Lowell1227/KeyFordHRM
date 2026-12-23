import { Body, Controller, Header, Post, UseFilters, UseInterceptors, ValidationPipe } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { AuthUser } from '@/common/types/auth.types';
import { PayrollExceptionFilter } from './payroll-exception.filter';
import { PayrollResponseInterceptor } from './payroll-response.interceptor';
import { PayrollMemosService } from './payroll-memos.service';

class MemoScope {
  @IsUUID() subjectId!: string;
  @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) month!: string;
}
class MemoSearch extends MemoScope {
  @IsOptional() @IsString() @MaxLength(80) @Matches(/^[^\0]*$/) keyword?: string;
  @IsOptional() @IsIn(['pending', 'done', 'all']) status?: 'pending' | 'done' | 'all';
  @IsOptional() @IsBoolean() includePrevious?: boolean;
  @IsOptional() @IsInt() @Min(1) @Max(1000000) page?: number;
  @IsOptional() @IsInt() @Min(1) @Max(100) pageSize?: number;
}
class MemoChange extends MemoScope {
  @IsUUID() id!: string;
  @IsString() @Matches(/\S/) @Matches(/^[^\0\r\n]*$/) @MaxLength(80) title!: string;
  @IsString() @Matches(/^[^\0]*$/) @MaxLength(1200) note!: string;
  @IsBoolean() done!: boolean;
  @IsInt() @Min(0) @Max(2147483646) version!: number;
}

const strict = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('payroll/memos')
@UseFilters(PayrollExceptionFilter)
@UseInterceptors(PayrollResponseInterceptor)
export class PayrollMemosController {
  constructor(private readonly memos: PayrollMemosService) {}

  @Post('search') @Header('Cache-Control', 'no-store, private')
  search(@Body(strict) input: MemoSearch, @CurrentUser() actor: AuthUser) {
    return this.memos.search(input, actor);
  }

  @Post('save') @Header('Cache-Control', 'no-store, private')
  save(@Body(strict) input: MemoChange, @CurrentUser() actor: AuthUser) {
    return this.memos.save(input, actor);
  }
}
