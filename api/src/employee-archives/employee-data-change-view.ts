import { Prisma } from '@prisma/client';
import { shanghaiBusinessDate } from './employment-timeline';
import { resignationDateWarningResolved } from './resignation-date-review-warning';

export function canReadEmployeeApplication(request: { sourceSystem: string | null; createdById: string }, operatorId?: string) {
  return request.sourceSystem !== 'archive_assistant_pilot' || (!!operatorId && request.createdById === operatorId);
}

export const activeApplicationWhere = (): Prisma.EmployeeDataChangeRequestWhereInput => ({
  recordStatus: 'submitted', archivedAt: null, cancelledAt: null,
  OR: [
    { profileReviewStatus: { in: ['pending', 'applying', 'rejected'] } },
    { performanceReviewStatus: { in: ['pending', 'applying', 'rejected'] } },
    { onboardingStatus: 'pending_entry' },
    { sourceType: 'manual_employment_change', profileReviewStatus: 'approved', appliedAt: null,
      employmentRecords: { some: { effectiveFrom: { gt: shanghaiBusinessDate() } } } },
  ],
});

const SENSITIVE_PROFILE_KEYS = new Set([
  'passwordHash',
  'password',
  'idNumber',
  'bankAccount',
  'idNumberEncrypted',
  'idNumberFingerprint',
  'bankAccountEncrypted',
  'bankAccountFingerprint',
  'sourceEvidenceEncrypted',
  'initializationPreviousEncrypted',
]);

const SAFE_CHANGED_FIELDS = new Set(['profile.idNumber', 'profile.bankAccount']);
const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function sensitiveChangedFields(before: unknown, after: unknown): string[] {
  const left = asRecord(asRecord(before).profile);
  const right = asRecord(asRecord(after).profile);
  return ['idNumber', 'bankAccount'].filter(field => {
    const key = `${field}Fingerprint`;
    // Ciphertext can change without the value changing; only comparable fingerprints prove replacement.
    return Object.prototype.hasOwnProperty.call(left, key) && Object.prototype.hasOwnProperty.call(right, key)
      && left[key] !== right[key];
  }).map(field => `profile.${field}`);
}

function hasSensitiveComparison(before: unknown, after: unknown): boolean {
  const left = asRecord(asRecord(before).profile), right = asRecord(asRecord(after).profile);
  return ['idNumberFingerprint', 'bankAccountFingerprint'].some(key =>
    Object.prototype.hasOwnProperty.call(left, key) && Object.prototype.hasOwnProperty.call(right, key));
}

function sanitizeJson(value: unknown): unknown {
  if (value instanceof Date) return value;
  if (Array.isArray(value)) return value.map(sanitizeJson);
  if (!value || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  const idNumberConfigured = Boolean(source.idNumberConfigured
    || source.idNumberEncrypted
    || source.idNumberFingerprint);
  const bankAccountConfigured = Boolean(source.bankAccountConfigured
    || source.bankAccountEncrypted
    || source.bankAccountFingerprint);

  for (const [key, item] of Object.entries(source)) {
    if (SENSITIVE_PROFILE_KEYS.has(key)) continue;
    if (key === 'changedFields') continue;
    result[key] = sanitizeJson(key === 'validationWarnings' && Array.isArray(item)
      ? item.filter(warning => !resignationDateWarningResolved(source, warning)) : item);
  }
  const changedFields = [...new Set([
    ...(Array.isArray(source.changedFields) ? source.changedFields.filter(field => SAFE_CHANGED_FIELDS.has(field)) : []),
    ...sensitiveChangedFields(source.baseValue, source.proposedValue),
    ...sensitiveChangedFields(source.oldValue, source.newValue),
  ])];
  if (changedFields.length || 'changedFields' in source || hasSensitiveComparison(source.baseValue, source.proposedValue)
    || hasSensitiveComparison(source.oldValue, source.newValue)) result.changedFields = changedFields;
  if ('idNumberConfigured' in source || 'idNumberEncrypted' in source || 'idNumberFingerprint' in source) {
    result.idNumberConfigured = idNumberConfigured;
  }
  if ('bankAccountConfigured' in source || 'bankAccountEncrypted' in source || 'bankAccountFingerprint' in source) {
    result.bankAccountConfigured = bankAccountConfigured;
  }
  return result;
}

export function employeeDataChangeView<T extends Record<string, any>>(request: T): T {
  return sanitizeJson(request) as T;
}

export function employeeArchiveView<T extends Record<string, any>>(archive: T): T {
  return sanitizeJson(archive) as T;
}
