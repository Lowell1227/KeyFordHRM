import { ConflictException } from '@nestjs/common';
import type { PayrollAdjustment, Prisma } from '@prisma/client';

export interface PayrollAdjustmentInput {
  subjectId: string;
  employeeId: string;
  month: string;
  itemCode: string;
  amount: string;
  reason: string;
  reference: string;
  sourceKey: string;
  requestId: string;
}

type AdjustmentValue = Omit<PayrollAdjustmentInput, 'requestId' | 'amount'> & { amount: Prisma.Decimal };

function matchesValue(row: PayrollAdjustment, value: AdjustmentValue) {
  return row.subjectId === value.subjectId && row.employeeId === value.employeeId && row.month === value.month
    && row.itemCode === value.itemCode && row.amount.equals(value.amount) && row.reason === value.reason
    && row.reference === value.reference && row.sourceKey === value.sourceKey;
}

export async function recordPayrollAdjustment(
  tx: Prisma.TransactionClient, domain: string, actorId: string, requestId: string, value: AdjustmentValue,
  assertEmployee: () => Promise<void>,
) {
  const requestKey = { domain, actorId, requestId };
  const request = await tx.payrollAdjustmentRequest.findUnique({ where: { domain_actorId_requestId: requestKey } });
  if (request) {
    const row = await tx.payrollAdjustment.findUnique({ where: { id: request.adjustmentId, subjectId: value.subjectId, domain } });
    if (!row || !matchesValue(row, value)) throw new ConflictException('该登记请求的内容已变化，请核对原登记');
    return row;
  }

  const { subjectId, employeeId, sourceKey } = value;
  let row = await tx.payrollAdjustment.findUnique({ where: { domain_subjectId_employeeId_sourceKey: { domain, subjectId, employeeId, sourceKey } } });
  if (row && !matchesValue(row, value)) throw new ConflictException('该员工的来源事项已登记，请核对原登记');
  if (!row) {
    await assertEmployee();
    row = await tx.payrollAdjustment.create({ data: { ...value, domain, createdById: actorId } });
    await tx.payrollEvent.create({ data: { subjectId, actorId, action: 'adjustment_recorded', metadata: { adjustmentId: row.id } } });
  }
  await tx.payrollAdjustmentRequest.create({ data: { ...requestKey, adjustmentId: row.id } });
  return row;
}
