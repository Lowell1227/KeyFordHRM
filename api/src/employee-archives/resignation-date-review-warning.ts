import { resignationDay } from './manual-employment-boundary';

// This marker belongs to the legacy pending-request audit, not to formal dossier completeness.
export const RESIGNATION_DATE_REVIEW_WARNING_ID = 'resignation-dates-legacy-check-20261225';

export function resignationDateWarningResolved(request: Record<string, any>, warning: unknown): boolean {
  if (!warning || typeof warning !== 'object' || Array.isArray(warning)
    || (warning as Record<string, unknown>).id !== RESIGNATION_DATE_REVIEW_WARNING_ID
    || request.sourceType !== 'manual_employment_change') return false;
  const employee = request.proposedValue?.employee;
  if (employee?.changeType !== 'resignation') return false;
  const lastWorkingDate = resignationDay(employee.lastWorkingDate);
  const leaveDate = resignationDay(employee.leaveDate);
  // Use the same strict business-day parser and ordering as submission/review validation.
  return Boolean(lastWorkingDate && leaveDate && lastWorkingDate <= leaveDate);
}
