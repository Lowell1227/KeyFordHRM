import { isApprovalOnlySource, validPayrollApprovalPath } from './payroll-approval-mode';

describe('explicit frozen payroll approval mode', () => {
  const direct = { approvalPath: ['approver'], reviewerCount: 0, sources: { approvalMode: 'approval_only' } };
  it('allows an explicitly frozen independent direct approval but never upgrades an old zero-review snapshot', () => {
    expect(validPayrollApprovalPath(direct, 'editor')).toBe(true);
    expect(validPayrollApprovalPath({ ...direct, sources: {} }, 'editor')).toBe(false);
    expect(validPayrollApprovalPath({ ...direct, sources: { approvalMode: 'review_then_approval' } }, 'editor')).toBe(false);
    expect(validPayrollApprovalPath(direct, null)).toBe(false);
    expect(validPayrollApprovalPath({ approvalPath: ['reviewer', 'approver'], reviewerCount: 1, sources: {} }, 'editor')).toBe(true);
  });
  it.each([-1, 0.5, Number.NaN, 1])('rejects direct approval with reviewer count %s', reviewerCount => {
    expect(validPayrollApprovalPath({ ...direct, reviewerCount }, 'editor')).toBe(false);
  });
  it('requires a nonempty unique independent final path', () => {
    for (const approvalPath of [[], ['approver', 'approver'], ['editor'], ['']])
      expect(validPayrollApprovalPath({ ...direct, approvalPath }, 'editor')).toBe(false);
  });
  it('requires every frozen attribution month to explicitly use the direct mode', () => {
    expect(isApprovalOnlySource({ months: [{ month: '2026-10', sources: direct.sources }, { month: '2026-11', sources: direct.sources }] })).toBe(true);
    expect(isApprovalOnlySource({ months: [{ month: '2026-10', sources: direct.sources }, { month: '2026-11', sources: {} }] })).toBe(false);
    expect(isApprovalOnlySource({ months: [] })).toBe(false);
  });
});
