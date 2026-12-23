import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertNoCrossSubjectPayroll } from './payroll-cross-subject-guard';

const subjectId = '10000000-0000-0000-0000-000000000001';
const employeeId = '20000000-0000-0000-0000-000000000001';
const batch = { subjectId, purpose: 'formal' };
const november = { employeeId, attributionMonth: '2026-11' };
const december = { employeeId, attributionMonth: '2026-12' };

function fixture(conflict = false) {
  const query = jest.fn(async (..._args: unknown[]) => conflict ? [{ conflict: true }] : []);
  return { query, tx: { $queryRaw: query } as unknown as Prisma.TransactionClient };
}

describe('formal cross-subject payroll guard', () => {
  it('checks each distinct frozen employee and attribution month, including additional months', async () => {
    const { query, tx } = fixture();
    await expect(assertNoCrossSubjectPayroll(tx, batch, 'formal', [november, november, december])).resolves.toBeUndefined();
    const [strings, serializedKeys, ...subjects] = query.mock.calls[0];
    expect(JSON.parse(serializedKeys as string)).toEqual([november, december]);
    expect(subjects).toEqual([subjectId, subjectId, subjectId]);
    const sql = (strings as string[]).join('');
    // All blocking facts use a frozen attribution key, not a whole payment/tax year.
    expect(sql.match(/JOIN (?:payroll_lines l|keys k) USING \(employee_id, attribution_month\)/g)).toHaveLength(3);
    expect(sql).not.toContain('tax_year');
    expect(sql).toContain("b.purpose = 'formal' AND b.subject_id <>");
    expect(sql).toContain("r.domain = 'formal' AND r.subject_id <>");
    expect(sql).toContain("o.domain = 'formal' AND o.subject_id <>");
  });

  it('checks actual settlement/payment and active reservation facts without blocking cancelled or voided unpaid versions', async () => {
    const { query, tx } = fixture();
    await assertNoCrossSubjectPayroll(tx, batch, 'formal', [november]);
    const sql = (query.mock.calls[0][0] as string[]).join('');
    expect(sql).toContain('JOIN payroll_settlements s ON s.line_id = l.id');
    expect(sql).toContain('FROM payroll_reservations r');
    expect(sql).toContain('JOIN payroll_net_reservations r');
    expect(sql).toContain('JOIN payroll_net_payments p');
    expect(sql).toContain('r.version_id = l.version_id AND r.employee_id = l.employee_id AND r.subject_id = l.subject_id');
    expect(sql).toContain('p.version_id = l.version_id AND p.employee_id = l.employee_id AND p.subject_id = l.subject_id');
    expect(sql).toContain('o.confirmed_at IS NOT NULL AND o.amount <> 0');
    expect(sql).not.toContain('v.status');
  });

  it('only returns a generic pending-verification conflict', async () => {
    const { tx } = fixture(true);
    await expect(assertNoCrossSubjectPayroll(tx, batch, 'formal', [november])).rejects.toEqual(
      new ConflictException('工资归属或历史发薪记录待核，请核对后再办理'),
    );
  });

  it.each(['trial', 'validation', 'reconciliation'])('does not inspect other subjects in %s', async purpose => {
    const { query, tx } = fixture(true);
    await assertNoCrossSubjectPayroll(tx, { ...batch, purpose }, purpose === 'reconciliation' ? 'formal' : 'validation', [november]);
    expect(query).not.toHaveBeenCalled();
  });
});
