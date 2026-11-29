import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsInt, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { assertPayrollNetShape, netSnapshotHash, PayrollNetSnapshot } from './payroll-net';
import { payrollDate } from './payroll-transaction';

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;
const moneyPattern = /^\d{1,16}(\.\d{1,2})?$/;
export class PayrollHistoricalPaymentDto {
  @Matches(/^[2-9]\d{3}-\d{2}-\d{2}$/) paidOn!: string;
  @Matches(moneyPattern) amount!: string;
  @Transform(trim) @IsString() @Length(1, 200) reference!: string;
}
export class PayrollComparisonRowDto {
  @IsUUID() employeeId!: string;
  // null means not yet supplied; an explicit zero still requires a voucher.
  @ValidateIf((_o, value) => value !== null) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => PayrollHistoricalPaymentDto) payments!: PayrollHistoricalPaymentDto[] | null;
  @ValidateIf((_o, value) => value !== null) @Matches(moneyPattern) socialInsurance!: string | null;
  @ValidateIf((_o, value) => value !== null) @Matches(moneyPattern) housingFund!: string | null;
  @ValidateIf((_o, value) => value !== null) @Matches(moneyPattern) incomeTax!: string | null;
  @Transform(trim) @IsString() @MaxLength(200) deductionReference!: string;
  @Transform(trim) @IsString() @MaxLength(500) differenceReason!: string;
  @Transform(trim) @IsString() @MaxLength(200) differenceReference!: string;
}
export class PayrollComparisonSaveDto {
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedVersion!: number;
  @IsUUID() versionId!: string;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedRevision!: number;
  @IsUUID() requestId!: string;
  @Transform(trim) @IsString() @Length(1, 500) reason!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10000) @ValidateNested({ each: true }) @Type(() => PayrollComparisonRowDto) rows!: PayrollComparisonRowDto[];
}
export type ComparisonAmounts = { net: string; socialInsurance: string; housingFund: string; incomeTax: string };
export type PayrollComparisonRow = PayrollComparisonRowDto & {
  employeeName: string; employeeNo: string; calculated: ComparisonAmounts; actualNet: string | null;
  difference: Record<keyof ComparisonAmounts, string | null>; missing: string[];
  dateDifference: boolean; status: 'missing' | 'matched' | 'difference'; explained: boolean;
};
export interface PayrollComparisonRecord {
  schema: 1; subjectId: string; batchId: string; month: string; batchVersion: number; versionId: string;
  calculationVersion: number; sourceHash: string; netHash: string; revision: number; requestId: string;
  savedById: string; savedAt: string; reason: string; requestHash: string; rows: PayrollComparisonRow[]; hash: string;
}
export interface PayrollComparisonSummary {
  total: number; matched: number; missing: number; differences: number; unexplained: number;
  ready: boolean; revision: number; hash: string | null;
}
export interface PayrollComparisonDetail {
  subjectId: string; batchId: string; month: string; batchVersion: number; versionId: string; calculationVersion: number;
  sourceHash: string; netHash: string; netSnapshot: PayrollNetSnapshot; comparison: PayrollComparisonRecord | null;
  summary: PayrollComparisonSummary; canEdit: boolean; blockedReason: string | null;
}
export const comparisonKey = (batchId: string, versionId: string) => `payroll_reconciliation:${batchId}:${versionId}`;
// SystemConfig keys are varchar(100), including the longest supported revision.
export const comparisonRevisionKey = (batchId: string, versionId: string, revision: number) => `payroll_recon_r:${netSnapshotHash({ batchId, versionId })}:${revision}`;
export const comparisonRequestKey = (id: string) => `payroll_reconciliation_request:${id}`;
export const comparisonInputHash = (batchId: string, input: PayrollComparisonSaveDto, actorId: string) => netSnapshotHash({ batchId, input, actorId });

