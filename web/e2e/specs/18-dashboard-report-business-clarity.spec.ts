import { expect, test, type Page } from '@playwright/test';

function apiResponse<T>(data: T) {
  return { code: 0, message: 'ok', data };
}

const resultCycle = {
  id: 'result-cycle',
  name: '2026年第二季度',
  status: 'published',
  startDate: '2026-04-01',
  endDate: '2026-06-30',
};

const currentCycle = {
  ...resultCycle,
  id: 'current-cycle',
  name: '2026年第三季度',
  status: 'in_progress',
  startDate: '2026-07-01',
  endDate: '2026-09-30',
};

async function mockCycles(page: Page, items: typeof resultCycle[]) {
  await page.route('**/api/v1/cycles**', (route) => {
    const data = new URL(route.request().url()).pathname.endsWith('/cycles/mine')
      ? items
      : { total: items.length, page: 1, pageSize: 50, items };
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse(data)),
    });
  });
}

const emptyCapabilities = {
  canManageTeam: false,
  canReviewDepartment: false,
  canViewPerformanceApproval: false,
  canOperatePerformanceApproval: false,
  canHandleHrCycle: false,
  canHandleInterviews: false,
  canHandleProbationReviews: false,
  canHandleConfirmationApprovals: false,
  canViewReports: false,
  canManageObjectives: false,
  identities: [],
};

async function mockIdentity(
  page: Page,
  role: 'employee' | 'hr' | 'manager',
  businessCapabilities?: typeof emptyCapabilities,
) {
  const capabilities = businessCapabilities ?? {
    ...emptyCapabilities,
    canManageTeam: role === 'manager',
    canViewPerformanceCalibration: role === 'hr',
    canHandleInterviews: role === 'manager' || role === 'hr',
    canViewReports: role === 'manager' || role === 'hr',
    canManageObjectives: role === 'manager' || role === 'hr',
  };
  await page.addInitScript(() => {
    localStorage.setItem('token', 'business-clarity-token');
    localStorage.setItem('expiresAt', String(Date.now() + 60_000));
  });
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse(0)),
  }));
  await page.route('**/api/v1/tasks/mine**', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse({ total: 0, page: 1, pageSize: 20, items: [] })),
  }));
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse({
      id: `${role}-1`,
      name: role === 'hr' ? 'HR用户' : role === 'manager' ? '周主管' : '动态业务负责人',
      deptId: 'dept-1',
      deptName: '研发部',
      position: '产品经理',
      status: 'active',
      sysRole: role === 'manager' ? 'employee' : role,
      hrCapabilities: role === 'hr' ? ['performance_lifecycle_view', 'performance_global_manage', 'performance_publish', 'performance_calibration', 'cycle_plan_edit'] : [],
      isAssessorOnly: false,
      canViewAll: role === 'hr',
      businessCapabilities: capabilities,
    })),
  }));
}

function reportItem(index: number, scored = false) {
  return {
    taskId: `task-${index}`,
    employeeName: `员工${index}`,
    employeeNo: `E${String(index).padStart(3, '0')}`,
    deptName: '研发部',
    position: '工程师',
    totalScore: scored ? 90 : null,
    grade: scored ? 'A' : null,
    managerName: '周主管',
  };
}

const reportSummary = {
  stats: {
    total: 12,
    resulted: 1,
    pending: 11,
    qualified: 1,
    qualifiedRate: 1,
    grades: {
      A: { count: 1, ratio: 1 },
      B: { count: 0, ratio: 0 },
      C: { count: 0, ratio: 0 },
      D: { count: 0, ratio: 0 },
    },
  },
  items: Array.from({ length: 12 }, (_, index) => reportItem(index + 1, index === 0)),
};

async function mockReportShell(page: Page) {
  await mockCycles(page, [resultCycle]);
  await page.route('**/api/v1/departments**', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse([{ id: 'dept-1', name: '研发部', children: [] }])),
  }));
  await page.route('**/api/v1/reports/cycle/result-cycle/summary**', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify(apiResponse(reportSummary)),
  }));
}

