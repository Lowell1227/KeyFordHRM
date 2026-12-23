import { test, expect, type Page } from '@playwright/test';
import { emptyDeductionSettings } from '../payroll-deduction-form';

const subject = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const employee = { id: '33333333-3333-4333-8333-333333333333', name: '虚构员工甲', employeeNo: 'UX-A01' };
const base = `/payroll/`;
const query = `subjectId=${subject}&month=2037-01`;
const settings = emptyDeductionSettings();
settings.tax.ruleVersion = '虚构税表';
const profile = { id: 'profile-ui', subjectId: subject, employeeId: employee.id, employee, status: 'draft', version: 2, payDate: '2037-02-10', settings };
const version = { id: 'version-ui', version: 2, status: 'pending', gross: '100.00', issues: [], approvalPath: ['reviewer-ui', 'approver-ui'], approvalStep: 0, reviewerCount: 1, submittedById: 'editor-ui', lines: [], decisions: [], exports: [], netPayments: [], netSnapshot: null, payDate: null };
const batch = { id: 'batch-ui', subjectId: subject, month: '2037-01', payMonth: '2037-02', purpose: 'validation', status: 'pending', version: 9,
  versions: [version], actors: [{ id: 'reviewer-ui', name: '虚构复核人' }, { id: 'approver-ui', name: '虚构审批人' }], events: [] };

async function setup(page: Page, mode: 'editor' | 'reviewer' = 'editor') {
  const writes: string[] = [], directories: string[] = [];
  const startupFailures: Array<{kind:string;path?:string;message:string}> = [];
  page.on('pageerror', error => startupFailures.push({kind:'pageerror',message:error.message}));
  page.on('requestfailed', request => startupFailures.push({kind:'requestfailed',path:new URL(request.url()).pathname,message:request.failure()?.errorText ?? 'unknown'}));
  page.on('response', response => {
    if(response.status()>=400 && ['script','document','stylesheet'].includes(response.request().resourceType()))startupFailures.push({kind:'resource',path:new URL(response.url()).pathname,message:String(response.status())});
  });
  const capabilities = mode === 'reviewer' ? ['payroll_review'] : ['payroll_edit', 'attendance_edit'];
  const access = { enabled: true, subjects: [{ id: subject, name: '虚构公司甲', capabilities }, { id: other, name: '虚构公司乙', capabilities }] };
  await page.addInitScript(() => { localStorage.setItem('token', 'fictional-payroll-ui'); localStorage.setItem('expiresAt', String(Date.now() + 600000)); });
  await page.route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname.replace('/api/v1', '');
    if (request.method() !== 'GET') { writes.push(path); return route.abort(); }
    let data: unknown = [];
    if (path === '/auth/me') data = { id: mode === 'reviewer' ? 'reviewer-ui' : 'editor-ui', name: '虚构经办', sysRole: 'employee', status: 'active', hrCapabilities: [], businessCapabilities: {}, payrollAccess: access };
    if (path === '/notifications/unread-count') data = { count: 0 };
    if (path === '/payroll/access') data = access;
    if (path === '/payroll/employees' || path === '/payroll/operators') {
      directories.push(path);
      data = path.endsWith('employees') ? [employee] : [];
    }
    if (path === '/payroll/deduction-profiles') {
      if (url.searchParams.get('subjectId') === other) return route.fulfill({status:503,json:{code:503,message:'虚构公司乙读取失败'}});
      data = [profile];
    }
    if (path === '/payroll/batches') data = [batch, {...batch,id:'draft-ui',status:'draft',version:1,versions:[]}];
    if (path === '/payroll/batches/batch-ui') data = batch;
    if (path === '/payroll/readiness') data = {ready:false};
    if (path === '/payroll/attendance') data = [{id:'attendance-ui',version:1,status:'review',month:'2037-01',review:[],sealedAt:null,payload:{month:'2037-01',issues:[],days:Array.from({length:31},(_,i)=>({employeeId:employee.id,workDate:`2037-01-${String(i+1).padStart(2,'0')}`,units:'1',required:true,records:[],issues:[]}))}}];
    await route.fulfill({json:{code:0,data}});
  });
  return {writes,directories,startupFailures};
}

for (const viewport of [{width:1440,height:1000},{width:390,height:844}]) {
  test.describe(`${viewport.width}px payroll`, () => {
    test.use({viewport});
    test('failed company switch removes prior rows and actionable deductions', async ({page}) => {
      const state = await setup(page); await page.goto(`${base}deductions?${query}`);
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      try {
        await expect(list.getByText('虚构员工甲', {exact:false}).first()).toBeVisible();
      } catch(error) {
        await test.info().attach('deduction-initial-mount-diagnostics',{contentType:'application/json',body:JSON.stringify({path:new URL(page.url()).pathname,failures:state.startupFailures,document:await page.evaluate(()=>({readyState:document.readyState,appChildren:document.querySelector('#app')?.childElementCount ?? 0}))},null,2)});
        throw error;
      }
      await page.locator('.subject-select .el-select__wrapper').click();
      const option = page.getByRole('option',{name:'虚构公司乙',exact:true}); await expect(option).toBeVisible(); await option.click();
      await expect(page.getByText('虚构公司乙读取失败',{exact:true})).toBeVisible();
      await expect(list.getByText('虚构员工甲',{exact:false})).toHaveCount(0);
      await expect(page.getByRole('button',{name:'新增扣缴资料',exact:true})).toBeDisabled();
      expect(state.writes).toEqual([]);
    });
    test('batch lists use calculation version and honestly mark drafts', async ({page}) => {
      await setup(page); await page.goto(`${base}batches?${query}`);
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      await expect(list.getByText('2037-01 · V2',{exact:true})).toBeVisible();
      await expect(list.getByText('2037-01 · 尚未核算',{exact:true})).toBeVisible();
      await expect(list.getByText('2037-01 · V9',{exact:true})).toHaveCount(0);
    });
    test('review-only detail names the approved path without fetching directories', async ({page}) => {
      const state = await setup(page,'reviewer'); await page.goto(`${base}approvals/batch-ui?${query}`);
      const dialog = page.getByRole('dialog',{name:'工资批次',exact:true});
      await expect(dialog.getByRole('button',{name:'复核通过',exact:true})).toBeVisible();
      if(viewport.width<768)expect((await dialog.getByRole('button',{name:'复核通过',exact:true}).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(dialog.getByText('虚构复核人',{exact:true}).first()).toBeVisible();
      await dialog.getByRole('button',{name:'本版复核与审批记录'}).click();
      await expect(dialog.getByText('审批：虚构审批人',{exact:false})).toBeVisible();
      expect(state.directories).toEqual([]); expect(state.writes).toEqual([]);
    });
    test('attendance date filter resets pagination and preserves full-month count', async ({page}) => {
      await setup(page); await page.goto(`${base}attendance?${query}&view=summary`);
      await expect(page.getByText('筛选 31 / 31 人日 · 全月 0 项异常',{exact:true})).toBeVisible();
      await page.getByRole('button',{name:'下一页'}).click();
      const date = page.getByRole('combobox',{name:'考勤工作日'}); await date.fill('2037-01-02'); await date.press('Enter');
      await expect(page.getByText('筛选 1 / 31 人日 · 全月 0 项异常',{exact:true})).toBeVisible();
      const list = page.locator(viewport.width < 768 ? '.mobile-result-list' : '.desktop-result-table');
      await expect(list.getByText('2037-01-02',{exact:true})).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    });
  });
}
