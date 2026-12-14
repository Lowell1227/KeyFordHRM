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

export interface PayrollCompanySelectionHistory { past: string[][]; future: string[][] }
function sameCompanyOptions(left: string[], right: string[]) {
  return left.length === right.length && left.every(id => right.includes(id));
}
function authorizedCompanyOptions(ids: string[], authorizedIds: string[]): string[] | undefined {
  const selection = companySelectionFromIds(ids);
  return selection.kind === 'selected' ? selection.ids.filter(id => authorizedIds.includes(id)) : undefined;
}
export function rememberCompanySelection(history: PayrollCompanySelectionHistory, before: string[], after: string[], authorizedIds: string[]): PayrollCompanySelectionHistory {
  const prior = authorizedCompanyOptions(before, authorizedIds), next = authorizedCompanyOptions(after, authorizedIds);
  if (!prior || !next || prior.length !== before.length || next.length !== after.length) return { past: [], future: [] };
  if (sameCompanyOptions(prior, next)) return history;
  return { past: [...history.past.slice(-19), [...prior]], future: [] };
}
export function replayCompanySelection(history: PayrollCompanySelectionHistory, current: string[], authorizedIds: string[], direction: 'undo' | 'redo'): { ids: string[]; history: PayrollCompanySelectionHistory } | undefined {
  const selected = authorizedCompanyOptions(current, authorizedIds);
  if (!selected) return undefined;
  const source = direction === 'undo' ? history.past : history.future;
  for (let index = source.length - 1; index >= 0; index--) {
    const candidate = authorizedCompanyOptions(source[index]!, authorizedIds);
    if (!candidate || sameCompanyOptions(candidate, selected)) continue;
    return { ids: [...candidate], history: direction === 'undo'
      ? { past: source.slice(0, index), future: [...history.future.slice(-19), [...selected]] }
      : { past: [...history.past.slice(-19), [...selected]], future: source.slice(0, index) } };
  }
  return undefined;
}