test.describe('dashboard and reports business clarity', () => {
  test.use({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:5173' });

  test('公示摘要：后页公示、失败重试、零人和无公示分开', async ({ page }) => {
    await mockIdentity(page, 'manager');
    let failCycles = true;
    let failSummary = true;
    let empty = false;
    await page.route(/\/api\/v1\/cycles\?/, route => {
      if (failCycles) return route.fulfill({ status: 503 });
      const current = Number(new URL(route.request().url()).searchParams.get('page'));
      const items = current === 1
        ? Array.from({ length: 50 }, (_, i) => ({ ...currentCycle, id: 'cycle-' + i }))
        : [resultCycle];
      return route.fulfill({ json: apiResponse({ page: current, total: empty ? 50 : 51, items }) });
    });
    await page.route('**/reports/cycle/result-cycle/summary**', route => failSummary
      ? route.fulfill({ status: 503 })
      : route.fulfill({ json: apiResponse({ stats: { total: 0, resulted: 0, pending: 0, qualified: 0, qualifiedRate: 0, grades: {} }, items: [] }) }));
    await page.goto('/dashboard');
    const block = page.getByTestId('dashboard-result-summary');
    await expect(block).toBeVisible({ timeout: 15000 });
    await expect(block).toContainText('公示周期读取失败');
    await expect(block).not.toContainText('应参评');
    failCycles = false;
    await block.getByRole('button', { name: '重试' }).click();
    await expect(block).toContainText('公示结果读取失败');
    await expect(block).not.toContainText('应参评');
    await expect(block).toContainText(resultCycle.name);
    failSummary = false;
    await block.getByRole('button', { name: '重试' }).click();
    await expect(block).toContainText('应参评0人');
    await expect(block).not.toContainText('读取失败');
    empty = true;
    await page.reload();
    await expect(block).toContainText('暂无已公示周期');
    await expect(block).not.toContainText('应参评');
  });

  test('无报表权限时工作台不读取或显示公示摘要', async ({ page }) => {
    await mockIdentity(page, 'employee');
    const calls: string[] = [];
    page.on('request', request => {
      if (/\/reports\/cycle\//.test(request.url())) calls.push(request.method());
    });
    await page.goto('/dashboard');
    await expect(page.locator('.dashboard-work').first()).toBeVisible();
    await expect(page.getByTestId('dashboard-result-summary')).toHaveCount(0);
    expect(calls).toEqual([]);
  });

  test('报表：读取失败保留周期链接，原位重试后撤掉错误', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);
    let failed = true;
    await page.route('**/cycles?**', route => failed ? route.fulfill({ status: 503 }) : route.fallback());
    await page.goto('/reports?cycleId=result-cycle');
    await expect(page.getByText('考核周期读取失败')).toBeVisible();
    await expect(page).toHaveURL(/cycleId=result-cycle/);
    failed = false;
    await page.getByRole('button', { name: '重试' }).click();
    await expect(page.getByTestId('report-stats-total')).toContainText('12');
    await expect(page.getByText('考核周期读取失败')).toHaveCount(0);
    await page.route('**/reports/consecutive-d-warning', route => route.fulfill({ status: 503 }));
    await page.route('**/grade-list', route => route.fulfill({ json: apiResponse({ aList: [], cList: [], dList: [] }) }));
    await page.getByRole('tab', { name: '重点关注' }).click();
    await expect(page.getByText('跨周期关注名单读取失败')).toBeVisible();
    await expect(page.getByText('暂无连续低绩效关注人员')).toHaveCount(0);
    await page.route('**/reports/consecutive-d-warning', route => route.fulfill({ json: apiResponse([]) }));
    await page.getByRole('button', { name: '重试' }).click();
    await expect(page.getByText('暂无连续低绩效关注人员')).toBeVisible();
  });

  test('报表：较早周期的迟到结果不能替换新周期', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);
    await mockCycles(page, [resultCycle, currentCycle]);
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/reports/cycle/result-cycle/summary**', async route => {
      await hold;
      await route.fulfill({ json: apiResponse(reportSummary) });
    });
    await page.route('**/reports/cycle/current-cycle/summary**', route => route.fulfill({
      json: apiResponse({ ...reportSummary, stats: { ...reportSummary.stats, total: 19 } }),
    }));
    const earlier = page.waitForRequest('**/reports/cycle/result-cycle/summary**');
    await page.goto('/reports?cycleId=result-cycle');
    await earlier;
    await page.getByRole('tab', { name: '员工趋势' }).click();
    await page.getByTestId('report-cycle-select').locator('.el-select__wrapper').click();
    await page.getByRole('option', { name: currentCycle.name }).click();
    await page.getByRole('tab', { name: '结果概览' }).click();
    await expect(page.getByTestId('report-stats-total')).toContainText('19');
    const finished = page.waitForResponse('**/reports/cycle/result-cycle/summary**');
    release();
    await (await finished).finished();
    await page.getByRole('tab', { name: '结果概览' }).click();
    await expect(page.getByTestId('report-stats-total')).toContainText('19');
  });

  test('报表：切换部门时保留筛选入口，旧部门的失败不污染当前零人结果', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);
    await page.route('**/api/v1/departments**', route => route.fulfill({ json: apiResponse([
      { id: 'dept-a', name: '演练甲部', isActive: true }, { id: 'dept-b', name: '演练乙部', isActive: true },
    ]) }));
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/summary?deptId=dept-a', async route => {
      await hold;
      await route.fulfill({ status: 503 });
    });
    await page.route('**/summary?deptId=dept-b', route => route.fulfill({ json: apiResponse({
      stats: { total: 0, resulted: 0, pending: 0, qualified: 0, qualifiedRate: 0, grades: {} }, items: [],
    }) }));
    await page.goto('/reports?cycleId=result-cycle');
    await expect(page.getByTestId('report-stats-total')).toContainText('12');
    const filter = page.getByTestId('report-department-filter').locator('.el-select__wrapper');
    const choose = async (name: string) => {
      await filter.click();
      const node = page.getByRole('treeitem').filter({ hasText: name });
      await expect(node).toBeEnabled();
      await node.locator('.el-tree-node__content').click();
    };
    const earlier = page.waitForRequest('**/summary?deptId=dept-a');
    await choose('演练甲部');
    await earlier;
    await expect(filter).toBeVisible();
    await choose('演练乙部');
    await expect(page.getByTestId('report-insight')).toContainText('当前范围没有应参评人员');
    await expect(page.getByTestId('report-context')).toContainText('分析范围演练乙部');
    const finished = page.waitForResponse('**/summary?deptId=dept-a');
    release();
    await (await finished).finished();
    await expect(page.getByTestId('report-stats-total')).toContainText('0');
    await expect(page.getByText('结果概览读取失败')).toHaveCount(0);
  });

  test('报表：员工趋势只保留最后选中的人，撤权不能重试', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);
    await page.route('**/api/v1/users?**', route => route.fulfill({ json: apiResponse({
      items: ['甲', '乙', '丙'].map((name, i) => ({ id: String(i), name, employeeNo: 'E' + i })),
    }) }));
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/reports/employee/*/archive', async route => {
      const id = route.request().url().split('/').at(-2);
      if (id === '0') await hold;
      if (id === '2') return route.fulfill({ status: 403 });
      await route.fulfill({ json: apiResponse([{ cycleId: id, cycleName: id === '1' ? '乙的记录' : '甲的记录', totalScore: 90, grade: 'A' }]) });
    });
    await page.goto('/reports?cycleId=result-cycle');
    await page.getByRole('tab', { name: '员工趋势' }).click();
    const choose = async (name: string) => {
      const input = page.getByRole('tabpanel').getByRole('combobox');
      await input.focus();
      await input.fill(name);
      await page.getByRole('option', { name: new RegExp('^' + name) }).click();
    };
    const earlier = page.waitForRequest('**/employee/0/archive');
    await choose('甲');
    await earlier;
    await choose('乙');
    await expect(page.getByText('乙的记录').first()).toBeVisible();
    const finished = page.waitForResponse('**/employee/0/archive');
    release();
    await (await finished).finished();
    await page.getByRole('tab', { name: '员工趋势' }).click();
    await expect(page.getByText('乙的记录').first()).toBeVisible();
    const field = page.locator('.archive-search-card .el-select');
    await field.hover();
    await field.locator('.el-select__clear').click();
    await expect(page.getByText('搜索并选择员工后查看跨周期绩效')).toBeVisible();
    await expect(page.getByText('乙的记录')).toHaveCount(0);
    await choose('丙');
    await expect(page.getByText('无权查看员工趋势')).toBeVisible();
    await expect(page.getByText('乙的记录')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0);
  });

  test('report separates pending results and computes department average from scored people only', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);

    await page.goto('/reports');

    await expect(page.getByTestId('report-stats-total')).toContainText('12');
    await expect(page.getByTestId('report-stats-resulted')).toContainText('1');
    await expect(page.getByTestId('report-stats-pending')).toContainText('11');
    await expect(page.getByTestId('report-stats-qualified-rate')).toContainText('100.0%');
    await expect(page.getByTestId('report-department-table').getByRole('row').filter({ hasText: '研发部' })).toContainText('90.00');
    await expect(page.getByTestId('report-export')).toHaveText('导出本周期全量');
    await expect(page.getByRole('tab', { name: '结果概览' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '重点关注' })).toBeVisible();
  });

  test('HR dashboard shows a five-person result preview instead of the full roster', async ({ page }) => {
    await mockIdentity(page, 'hr');
    await mockReportShell(page);

    await page.goto('/dashboard');

    await expect(page.getByTestId('dashboard-quick-actions')).toContainText('周期与计划');
    await expect(page.getByTestId('dashboard-quick-actions')).toContainText('绩效校准');
    await expect(page.getByTestId('dashboard-quick-actions')).toContainText('结果公示');
    await expect(page.getByTestId('dashboard-quick-actions')).toContainText('申诉记录');
    await expect(page.getByTestId('dashboard-result-summary')).toContainText('应参评12人');
    await expect(page.getByTestId('dashboard-result-summary')).toContainText('已出结果1人');
    await expect(page.getByTestId('dashboard-result-summary')).toContainText('待出结果11人');
    await expect(page.getByTestId('dashboard-result-preview-row')).toHaveCount(5);
    await expect(page.getByRole('button', { name: '查看完整报表' })).toBeVisible();
  });

  test('manager plan with completed team tasks and zero pending offers a neutral list entry', async ({ page }) => {
    await mockIdentity(page, 'manager');
    await page.route('**/api/v1/tasks/mine**', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse({ total: 0, page: 1, pageSize: 20, items: [] })),
    }));
    await page.route('**/api/v1/tasks/team**', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse({
        total: 1,
        page: 1,
        pageSize: 1,
        items: [{
          id: 'completed-team-task', cycleId: currentCycle.id, cycleName: currentCycle.name,
          employeeId: 'team-employee', employeeName: '团队员工', employeeNo: 'E001',
          deptId: 'dept-1', deptName: '研发部', position: '工程师', avatarUrl: null,
          managerId: 'manager-1', status: 'dept_review', stageState: 'completed',
          isExempt: false, periodReview: null, totalScore: null, grade: null,
        }],
        counts: { all: 1, notStarted: 0, pending: 0, completed: 1, exempted: 0 },
        facets: { departments: [], employees: [] },
      })),
    }));
    await mockCycles(page, [currentCycle]);

    await page.goto('/dashboard');

    await expect(page.getByTestId('dashboard-cycle-entry')).toHaveCount(1);
    await expect(page.getByTestId('dashboard-cycle-entry')).toContainText(currentCycle.name);
    await expect(page.getByTestId('manager-goal-review-count')).toHaveText('0');
    await expect(page.getByTestId('manager-evaluation-count')).toHaveText('0');
    await expect(page.getByTestId('manager-goal-review-open')).toHaveText('查看全部');
    await expect(page.getByTestId('manager-evaluation-open')).toHaveText('查看全部');
    await expect(page.getByTestId('dashboard-cycle-entry').getByRole('button', { name: '处理', exact: true })).toHaveCount(0);
  });

  test('personal center keeps dynamic business duties out of stable account information', async ({ page }) => {
    await mockIdentity(page, 'employee', {
      ...emptyCapabilities,
      canManageTeam: true,
      canViewPerformanceApproval: true,
      canOperatePerformanceApproval: true,
      identities: [
        { type: 'performance_manager', label: '绩效直属上级', count: 1 },
        { type: 'performance_approver', label: '分管领导', count: 1 },
      ],
    });
    await page.route('**/api/v1/tasks/mine**', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse({ total: 0, page: 1, pageSize: 20, items: [] })),
    }));
    await page.route('**/api/v1/tasks/team**', (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(apiResponse({
        total: 0,
        page: 1,
        pageSize: 1,
        items: [],
        counts: { all: 0, notStarted: 0, pending: 0, completed: 0, exempted: 0 },
        facets: { departments: [], employees: [] },
      })),
    }));
    await mockCycles(page, []);

    await page.goto('/dashboard');

    await page.getByTestId('header-user-menu').click();
    const personalCenter = page.getByRole('menu');
    await expect(personalCenter).toContainText('动态业务负责人');
    await expect(personalCenter).toContainText('研发部 · 产品经理');
    await expect(personalCenter).toContainText('任职状态');
    await expect(personalCenter).toContainText('在职');
    await expect(personalCenter).toContainText('系统权限');
    await expect(personalCenter).toContainText('标准用户');
    await expect(personalCenter).not.toContainText('当前业务职责');
    await expect(personalCenter).not.toContainText('绩效直属上级');
    await expect(personalCenter).not.toContainText('分管领导');
    await page.getByTestId('header-user-menu').click();
    await expect(page.getByText('当前没有进行中的本人任务或团队任务。', { exact: true })).toBeVisible();
    await expect(page.getByTestId('dashboard-cycle-entry')).toHaveCount(0);
    await expect(page.getByTestId('dashboard-quick-actions')).toContainText('结果审批');
    await expect(page.getByTestId('dashboard-result-summary')).toHaveCount(0);
  });

  test('report keeps the business tabs usable on a phone-sized viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await mockIdentity(page, 'hr');
    await mockReportShell(page);

    await page.goto('/reports');

    await expect(page.getByRole('tab', { name: '结果概览' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '重点关注' })).toBeVisible();
    await expect(page.getByTestId('report-stats-pending')).toContainText('11');
    const pageOverflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(pageOverflows).toBe(false);
  });
});
