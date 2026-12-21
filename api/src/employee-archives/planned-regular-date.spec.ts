import { applyPlannedRegularDate, calculatePlannedRegularDate } from './planned-regular-date';

describe('planned regular date', () => {
  it.each([
    ['2027-01-31', 1, '2027-02-28'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2027-01-31', 0, '2027-01-31'],
    ['2037-02-31', 1, null],
    ['2027-01-31', null, null],
    [null, 3, null],
    ['2027-01-31', Number.MAX_SAFE_INTEGER, null],
  ])('calculates safely from %s and %s', (entryDate, probationMonths, expected) => {
    expect(calculatePlannedRegularDate({ entryDate, probationMonths })).toBe(expected);
  });

  it.each(['effectiveFrom', 'effectiveDate'])('recognizes automatic legacy dates calculated from %s', field => {
    const previous = { employee: { entryDate: '2026-12-17', [field]: '2026-12-18', probationMonths: 3, plannedRegularDate: '2027-03-18' } };
    const next = { employee: { ...previous.employee, entryDate: '2026-12-21' } };
    applyPlannedRegularDate(next, undefined, previous);
    expect(next).toMatchObject({ employee: { plannedRegularDate: '2027-03-21' }, draftMeta: { plannedRegularDateMode: 'auto' } });
  });

  it.each([
    ['2038-03-30', '2038-03-30', 'manual'],
    ['2038-03-17', '2038-03-21', 'auto'],
    ['2038-03-21', '2038-03-21', 'auto'],
  ])('recognizes a legacy edit of the date to %s', (plannedRegularDate, expected, mode) => {
    const previous = { employee: { entryDate: '2037-12-17', probationMonths: 3, plannedRegularDate: '2038-03-17' },
      draftMeta: { plannedRegularDateMode: 'auto' } };
    const next = { employee: { ...previous.employee, entryDate: '2037-12-21', plannedRegularDate } };
    applyPlannedRegularDate(next, undefined, previous);
    expect(next).toMatchObject({ employee: { plannedRegularDate: expected }, draftMeta: { plannedRegularDateMode: mode } });
  });

  it('retains a historical value with no mode, and does not generate an empty historical date', () => {
    for (const date of ['2027-02-11', null]) {
      const historical = { employee: { entryDate: '2026-11-10', probationMonths: 3, plannedRegularDate: date } };
      applyPlannedRegularDate(historical, undefined, undefined, true);
      expect(historical).toMatchObject({ employee: { plannedRegularDate: date }, draftMeta: { plannedRegularDateMode: 'manual' } });
    }
  });
});