export function compareHistoricalRows(snapshot: PayrollNetSnapshot, input: PayrollComparisonRowDto[]): PayrollComparisonRow[] {
  assertPayrollNetShape(snapshot);
  const byEmployee = new Map(input.map(row => [row.employeeId, row]));
  if (input.length !== snapshot.rows.length || byEmployee.size !== input.length || snapshot.rows.some(row => !byEmployee.has(row.employeeId))) {
    throw new ConflictException('对账人员范围与当前核算版本不一致，请刷新并逐人核对');
  }
  const money = (value: string) => {
    if (typeof value !== 'string' || !moneyPattern.test(value)) throw new BadRequestException('金额须为非负且最多两位小数');
    return new Prisma.Decimal(value).toFixed(2);
  };
  return snapshot.rows.map(net => {
    const row = byEmployee.get(net.employeeId)!;
    const payments = row.payments === null ? null : row.payments.map(payment => {
      payrollDate(payment.paidOn);
      return { ...payment, amount: money(payment.amount) };
    });
    const actualNet = payments === null ? null : payments.reduce((sum, p) => sum.plus(p.amount), new Prisma.Decimal(0)).toFixed(2);
    const actual = { net: actualNet, socialInsurance: row.socialInsurance === null ? null : money(row.socialInsurance),
      housingFund: row.housingFund === null ? null : money(row.housingFund), incomeTax: row.incomeTax === null ? null : money(row.incomeTax) };
    const calculated: ComparisonAmounts = { net: net.result.net!, socialInsurance: net.result.socialInsurance!, housingFund: net.result.housingFund!, incomeTax: net.result.incomeTax! };
    const keys = Object.keys(calculated) as Array<keyof ComparisonAmounts>;
    const difference = Object.fromEntries(keys.map(key => [key, actual[key] === null ? null : new Prisma.Decimal(actual[key]!).minus(calculated[key]).toFixed(2)])) as PayrollComparisonRow['difference'];
    const missing = keys.filter(key => actual[key] === null) as string[];
    if (!row.deductionReference) missing.push('deductionReference');
    const dateDifference = payments?.some(payment => payment.paidOn !== snapshot.payDate) ?? false;
    const hasDifference = dateDifference || keys.some(key => difference[key] !== null && difference[key] !== '0.00');
    return { ...row, payments, socialInsurance: actual.socialInsurance, housingFund: actual.housingFund, incomeTax: actual.incomeTax,
      employeeName: net.employeeName, employeeNo: net.employeeNo, calculated, actualNet, difference, missing, dateDifference,
      status: missing.length ? 'missing' : hasDifference ? 'difference' : 'matched',
      explained: !hasDifference || !!row.differenceReason && !!row.differenceReference };
  });
}
export function comparisonSummary(record: PayrollComparisonRecord | null, total: number): PayrollComparisonSummary {
  const rows = record?.rows ?? [], missing = record ? rows.filter(row => row.status === 'missing').length : total;
  const unexplained = rows.filter(row => !row.explained).length;
  return { total, matched: rows.filter(row => row.status === 'matched').length, missing,
    differences: rows.filter(row => row.status === 'difference').length, unexplained,
    ready: !!record && rows.length === total && total > 0 && !missing && !unexplained,
    revision: record?.revision ?? 0, hash: record?.hash ?? null };
}
export function parseComparison(raw: unknown): PayrollComparisonRecord {
  const record = raw as PayrollComparisonRecord;
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.schema !== 1 || !Array.isArray(record.rows)
    || !Number.isSafeInteger(record.revision) || record.revision < 1 || !record.savedById || !record.savedAt || !record.reason
    || !/^[a-f0-9]{64}$/.test(record.requestHash ?? '') || !/^[a-f0-9]{64}$/.test(record.hash ?? '')) {
    throw new ConflictException('历史实付对账证据不完整，请核对后重新保存');
  }
  const { hash, ...body } = record;
  if (hash !== netSnapshotHash(body)) throw new ConflictException('历史实付对账证据校验失败');
  return record;
}
export function assertComparisonBinding(record: PayrollComparisonRecord, batch: { id: string; subjectId: string; month: string; version: number },
  version: { id: string; version: number; sourceHash: string; netSnapshot: unknown }) {
  if (record.batchId !== batch.id || record.subjectId !== batch.subjectId || record.month !== batch.month || record.batchVersion !== batch.version
    || record.versionId !== version.id || record.calculationVersion !== version.version || record.sourceHash !== version.sourceHash
    || record.netHash !== netSnapshotHash(version.netSnapshot)) throw new ConflictException('历史实付对账绑定的核算版本或来源已变化，请重新核对');
  assertPayrollNetShape(version.netSnapshot);
  if (netSnapshotHash(compareHistoricalRows(version.netSnapshot, record.rows)) !== netSnapshotHash(record.rows)) {
    throw new ConflictException('历史实付对账明细与核算快照不一致');
  }
}
