import { BadRequestException } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { ERROR_CODE } from '@/common/constants/error-codes';
import { shanghaiBusinessDate } from './employment-timeline';

export function resignationDay(value: unknown): Date | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) && value.getTime() % 86_400_000 === 0 ? value : null;
  }
  if (typeof value !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day ? date : null;
}

export function assertResignationDates(lastWorkingDate: Date | null | undefined, leaveDate: Date | null | undefined) {
  const fieldErrors: Record<string, string> = {};
  if (!resignationDay(lastWorkingDate)) fieldErrors['employee.lastWorkingDate'] = '离职申请缺少有效的最后工作日，请补齐后重新提交';
  if (!resignationDay(leaveDate)) fieldErrors['employee.leaveDate'] = '离职申请缺少有效的约定离职日期，请补齐后重新提交';
  if (lastWorkingDate && leaveDate && lastWorkingDate > leaveDate) {
    fieldErrors['employee.lastWorkingDate'] = '最后工作日不能晚于约定离职日期';
  }
  if (Object.keys(fieldErrors).length > 0) {
    throw new BadRequestException({ code: ERROR_CODE.PARAM_INVALID, message: Object.values(fieldErrors)[0], data: { fieldErrors } });
  }
}

export function assertManualEmploymentBoundary(input: {
  employeeStatus: UserStatus;
  currentStatus?: UserStatus;
  changeType: unknown;
  leaveDate?: Date | null;
  lastWorkingDate?: Date | null;
  effectiveTo?: Date | null;
}) {
  // Historical supplements with no documented last working day do not project to an account.
  const historical = input.effectiveTo && input.effectiveTo < shanghaiBusinessDate();
  if (historical && input.lastWorkingDate == null) return;
  if (input.changeType === 'resignation') {
    if (input.employeeStatus !== UserStatus.resigned) throw new BadRequestException('离职申请的任职状态必须为离职');
    assertResignationDates(input.lastWorkingDate, input.leaveDate);
    if (input.effectiveTo && input.leaveDate && input.effectiveTo <= input.leaveDate) {
      throw new BadRequestException('离职记录的任职结束日期须晚于约定离职日期');
    }
  } else if (input.lastWorkingDate != null) {
    throw new BadRequestException('最后工作日请通过离职申请登记');
  }
  // Ended historical supplements never project onto the current account.
  if (historical) return;
  if (input.currentStatus === UserStatus.pending_entry || input.employeeStatus === UserStatus.pending_entry) {
    throw new BadRequestException('待到岗员工请通过入职申请处理，不能通过普通任职变更启用或停用');
  }
  if (input.currentStatus === UserStatus.resigned && input.employeeStatus !== UserStatus.resigned) {
    throw new BadRequestException('已离职员工请办理再入职，不能通过普通任职变更恢复历史工号');
  }
  if (input.changeType === 'resignation' && input.currentStatus === UserStatus.resigned) {
    throw new BadRequestException('该任期已办理离职，请核对已有记录');
  }
  if (input.employeeStatus !== UserStatus.resigned) return;
  if (input.changeType !== 'resignation') {
    throw new BadRequestException('离职请通过“办理离职”提交，不能通过普通任职变更停用员工');
  }
}
