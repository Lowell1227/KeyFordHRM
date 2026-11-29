import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

test('the local fictional role picker opens the exact October subject for every available role', async ({ page }, info) => {
  const fixture = JSON.parse(readFileSync(process.env.HRM_PAYROLL_OCTOBER_FIXTURE!, 'utf8'));
  expect(fixture.fictional).toBe(true);
  for (const role of ['工资经办', '资料主管', '工资复核', '最终签收']) {
    await page.goto('/__october');
    await page.getByRole('button', { name: role, exact: true }).click();
    await expect(page).toHaveURL(/\/payroll\/monthly/);
    expect(new URL(page.url()).searchParams.get('subjectId')).toBe(fixture.subjectId);
    expect(new URL(page.url()).searchParams.get('month')).toBe('2026-10');
    await expect(page.getByTestId('monthly-steps')).toBeVisible();
    if (role === '工资经办') {
      await expect(page.getByTestId('monthly-roster')).toBeVisible();
      await expect(page.getByTestId('monthly-next').getByRole('button')).toHaveText('核对历史实付');
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
      await page.screenshot({ path: info.outputPath(`october-first-view-${info.project.name}.png`), fullPage: true, animations: 'disabled' });
    } else await expect(page.getByTestId('monthly-roster')).toHaveCount(0);
  }
});
