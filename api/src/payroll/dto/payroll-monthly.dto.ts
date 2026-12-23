import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';

export class PayrollMonthlyCompaniesQueryDto {
  @Matches(/^[2-9]\d{3}-(0[1-9]|1[0-2])$/) month!: string;
}
export class PayrollMonthlyQueryDto extends PayrollMonthlyCompaniesQueryDto {
  @IsUUID() subjectId!: string;
}
export class PayrollMonthlyRosterQueryDto extends PayrollMonthlyQueryDto {
  @IsOptional() @IsIn(['company', 'pending']) scope?: 'company' | 'pending';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1_000_000) page = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize = 20;
  @IsOptional() @IsIn(['included', 'unassigned', 'conflict', 'excluded', 'changes']) status?: 'included' | 'unassigned' | 'conflict' | 'excluded' | 'changes';
}

export class PayrollMonthlyRosterConfirmDto extends PayrollMonthlyQueryDto {
  @Matches(/^[a-f0-9]{64}$/) sourceHash!: string;
}
