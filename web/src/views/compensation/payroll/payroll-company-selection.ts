export type PayrollCompanySelection =
  | { kind: 'all' }
  | { kind: 'selected'; ids: string[]; legacy?: boolean }
  | { kind: 'invalid'; error: string };

const companyId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const invalid = (): PayrollCompanySelection => ({ kind: 'invalid', error: '发薪公司参数不明确，请重新选择公司' });

export function companySelectionFromIds(ids: unknown): PayrollCompanySelection {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !companyId.test(id))) return invalid();
  const normalized = (ids as string[]).map(id => id.toLowerCase());
  return new Set(normalized).size === normalized.length ? { kind: 'selected', ids: normalized } : invalid();
}

export function parseCompanySelection(query: Record<string, unknown>): PayrollCompanySelection {
  if (query.subjectId !== undefined && query.subjectIds !== undefined) return invalid();
  if (query.subjectIds !== undefined) {
    if (typeof query.subjectIds !== 'string') return invalid();
    return companySelectionFromIds(query.subjectIds === '' ? [] : query.subjectIds.split(','));
  }
  if (query.subjectId !== undefined) {
    const selection = companySelectionFromIds([query.subjectId]);
    return selection.kind === 'selected' ? { ...selection, legacy: true } : selection;
  }
  return { kind: 'all' };
}

export function companySelectionQuery(selection: PayrollCompanySelection): Record<string, string> | null {
  if (selection.kind === 'invalid') return null;
  return selection.kind === 'all' ? {} : selection.legacy ? { subjectId: selection.ids[0]! } : { subjectIds: selection.ids.join(',') };
}

export function companySelectionAllowed(selection: PayrollCompanySelection, authorizedIds: string[]): boolean {
  return selection.kind !== 'invalid' && (selection.kind === 'all' || selection.ids.every(id => authorizedIds.includes(id)));
}
