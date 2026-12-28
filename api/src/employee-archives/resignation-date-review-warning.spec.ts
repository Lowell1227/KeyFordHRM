import { employeeArchiveView, employeeDataChangeView } from './employee-data-change-view';
import { archiveIssueStates } from './employee-archive-issues';
import { RESIGNATION_DATE_REVIEW_WARNING_ID } from './resignation-date-review-warning';

const marker = { id: RESIGNATION_DATE_REVIEW_WARNING_ID, field: 'employee.leaveDate', kind: 'review', message: '核实两个离职日期' };
const other = { id: 'other', field: 'employee.companyText', kind: 'review', message: '其他事项' };
const request = (lastWorkingDate: unknown, leaveDate: unknown) => ({
  id: 'fictional-request', userId: 'fictional-employee', sourceType: 'manual_employment_change',
  profileReviewStatus: 'pending', requestVersion: 1, recordStatus: 'submitted',
  proposedValue: { employee: { changeType: 'resignation', lastWorkingDate, leaveDate } },
  validationWarnings: ['原有时间交叠提示', marker, other],
});

describe('legacy resignation date review reminder', () => {
  it.each([
    ['2030-05-15', '2030-05-30'], ['2030-05-15', '2030-05-15'],
    ['2030-05-15T00:00:00.000Z', '2030-05-30T00:00:00.000Z'],
    [new Date('2030-05-15'), new Date('2030-05-30')], ['2032-02-29', '2032-03-01'],
  ])('hides only this reminder immediately for valid dates %s / %s', (last, leave) => {
    const stored = request(last, leave);
    expect(employeeDataChangeView(stored).validationWarnings).toEqual(['原有时间交叠提示', other]);
    expect(archiveIssueStates(stored, { employmentHistory: [], employeeContracts: [] }).map(s => s.issue.id)).toEqual(['other']);
    expect(stored.validationWarnings).toEqual(['原有时间交叠提示', marker, other]);
    expect(stored.profileReviewStatus).toBe('pending');
  });

  it.each([
    [null, '2030-05-30'], ['2030-05-15', null], ['', '2030-05-30'],
    ['2030-05-31', '2030-05-30'], ['2030-02-30', '2030-05-30'],
    ['2030-05-15', '2031-02-29'], ['2030-05-15T08:00:00Z', '2030-05-30'],
    ['2030/05/15', '2030-05-30'], ['0000-05-15', '2030-05-30'],
  ])('retains the reminder when dates fail validation %s / %s', (last, leave) => {
    const stored = request(last, leave);
    expect(employeeDataChangeView(stored).validationWarnings).toEqual(stored.validationWarnings);
    expect(archiveIssueStates(stored, { employmentHistory: [], employeeContracts: [] })).toHaveLength(2);
  });

  it('checks the current proposal, not formal employment dates or an older revision', () => {
    const stored = request('2030-05-15', '2030-05-30');
    const nested = employeeArchiveView({ latestResignationReview: stored, revisionHistory: [request(null, '2030-05-30')] });
    expect(nested.latestResignationReview.validationWarnings).not.toContainEqual(marker);
    expect(nested.revisionHistory[0].validationWarnings).toContainEqual(marker);
    expect(archiveIssueStates(stored, { leaveDate: null, employmentHistory: [], employeeContracts: [] })).toHaveLength(1);
    expect(employeeDataChangeView(request(null, '2030-05-30')).validationWarnings).toContainEqual(marker);
  });

  it('does not suppress other warnings, non-resignation requests, or change warning indexes', () => {
    const stored = request('2030-05-15', '2030-05-30');
    expect(archiveIssueStates(stored, null)[0].warningIndex).toBe(2);
    const otherSource = { ...stored, sourceType: 'roster_import' };
    expect(employeeDataChangeView(otherSource).validationWarnings).toContainEqual(marker);
    const otherType = { ...stored, proposedValue: { employee: { ...stored.proposedValue.employee, changeType: 'transfer' } } };
    expect(employeeDataChangeView(otherType).validationWarnings).toContainEqual(marker);
  });
});
