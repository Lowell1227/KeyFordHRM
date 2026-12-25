import { UnauthorizedException } from '@nestjs/common';
import type { Prisma, User } from '@prisma/client';
import { ERROR_CODE } from '../common/constants/error-codes';
import { approvedEmploymentSourceWhere } from '../employee-archives/employment-timeline';

export async function assertResignationAccountAccess(
  db: Pick<Prisma.TransactionClient, 'employmentRecord'>,
  user: Pick<User, 'id' | 'employeeNo'>,
  today: Date,
): Promise<void> {
  // Position and company changes can split the employment into several intervals before departure.
  const resignation = await db.employmentRecord.findFirst({
    where: {
      userId: user.id,
      employeeNo: user.employeeNo,
      changeType: 'resignation',
      employeeStatus: 'resigned',
      leaveDate: { gte: today },
      effectiveFrom: { gt: today },
      lastWorkingDate: { lt: today },
      AND: [approvedEmploymentSourceWhere],
      sourceRequest: { is: { archivedAt: null, cancelledAt: null } },
    },
    select: { id: true },
  });
  if (resignation) {
    throw new UnauthorizedException({ code: ERROR_CODE.UNAUTHORIZED, message: '账号已停用，请联系人事' });
  }
}
