const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript, compileTemplate } = require('@vue/compiler-sfc');
const root = path.resolve(__dirname, '../src');
function load(relative, dependencies = {}) {
  const filename = path.join(root, relative), loaded = new Module(filename, module); loaded.paths = module.paths;
  loaded.require = id => {
    if (id in dependencies) return dependencies[id];
    if (id.endsWith('.vue')) return {};
    if (id.startsWith('@/')) return load(id.slice(2) + '.ts', dependencies);
    if (id.startsWith('.')) return load(path.relative(root, path.resolve(path.dirname(filename), id + '.ts')), dependencies);
    return require(id);
  };
  let source = fs.readFileSync(filename, 'utf8');
  if (filename.endsWith('.vue')) { const { descriptor } = parse(source), script = compileScript(descriptor, { id: filename });
    assert.deepEqual(compileTemplate({ source: descriptor.template.content, filename, id: filename, compilerOptions: { bindingMetadata: script.bindings } }).errors, []); source = script.content; }
  loaded._compile(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
  return loaded.exports;
}

test('resume intake entry is editor-only and does not widen talent or demand-review permissions', () => {
  const { routes } = load('router/routes.ts');
  const { canAccessRoute } = load('router/navigation.ts');
  const intake = routes.find(route => route.name === 'RecruitmentIntakes');
  assert.equal(intake?.path, '/recruitment/intakes');
  for (const hrCapabilities of [['recruitment_view'], ['talent_hiring_confirm'], ['recruitment_demand_review'], []]) {
    assert.equal(canAccessRoute(intake, { sysRole: 'employee', hrCapabilities }), false);
  }
  assert.equal(canAccessRoute(intake, { sysRole: 'employee', hrCapabilities: ['recruitment_edit'] }), true);
  assert.equal(canAccessRoute(intake, { sysRole: 'hr_user', hrCapabilities: ['employee_archive_edit'] }), true);
  assert.equal(canAccessRoute(intake, { sysRole: 'hr', isAssessorOnly: true }), false);
});

test('completed intake links use only returned candidate and application IDs', () => {
  const { intakeResultTarget } = load('views/recruitment/intake-presentation.ts');
  assert.deepEqual(intakeResultTarget({ candidateId: 'candidate-a', applicationId: 'application-b' }), { path: '/talents', query: { candidateId: 'candidate-a', applicationId: 'application-b' } });
  assert.deepEqual(intakeResultTarget({ candidateId: 'candidate-a', applicationId: null }), { path: '/talents', query: { candidateId: 'candidate-a' } });
  assert.equal(intakeResultTarget({ applicationId: 'untrusted' }), null);
});

test('list presentation separates received and registered times, identified names, materials and business actions', () => {
  const { intakeListName, intakeListTime, intakeListMaterial, intakeListParse, intakeListState, intakeListAction } = load('views/recruitment/intake-presentation.ts');
  const row={state:'pending_review',transport:'email',createdAt:'2037-01-05T10:00:00Z',mail:{receivedAt:'2037-01-02T23:04:59Z',subject:'Fictional subject',bodyText:'Fictional resume'},files:[],issues:[],candidateDraft:null,parseStatus:'succeeded',parseResult:{fields:{name:'Fictional identified',yearsOfExperience:0,unknown:'ignore'}}};
  assert.deepEqual(intakeListName(row),{text:'Fictional identified',identified:true});
  assert.deepEqual(intakeListTime(row),{label:'收件时间',text:'2037-01-03 07:04'});
  assert.deepEqual(intakeListTime({...row,transport:'manual'}),{label:'登记时间',text:'2037-01-05 18:00'});
  assert.equal(intakeListMaterial(row),'仅正文');assert.equal(intakeListMaterial({...row,files:[{},{}]}),'附件 2 份');
  assert.equal(intakeListMaterial({...row,issues:['link_only']}),'缺少简历材料');
  for(const issue of ['unsupported_attachment','file_too_large','body_too_large']){
    const quarantined={...row,state:'needs_material',parseStatus:'failed',issues:[issue]};
    assert.equal(intakeListMaterial(quarantined),{unsupported_attachment:'附件格式不支持，未收取',file_too_large:'邮件材料超出接收限制',body_too_large:'缺少简历材料'}[issue]);assert.equal(intakeListAction(quarantined),'补充资料');
    assert.equal(intakeListMaterial({...quarantined,files:[{}]}),'附件 1 份');
  }
  assert.equal(intakeListParse(row),'已识别 2 项');assert.equal(intakeListParse({...row,parseStatus:'failed'}),'解析未完成');
  assert.equal(intakeListAction({...row,state:'needs_material',parseStatus:'failed'}),'核对入库');
  assert.equal(intakeListAction({...row,state:'needs_material',mail:null}),'补充资料');
  assert.deepEqual(intakeListState({...row,state:'closed',associatedToId:'original'}),{label:'已关联',type:'info'});
  assert.equal(intakeListAction({...row,state:'closed',associatedToId:'original'}),'查看原收件');
  assert.equal(intakeListAction({...row,state:'completed',candidateId:'person'}),'查看人才');
  assert.equal(intakeListAction({...row,state:'completed',candidateId:'person',applicationId:'application'}),'查看应聘');
  assert.equal(intakeListAction({...row,state:'awaiting_resume'}),'补充简历');
  assert.deepEqual(intakeListName({...row,candidateDraft:{name:'Fictional verified'}}),{text:'Fictional verified',identified:false});
  assert.deepEqual(intakeListName({...row,parseStatus:'failed'}),{text:'Fictional subject',identified:false});
});

test('resume suggestions never overwrite manual fields without selecting that exact field', () => {
  const { applyIntakeSuggestions } = load('views/recruitment/intake-presentation.ts');
  const draft = { name: 'Fictional manual name', phone: '', yearsOfExperience: 0 };
  const suggested = { name: 'Fictional parser name', phone: 'fictional-phone', yearsOfExperience: 3, userId: 'must-not-link' };
  assert.deepEqual(applyIntakeSuggestions(draft, suggested, ['phone', 'userId']), { ...draft, phone: 'fictional-phone' });
  assert.equal(draft.phone, '');
});

test('identified intake fields fill blanks, retaining manual values, zero experience and salary yuan', () => {
  const { fillEmptyIntakeSuggestions } = load('views/recruitment/intake-presentation.ts');
  const draft = { name: 'Manual', phone: '', yearsOfExperience: 0, expectSalaryMinYuan: 18000 };
  assert.deepEqual(fillEmptyIntakeSuggestions(draft, { name: 'Parsed', phone: '19900000081', yearsOfExperience: 3, expectSalaryMin: 20, expectSalaryMax: 25, userId: 'not-a-field' }),
    { ...draft, phone: '19900000081', expectSalaryMaxYuan: 25000 });
  assert.equal(draft.phone, '');
  assert.deepEqual(fillEmptyIntakeSuggestions({ birthYear: 1990 }, { birthYear: 2000, birthMonth: 2 }), { birthYear: 1990 });
  assert.deepEqual(fillEmptyIntakeSuggestions({ birthMonth: 3 }, { birthYear: 1990, birthMonth: 8 }), { birthMonth: 3 });
});

test('external posting links permit HTTPS only without credentials and never infer identity from a name', () => {
  const { safePostingUrl } = load('views/recruitment/intake-presentation.ts');
  assert.equal(safePostingUrl('https://jobs.example.test/fictional-job?id=1'), 'https://jobs.example.test/fictional-job?id=1');
  for (const value of ['javascript:alert(1)', 'http://jobs.example.test/job', 'https://u:p@jobs.example.test/job', 'not a link']) assert.equal(safePostingUrl(value), '');
});

test('intake and posting APIs keep revisions and explicit idempotency bodies, without fake mail ingestion', async () => {
  const calls = [], http = Object.fromEntries(['get', 'post', 'patch'].map(method => [method, async (...args) => { calls.push({ method, args }); return {}; }]));
  const api = load('api/recruitment-intakes.api.ts', { './http': { __esModule: true, default: http } }).recruitmentIntakesApi;
  const body = { requestId: '11111111-1111-4111-8111-111111111111', expectedRevision: 3, mode: 'candidate_only', existingCandidateId: 'candidate-a' };
  await api.confirm('intake/a', body); assert.deepEqual(calls[0].args[1], body);
  assert.equal(calls[0].args[0], '/recruitment-intakes/intake%2Fa/confirm');
  await api.list({ state: 'awaiting_resume', page: 2, pageSize: 10, ownerId: 'owner-a', sourceChannel: 'job_site', keyword: 'Fictional job' });
  assert.equal(calls[1].args[1].params.ownerId, 'owner-a');
  assert.equal(Object.keys(api).some(key => /ingest|fixture|fake/i.test(key)), false);
  const postings = load('api/recruitment-postings.api.ts', { './http': { __esModule: true, default: http } }).recruitmentPostingsApi;
  await postings.update('posting/a', { expectedRevision: 4, demandId: 'demand-b', reason: 'Fictional reviewed remapping' });
  assert.equal(calls[2].args[0], '/recruitment-postings/posting%2Fa'); assert.equal(calls[2].args[1].expectedRevision, 4);
});

const flush = () => new Promise(resolve => setImmediate(resolve));
function intake(extra = {}) { return { id: 'intake-a', revision: 3, state: 'pending_review', transport: 'manual', sourceChannel: 'job_site', ownerId: 'editor-a', postingId: null, demandId: null, positionName: 'Fictional engineer', sourceNotes: 'Fictional permitted source', nextFollowUpAt: null, candidateDraft: { name: 'Fictional applicant', phone: '13800000000', sourceChannel: 'job_site' }, applicationDraft: { deptId: 'dept-a', positionName: 'Fictional engineer', ownerId: 'editor-a' }, parseStatus: 'idle', parseResult: null, parseMessage: null, issues: [], files: [], candidateId: null, applicationId: null, mail: null, associatedFromIds: [], ...extra }; }
function workflow(t, options = {}) {
  const calls = [], confirmations = [], canEdit = vue.ref(options.editable !== false), auth = vue.reactive({ user: { id: 'editor-a' } });
  const api = { detail: async () => intake(), create: async body => { calls.push(['create', body]); return intake(); }, update: async (id, body) => { calls.push(['update', id, body]); return intake({ revision: 4 }); },
    confirm: async (id, body) => { calls.push(['confirm', id, body]); return intake({ state: 'completed', candidateId: 'candidate-a', applicationId: body.mode === 'candidate_application' ? 'app-b' : null, revision: 4 }); },
    parse: async () => intake({ revision: 4, parseStatus: 'succeeded', parseResult: { fields: { name: 'Fictional suggested name' }, reviewItems: [], source: { fileName: 'fictional.pdf' } } }),
    close: async () => intake({ state: 'closed' }), associate: async () => intake(), upload: async () => intake(), ...options.api };
  const module = load('views/recruitment/useRecruitmentIntake.ts', {
    '@/api/recruitment-intakes.api': { recruitmentIntakesApi: api },
    '@/api/talent-pool.api': { talentPoolApi: { checkPhone: options.checkPhone || (async () => options.phoneResult || { exists: false }), detail: async id => ({ id, name: 'Fictional existing profile', followUps: [], ...options.existingProfile }) } },
    '@/api/talent-recruitment.api': { talentRecruitmentApi: { applications: async () => options.existingApplications || [] } },
    '@/api/upload.api': { uploadApi: {} },
    '@/utils/image-compress': { isImageFile: file => /\.(png|jpe?g)$/i.test(file.name), compressImage: async file => file },
    '@/stores/auth.store': { useAuthStore: () => auth },
    '@/views/talent/useTalentPermissions': { useTalentPermissions: () => ({ canEdit }) },
    'element-plus': { ElMessageBox: { confirm: async (...args) => { confirmations.push(args); await options.onConfirmation?.(); return true; } } },
  });
  const scope = vue.effectScope(); const state = scope.run(() => module.useRecruitmentIntake()); t.after(() => scope.stop());
  return { state, calls, canEdit, auth, confirmations };
}

test('deleted receipts stay read-only and do not fill suggestions until explicitly restored', async t => {
  const f=workflow(t,{api:{detail:async()=>intake({deletedAt:'2037-01-01T00:00:00Z',candidateDraft:{},parseStatus:'succeeded',parseResult:{fields:{name:'Fictional recognized'}}})}});
  await f.state.open('intake-a');assert.equal(f.state.editable.value,false);assert.equal(f.state.draft.value.name,undefined);
  await f.state.save();await f.state.confirm('candidate_only');assert.equal(f.calls.length,0);
});

test('a phone check error belongs only to the checked number; confirmation retries before writing', async t => {
  const checked = [];
  let rejectFirst;
  const f = workflow(t, { checkPhone: async value => {
    checked.push(value);
    if (checked.length === 1) return new Promise((_, reject) => { rejectFirst = reject; });
    if (checked.length === 2) throw new Error('temporarily unavailable');
    return { exists: false };
  } });
  await f.state.open('intake-a');
  assert.equal(f.state.phoneCheckError.value, '');
  const old = f.state.checkPhone();
  f.state.draft.value.phone = '1';
  rejectFirst(new Error('late failure')); await old; await f.state.checkPhone();
  assert.equal(f.state.phoneCheckError.value, '');
  assert.equal(checked.length, 1);
  f.state.draft.value.phone = '13800000001';
  await f.state.confirm('candidate_only');
  assert.match(f.state.phoneCheckError.value, /核对失败/);
  assert.equal(f.calls.length, 0);
  await f.state.checkPhone();
  assert.equal(f.state.phoneCheckError.value, '');
  await f.state.confirm('candidate_only');
  assert.deepEqual(checked, ['13800000000', '13800000001', '13800000001']);
  assert.equal(f.calls.filter(([action]) => action === 'confirm').length, 1);
});

test('phone duplicates require explicit reuse and never send candidate overwrite fields', async t => {
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a', name: 'Fictional existing', statusLabel: '初步了解' } } });
  await f.state.open('intake-a'); await f.state.checkPhone();
  await f.state.confirm('candidate_only'); assert.equal(f.calls.length, 0);
  assert.match(f.state.error.value, /复用/); f.state.reuseExisting.value = true;
  await f.state.confirm('candidate_only');
  assert.equal(f.calls[0][2].existingCandidateId, 'existing-a'); assert.equal('candidate' in f.calls[0][2], false); assert.equal('application' in f.calls[0][2], false);
});

test('candidate-only and application modes are explicit and application requires department/job', async t => {
  const f = workflow(t); await f.state.open('intake-a'); await f.state.checkPhone(); await f.state.confirm('candidate_application');
  assert.equal(f.calls[0][2].mode, 'candidate_application'); assert.equal(f.calls[0][2].application.positionName, 'Fictional engineer');
  const g = workflow(t); await g.state.open('intake-a'); g.state.application.positionName = ''; await g.state.confirm('candidate_application'); assert.equal(g.calls.length, 0);
});

test('first manual upload safely creates a draft and uploads without asking HR to save or confirming intake', async t => {
  const uploads = [], f = workflow(t, { api: { upload: async (id, revision, file) => { uploads.push({ id, revision, name: file.name }); return intake({ revision: 4 }); } } });
  f.state.start('pending_review');
  await f.state.upload(new File(['%PDF-1.4 fictional'], 'fictional.pdf', { type: 'application/pdf' }));
  assert.equal(f.calls[0][0], 'create'); assert.equal(f.calls[0][1].candidateDraft.name, undefined);
  assert.deepEqual(uploads, [{ id: 'intake-a', revision: 3, name: 'fictional.pdf' }]);
  assert.equal(f.calls.some(call => call[0] === 'confirm'), false);
  assert.equal(f.state.current.value.state, 'pending_review');
});

test('an unconfirmed draft save never continues to file upload or opens another intake', async t => {
  let uploads = 0;
  const f = workflow(t, { api: { create: async () => { throw { response: { status: 503 } }; }, upload: async () => { uploads++; return intake(); } } });
  f.state.start('pending_review');
  await f.state.upload(new File(['%PDF-1.4 fictional'], 'fictional.pdf', { type: 'application/pdf' }));
  assert.equal(uploads, 0); assert.equal(f.state.unknown.value, true); assert.ok(f.state.createIntent.value);
});

for (const action of ['keep', 'replace']) test(`intake carries ${action} for the existing pending follow-up without fabricating a communication`, async t => {
  const originalTime = '2037-01-11T02:30:00.000Z';
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a' } },
    api: { detail: async () => intake({ nextFollowUpAt: originalTime }) },
    existingProfile: { followUps: [{ id: 'existing-plan', planStatus: 'pending', nextFollowUpAt: '2037-01-10T00:00:00.000Z' }] } });
  await f.state.open('intake-a'); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  assert.equal(f.state.followUpPlanAction.value, 'keep'); f.state.followUpPlanAction.value = action;
  await f.state.confirm('candidate_only');
  const body = f.calls.find(call => call[0] === 'confirm')[2];
  assert.equal(body.followUpPlanAction, action);
  assert.equal(body.expectedFollowUpPlanId, action === 'replace' ? 'existing-plan' : undefined);
  assert.equal(f.state.form.nextFollowUpAt, originalTime);
});

test('a single linked intake arrangement is explicitly carried when the primary intake has no date', async t => {
  const time = '2037-01-11T02:30:00.000Z', f = workflow(t, { api: { detail: async () => intake({ followUpSources: [{ intakeId: 'linked-a', nextFollowUpAt: time, primary: false }] }) } });
  await f.state.open('intake-a');
  assert.equal(f.state.selectedFollowUpSource.value.intakeId, 'linked-a'); await f.state.confirm('candidate_only');
  const body = f.calls.find(call => call[0] === 'confirm')[2];
  assert.equal(body.followUpSourceIntakeId, 'linked-a'); assert.equal(body.expectedFollowUpSourceAt, time);
  assert.equal(f.state.form.nextFollowUpAt, '');
});

test('multiple linked arrangements require a choice instead of silently taking the earliest or latest', async t => {
  const f = workflow(t, { api: { detail: async () => intake({ followUpSources: [
    { intakeId: 'linked-a', nextFollowUpAt: '2037-01-11T02:30:00.000Z', primary: false },
    { intakeId: 'linked-b', nextFollowUpAt: '2037-01-12T04:30:00.000Z', primary: false },
  ] }) } });
  await f.state.open('intake-a'); await f.state.confirm('candidate_only');
  assert.equal(f.calls.length, 0); assert.match(f.state.followUpSourceError.value, /选择/);
  f.state.followUpSourceIntakeId.value = 'linked-b'; await f.state.confirm('candidate_only');
  const body = f.calls.find(call => call[0] === 'confirm')[2]; assert.equal(body.followUpSourceIntakeId, 'linked-b'); assert.equal(body.expectedFollowUpSourceAt, '2037-01-12T04:30:00.000Z');
});

test('intake application confirmation explicitly carries its reviewed intent and source', async t => {
  const f = workflow(t, { api: { detail: async () => intake({ demandId: 'reviewed-demand' }) } });
  await f.state.open('intake-a'); await f.state.confirm('candidate_application');
  assert.equal(f.calls[0][2].application.intentDemandId, 'reviewed-demand');
  assert.equal(f.calls[0][2].application.sourceChannel, 'job_site');
  const g = workflow(t); await g.state.open('intake-a'); await g.state.confirm('candidate_application');
  assert.equal(g.calls[0][2].application.intentDemandId, null);
});

test('reusing a same-job application cannot silently move its existing intent', async t => {
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a' } },
    api: { detail: async () => intake({ demandId: 'new-demand' }) },
    existingApplications: [{ id: 'existing-app', candidateId: 'existing-a', positionName: 'Fictional engineer', deptId: 'dept-a', intentDemandId: 'old-demand', sourceChannel: 'referral' }] });
  await f.state.open('intake-a'); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  f.state.existingApplicationId.value = 'existing-app'; await f.state.confirm('candidate_application');
  assert.equal(f.calls.length, 0); assert.match(f.state.error.value, /意向|来源/);
  assert.equal(f.state.form.demandId, 'new-demand'); assert.equal(f.state.existingApplicationId.value, 'existing-app');
});

test('first intent binding in an existing application is explicit, versioned and preserves its source', async t => {
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a' } },
    api: { detail: async () => intake({ demandId: 'reviewed-demand' }) },
    existingApplications: [{ id: 'existing-app', revision: 7, candidateId: 'existing-a', positionName: 'Fictional engineer', deptId: 'dept-a', intentDemandId: null, sourceChannel: 'referral' }] });
  await f.state.open('intake-a'); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  f.state.existingApplicationId.value = 'existing-app'; await f.state.confirm('candidate_application');
  assert.equal(f.confirmations.length, 1); assert.equal(f.calls[0][2].expectedExistingApplicationRevision, 7);
  assert.equal(f.calls[0][2].application.intentDemandId, 'reviewed-demand');
  assert.equal(f.state.existingApplications.value[0].sourceChannel, 'referral');
});

test('a newly created revision zero application can be explicitly reused and assigned its first intent', async t => {
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a' } },
    api: { detail: async () => intake({ demandId: 'reviewed-demand' }) },
    existingApplications: [{ id: 'existing-app', revision: 0, candidateId: 'existing-a', positionName: 'Fictional engineer', deptId: 'dept-a', intentDemandId: null, sourceChannel: 'referral' }] });
  await f.state.open('intake-a'); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  f.state.existingApplicationId.value = 'existing-app'; await f.state.confirm('candidate_application');
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0][2].expectedExistingApplicationRevision, 0);
  assert.equal(f.calls[0][2].application.intentDemandId, 'reviewed-demand');
});

test('one explicit confirm saves a changed checked draft first and confirms with the returned revision', async t => {
  const f = workflow(t); await f.state.open('intake-a'); f.state.draft.value.name = 'Fictional corrected applicant';
  await f.state.confirm('candidate_only');
  assert.equal(f.calls[0][0], 'update'); assert.equal(f.calls[1][0], 'confirm'); assert.equal(f.calls[1][2].expectedRevision, 4);
  assert.equal(f.calls[1][2].candidate.name, 'Fictional corrected applicant');
});

test('first receipt validates before creating and concurrent clicks create one receipt and one job application', async t => {
  const f = workflow(t);
  f.state.start('pending_review');
  await f.state.confirm('candidate_application');
  assert.equal(f.calls.length, 0);
  assert.ok(f.state.fieldErrors.value.name && f.state.fieldErrors.value.phone && f.state.fieldErrors.value.sourceChannel);
  Object.assign(f.state.draft.value, { name: 'Fictional applicant', phone: '13800000000' });
  Object.assign(f.state.form, { sourceChannel: 'referral', demandId: 'demand-a' });
  Object.assign(f.state.application, { deptId: 'dept-a', positionName: 'Fictional designer' });
  await Promise.all([f.state.confirm('candidate_application'), f.state.confirm('candidate_application')]);
  assert.deepEqual(f.calls.map(call => call[0]), ['create', 'confirm']);
  assert.equal(f.calls[1][1], 'intake-a');
  assert.equal(f.calls[1][2].application.intentDemandId, 'demand-a');
});

test('a repaired needs-material receipt can be filed directly and an interrupted confirmation reuses its request', async t => {
  const requests = [];
  const f = workflow(t, { api: { detail: async () => intake({ state: 'needs_material' }),
    confirm: async (id, payload) => {
      requests.push([id, structuredClone(payload)]);
      if (requests.length === 1) throw new Error('lost response');
      return intake({ state: 'completed', candidateId: 'candidate-a' });
    } } });
  await f.state.open('intake-a');
  await f.state.confirm('candidate_only');
  assert.equal(f.state.unknown.value, true);
  assert.equal(f.calls[0][0], 'update');
  assert.equal(f.calls[0][2].state, 'pending_review');
  await f.state.confirm('candidate_only');
  assert.deepEqual(requests[1], requests[0]);
  assert.equal(requests[1][1].application, undefined);
  assert.equal(f.state.current.value.state, 'completed');
});

for (const status of [409, 503]) test(`confirm never proceeds after the preceding draft save returns ${status}`, async t => {
  let confirms = 0; const f = workflow(t, { api: { update: async () => { throw { response: { status } }; }, confirm: async () => { confirms++; return intake(); } } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Keep the corrected applicant'; await f.state.confirm('candidate_only');
  assert.equal(confirms, 0); assert.equal(f.state.draft.value.name, 'Keep the corrected applicant');
});

test('lost confirmation result retries the exact body and request ID without changing mode', async t => {
  const requests = [], f = workflow(t, { api: { confirm: async (id, body) => { requests.push(structuredClone(body)); if (requests.length === 1) throw new Error('lost receipt'); return intake({ state: 'completed', candidateId: 'candidate-a' }); } } });
  await f.state.open('intake-a'); await f.state.checkPhone(); await f.state.confirm('candidate_only');
  assert.equal(f.state.unknown.value, true); await f.state.confirm('candidate_application');
  assert.equal(requests.length, 1); await f.state.confirm('candidate_only'); assert.deepEqual(requests[1], requests[0]);
});

test('explicit same-job existing application reuse sends its ID and reviewed job context', async t => {
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a', name: 'Fictional existing' } },
    existingApplications: [{ id: 'existing-app', revision: 3, candidateId: 'existing-a', positionName: 'Fictional engineer', deptId: 'dept-a', sourceChannel: 'job_site' }] });
  await f.state.open('intake-a'); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  f.state.existingApplicationId.value = 'existing-app'; await f.state.confirm('candidate_application');
  assert.equal(f.calls[0][2].existingApplicationId, 'existing-app'); assert.equal(f.calls[0][2].application.positionName, 'Fictional engineer');
  assert.equal(f.state.existingProfile.value.id, 'existing-a');
});

test('mail association switches the form to the original waiting context and clears old identity choices', async t => {
  const source = intake({ transport: 'email', positionName: null, demandId: null, sourceNotes: 'Fictional incoming mail' });
  const target = intake({ id: 'waiting-b', revision: 8, ownerId: 'original-owner', demandId: 'original-demand',
    positionName: 'Original intended job', sourceNotes: 'Original permitted source and follow-up', nextFollowUpAt: '2037-01-11T02:00:00.000Z',
    candidateDraft: { name: 'Original waiting applicant', phone: source.candidateDraft.phone, sourceChannel: 'job_site' },
    applicationDraft: { deptId: 'original-dept', positionName: 'Original intended job', ownerId: 'original-owner' }, associatedFromIds: [source.id] });
  const f = workflow(t, { phoneResult: { exists: true, candidate: { id: 'existing-a', name: 'Fictional existing' } }, api: {
    detail: async () => source,
    associate: async (id, body) => {
      assert.equal(id, source.id); assert.equal(body.expectedRevision, source.revision);
      assert.equal(body.targetIntakeId, target.id); assert.equal(body.expectedTargetRevision, 7); return target;
    },
  } });
  await f.state.open(source.id); await f.state.checkPhone(); f.state.reuseExisting.value = true; await flush();
  f.state.chosenSuggestions.value = ['name'];
  await f.state.associate({ ...target, revision: 7, state: 'awaiting_resume' });
  assert.equal(f.state.current.value.id, target.id); assert.equal(f.state.revision.value, 8);
  assert.equal(f.state.form.positionName, target.positionName); assert.equal(f.state.form.demandId, target.demandId);
  assert.equal(f.state.form.sourceNotes, target.sourceNotes); assert.equal(f.state.form.nextFollowUpAt, target.nextFollowUpAt);
  assert.equal(f.state.form.ownerId, target.ownerId); assert.equal(f.state.draft.value.name, target.candidateDraft.name);
  assert.equal(f.state.application.deptId, 'original-dept'); assert.equal(f.state.application.ownerId, target.ownerId);
  assert.equal(f.state.phone.value, null); assert.equal(f.state.reuseExisting.value, false);
  assert.equal(f.state.existingProfile.value, null); assert.deepEqual(f.state.chosenSuggestions.value, []);
  assert.equal(f.state.dirty.value, false);
});

test('409 preserves draft and revision until a separate explicit reconfirmation', async t => {
  let writes = 0;
  const f = workflow(t, { api: { update: async () => { writes++; throw { response: { status: 409 } }; } } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Fictional manual correction';
  await f.state.save(); await f.state.refresh(); await f.state.save();
  assert.equal(writes, 1); assert.equal(f.state.draft.value.name, 'Fictional manual correction'); assert.equal(f.state.revision.value, 3);
});

test('a lost draft response is recovered from persisted fields despite reordered JSON, without a second update', async t => {
  let persisted = intake(), writes = 0;
  const f = workflow(t, { api: {
    detail: async () => persisted,
    update: async (_id, { expectedRevision, ...fields }) => {
      writes++;
      persisted = intake({ ...fields, revision: expectedRevision + 1,
        candidateDraft: Object.fromEntries(Object.entries(fields.candidateDraft).reverse()) });
      throw new Error('lost response');
    },
  } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Corrected fictional applicant';
  await f.state.save(); assert.equal(f.state.canReconfirmVersion.value, true);
  await f.state.reconfirm();
  assert.equal(f.confirmations.length, 0); assert.equal(f.state.unknown.value, false);
  assert.equal(f.state.revision.value, 4); assert.equal(f.state.dirty.value, false);
  assert.equal(f.state.error.value, ''); assert.equal(f.state.draft.value.name, 'Corrected fictional applicant');
  await f.state.save(); await f.state.confirm('candidate_only');
  assert.equal(writes, 1); assert.equal(f.calls[0][0], 'confirm'); assert.equal(f.calls[0][2].expectedRevision, 4);
});

for (const latestRevision of [3, 4]) test(`unacknowledged update at version ${latestRevision} retains local edits until explicit review`, async t => {
  let reads = 0, writes = 0;
  const f = workflow(t, { api: {
    detail: async () => !reads++ ? intake() : intake({ revision: latestRevision, sourceNotes: latestRevision === 4 ? 'Changed by another HR' : 'Fictional permitted source' }),
    update: async (_id, body) => {
      if (++writes === 1) throw { response: { status: 503 } };
      assert.equal(body.expectedRevision, latestRevision); assert.equal(body.candidateDraft.name, 'Retained typed name');
      return intake({ ...body, revision: latestRevision + 1 });
    },
  } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Retained typed name';
  await f.state.save(); await f.state.refresh(); await f.state.save();
  assert.equal(writes, 1); assert.equal(f.state.blocked.value, true); assert.equal(f.state.unknown.value, true);
  await f.state.reconfirm();
  assert.equal(f.confirmations.length, 1); assert.equal(f.state.blocked.value, false); assert.equal(f.state.revision.value, latestRevision);
  await f.state.save(); assert.equal(writes, 2);
});

test('a failed authorization check after a lost draft response cannot unlock the old detail', async t => {
  let reads = 0;
  const f = workflow(t, { api: {
    detail: async () => { if (reads++) throw { response: { status: 403 } }; return intake(); },
    update: async () => { throw new Error('lost response'); },
  } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Keep the typed name';
  await f.state.save(); await f.state.reconfirm();
  assert.equal(f.confirmations.length, 0); assert.equal(f.state.unknown.value, true); assert.equal(f.state.blocked.value, true);
  assert.equal(f.state.revision.value, 3); assert.equal(f.state.draft.value.name, 'Keep the typed name');
});

test('unknown upload requires a human to review the latest files, retains edits and proceeds without re-uploading', async t => {
  let uploads = 0, updatedPayload;
  const original = intake({ state: 'awaiting_resume' });
  const refreshed = intake({ revision: 4, sourceNotes: 'Source updated by HR', files: [{ id: 'checked-file', fileName: 'Fictional resume.pdf' }] });
  const f = workflow(t, { api: {
    detail: async () => uploads ? refreshed : original,
    upload: async () => { uploads++; throw new Error('lost upload response'); },
    update: async (_id, payload) => { updatedPayload = payload; return { ...refreshed, ...payload, revision: 5 }; },
  } });
  await f.state.open(original.id);
  await f.state.upload(new File(['%PDF-'], 'Fictional resume.pdf', { type: 'application/pdf' }));
  f.state.draft.value.name = 'Retained local correction';
  await f.state.refresh(); assert.equal(f.state.blocked.value, true); assert.equal(f.state.canReconfirmVersion.value, true);
  await f.state.reconfirm(); assert.equal(f.state.unknown.value, false); assert.equal(f.state.form.state, 'pending_review');
  assert.match(f.confirmations[0][0], /Fictional resume\.pdf/); assert.equal(f.state.draft.value.name, 'Retained local correction');
  await f.state.confirm('candidate_only');
  assert.equal(uploads, 1); assert.equal(f.calls.at(-1)[0], 'confirm'); assert.equal(updatedPayload.sourceNotes, refreshed.sourceNotes);
});

test('reviewing an interrupted parse resumes polling an existing job and keeps a forbidden read locked', async t => {
  const timers = []; t.mock.method(globalThis, 'setTimeout', fn => { timers.push(fn); return 1; });
  let starts = 0, deny = false, finished = false;
  const f = workflow(t, { api: {
    detail: async () => {
      if (deny) throw { response: { status: 403 } };
      return intake(starts ? { revision: finished ? 5 : 4, parseStatus: finished ? 'succeeded' : 'processing' } : {});
    },
    parse: async () => { starts++; throw new Error('lost parse response'); },
  } });
  await f.state.open('intake-a'); await f.state.parse();
  deny = true; await f.state.reconfirm(); assert.equal(f.state.blocked.value, true); assert.equal(f.confirmations.length, 0);
  deny = false; await f.state.refresh(); assert.equal(f.state.blocked.value, true); assert.equal(timers.length, 0);
  await f.state.reconfirm(); assert.match(f.confirmations[0][0], /解析中/); assert.equal(f.state.unknown.value, false);
  assert.equal(timers.length, 1); finished = true; await timers[0]();
  assert.equal(f.state.current.value.parseStatus, 'succeeded'); await f.state.confirm('candidate_only');
  assert.equal(starts, 1); assert.equal(f.calls.at(-1)[2].expectedRevision, 5);
});

test('a successful explicit conflict review unlocks the retained draft with the freshly read revision', async t => {
  let reads = 0, writes = 0;
  const f = workflow(t, { api: {
    detail: async () => intake({ revision: reads++ ? 4 : 3 }),
    update: async (_id, body) => {
      if (++writes === 1) throw { response: { status: 409 } };
      assert.equal(body.expectedRevision, 4);
      assert.equal(body.candidateDraft.name, 'Retained local correction');
      return intake({ revision: 5 });
    },
  } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Retained local correction';
  await f.state.save(); assert.equal(f.state.blocked.value, true);
  await f.state.reconfirm();
  assert.equal(f.confirmations.length, 1); assert.equal(f.state.blocked.value, false);
  assert.equal(f.state.revision.value, 4); assert.equal(f.state.draft.value.name, 'Retained local correction');
  await f.state.save(); assert.equal(writes, 2);
});

test('another record change while the conflict confirmation is open still blocks the retained draft', async t => {
  let reads = 0;
  const f = workflow(t, { api: {
    detail: async () => intake({ revision: reads++ ? 4 : 3 }),
    update: async () => { throw { response: { status: 409 } }; },
  }, onConfirmation: async () => { f.state.current.value = intake({ revision: 5 }); } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Keep this local correction';
  await f.state.save(); await f.state.reconfirm();
  assert.equal(f.state.blocked.value, true); assert.equal(f.state.revision.value, 3);
  assert.equal(f.state.draft.value.name, 'Keep this local correction');
});

test('parse suggestions never replace manual content automatically and editors cannot be impersonated', async t => {
  const f = workflow(t); await f.state.open('intake-a'); await f.state.parse();
  assert.equal(f.state.draft.value.name, 'Fictional applicant'); assert.equal(f.state.current.value.parseStatus, 'succeeded');
  f.canEdit.value = false; await flush(); await f.state.save(); await f.state.confirm('candidate_only'); assert.equal(f.calls.length, 0); assert.equal(f.state.current.value, null);
});

test('successful parse recovered after a lost response fills blanks once and keeps later manual clearing', async t => {
  let server = intake({ candidateDraft: { name: null, phone: null } });
  const f = workflow(t, { api: { detail: async () => structuredClone(server), parse: async () => {
    server = { ...server, revision: server.revision + 2, parseStatus: 'succeeded', parseResult: { fields: { name: 'Parsed recovery', phone: '19900000081' }, reviewItems: [] } };
    throw new Error('lost parse response');
  }, update: async (_id, fields) => { server = { ...server, ...fields, revision: server.revision + 1 }; return structuredClone(server); } } });
  await f.state.open('intake-a'); await f.state.parse(); assert.equal(f.state.unknown.value, true);
  await f.state.reconfirm(); await flush();
  assert.equal(f.state.draft.value.name, 'Parsed recovery'); assert.equal(f.state.draft.value.phone, '19900000081');
  f.state.draft.value.name = ''; await f.state.save(); await flush(); assert.equal(f.state.draft.value.name, '');
  await f.state.parse(); await f.state.reconfirm(); await flush(); assert.equal(f.state.draft.value.name, 'Parsed recovery');
});

for (const status of [403, 404]) test(`failed ${status} source refresh cannot authorize reconfirmation with the old object`, async t => {
  let reads = 0;
  const f = workflow(t, { api: { detail: async () => { if (reads++) throw { response: { status } }; return intake(); }, update: async () => { throw { response: { status: 409 } }; } } });
  await f.state.open('intake-a'); f.state.draft.value.name = 'Keep the manual draft'; await f.state.save(); await f.state.reconfirm();
  assert.equal(f.confirmations.length, 0); assert.equal(f.state.blocked.value, true); assert.equal(f.state.draft.value.name, 'Keep the manual draft');
});

test('optional candidate fields report existing DTO limits and retain zero experience/age', () => {
  const { validateIntakeDraft } = load('views/recruitment/intake-presentation.ts');
  const errors = validateIntakeDraft({ name: 'x'.repeat(51), email: 'bad-email', currentCompany: 'x'.repeat(151), yearsOfExperience: 1.5,
    birthMonth: 2, reportedAge: 151, note: 'x'.repeat(501), education: 'Unverified name' });
  for (const field of ['name', 'email', 'currentCompany', 'yearsOfExperience', 'birthMonth', 'reportedAge', 'note', 'education']) assert.ok(errors[field], field);
  assert.deepEqual(validateIntakeDraft({ yearsOfExperience: 0, reportedAge: 0 }), {});
});

test('salary parse suggestions use canonical yuan fields rather than legacy thousand-yuan DTO fields', () => {
  const { applyIntakeSuggestions } = load('views/recruitment/intake-presentation.ts');
  const value = applyIntakeSuggestions({}, { expectSalaryMin: 8, expectSalaryMax: 12 }, ['expectSalaryMin', 'expectSalaryMax']);
  assert.equal(value.expectSalaryMinYuan, 8000); assert.equal(value.expectSalaryMaxYuan, 12000); assert.equal('expectSalaryMin' in value, false);
});

test('education reference and label stay coherent across synchronous select events and later selections', async () => {
  const component = load('views/recruitment/components/RecruitmentIntakeDraftForm.vue').default;
  const props = vue.reactive({ modelValue: { education: 'Old education', educationReferenceDataId: 'old-id' } }), emitted = [];
  const scope = vue.effectScope(); const state = scope.run(() => component.setup(props, { expose() {}, emit: (_event, value) => emitted.push(value) }));
  state.update('educationReferenceDataId', 'education-a'); state.update('education', 'Fictional education A');
  assert.equal(emitted.at(-1).educationReferenceDataId, 'education-a'); assert.equal(emitted.at(-1).education, 'Fictional education A');
  props.modelValue = emitted.at(-1); await vue.nextTick();
  state.update('educationReferenceDataId', 'education-b'); state.update('education', 'Fictional education B');
  assert.equal(emitted.at(-1).educationReferenceDataId, 'education-b'); assert.equal(emitted.at(-1).education, 'Fictional education B'); scope.stop();
});

test('asynchronous parsing polls to completion, updates the revision and leaves manual input untouched', async t => {
  const timers = []; t.mock.method(globalThis, 'setTimeout', fn => { timers.push(fn); return 1; });
  let reads = 0;
  const f = workflow(t, { api: { detail: async () => reads++ ? intake({ revision: 5, parseStatus: 'succeeded', parseResult: { fields: { name: 'Suggested' }, reviewItems: [] } }) : intake(),
    parse: async () => intake({ revision: 4, parseStatus: 'processing' }) } });
  await f.state.open('intake-a'); await f.state.parse(); f.state.draft.value.name = 'Manual while parsing';
  assert.match(f.state.result.value, /解析已开始/);
  assert.equal(timers.length, 1); await timers[0]();
  assert.equal(f.state.current.value.parseStatus, 'succeeded'); assert.equal(f.state.revision.value, 5); assert.equal(f.state.draft.value.name, 'Manual while parsing');
  assert.match(f.state.result.value, /解析已完成/);
});

test('a concurrent source change during parse polling never silently rebases the editable draft', async t => {
  const timers = []; t.mock.method(globalThis, 'setTimeout', fn => { timers.push(fn); return 1; });
  let reads = 0;
  const f = workflow(t, { api: { detail: async () => reads++ ? intake({ revision: 6, sourceNotes: 'Changed by another editor', parseStatus: 'succeeded' }) : intake(),
    parse: async () => intake({ revision: 4, parseStatus: 'processing' }) } });
  await f.state.open('intake-a'); await f.state.parse(); await timers[0]();
  assert.equal(f.state.blocked.value, true); assert.equal(f.state.revision.value, 4); assert.equal(f.state.form.sourceNotes, 'Fictional permitted source');
});

test('own parse failure can retry successfully while preserving manual draft and an edited local state', async t => {
  const timers = []; t.mock.method(globalThis, 'setTimeout', fn => { timers.push(fn); return 1; });
  let server = intake(), parses = 0;
  const f = workflow(t, { api: { detail: async () => structuredClone(server), parse: async () => { parses++; server = { ...server, revision: server.revision + 1, parseStatus: 'processing' }; return structuredClone(server); } } });
  await f.state.open('intake-a'); await f.state.parse();
  server = { ...server, revision: 5, state: 'needs_material', parseStatus: 'failed', parseMessage: 'Retry or manually enter' };
  await timers.shift()();
  assert.equal(f.state.blocked.value, false); assert.equal(f.state.form.state, 'needs_material'); assert.equal(f.state.dirty.value, false);
  await f.state.parse(); assert.equal(parses, 2);
  f.state.draft.value.name = 'Keep manually checked name'; f.state.form.state = 'awaiting_resume';
  server = { ...server, revision: 7, state: 'pending_review', parseStatus: 'succeeded', parseResult: { fields: { major: 'Suggested major' }, reviewItems: [] } };
  await timers.shift()();
  assert.equal(f.state.blocked.value, false); assert.equal(f.state.revision.value, 7);
  assert.equal(f.state.form.state, 'awaiting_resume'); assert.equal(f.state.draft.value.name, 'Keep manually checked name');
  f.state.chosenSuggestions.value = ['major']; f.state.applySuggestions(); assert.equal(f.state.draft.value.major, 'Suggested major');
});

for (const extra of [{ revision: 6 }, { associatedToId: 'another-intake' }, { candidateId: 'another-candidate', state: 'completed' }, { ownerId: 'another-owner' }]) {
  test(`parse completion does not rebase concurrent or terminal changes ${Object.keys(extra).join('/')}`, async t => {
    const timers = []; t.mock.method(globalThis, 'setTimeout', fn => { timers.push(fn); return 1; });
    let reads = 0;
    const f = workflow(t, { api: { detail: async () => reads++ ? intake({ revision: 5, parseStatus: 'succeeded', state: 'pending_review', ...extra }) : intake(), parse: async () => intake({ revision: 4, parseStatus: 'processing' }) } });
    await f.state.open('intake-a'); await f.state.parse(); f.state.draft.value.name = 'Keep manual input'; await timers.shift()();
    assert.equal(f.state.blocked.value, true); assert.equal(f.state.revision.value, 4); assert.equal(f.state.draft.value.name, 'Keep manual input');
  });
}

test('posting identity requires an explicit verification decision with evidence, never a title match', () => {
  const { validatePosting } = load('views/recruitment/intake-presentation.ts');
  const input = { demandId: 'demand-a', ownerId: 'owner-a', channel: 'Fictional source', name: 'Same name as another job', url: 'https://jobs.example.test/one', verifiedIdentity: true, evidence: '' };
  assert.ok(validatePosting(input).evidence);
  assert.deepEqual(validatePosting({ ...input, verifiedIdentity: false }), {});
  assert.ok(validatePosting({ ...input, verifiedIdentity: false, url: 'javascript:alert(1)' }).url);
});

async function intakePage(t, demandDetail, postingDetail, options = {}) {
  const route = vue.reactive({ query: options.query || {} }), auth = vue.reactive({ user: { id: 'editor-a', name: 'Fictional editor' } });
  const dependencies = {
    'vue-router': { useRoute: () => route, useRouter: () => ({ push() {}, replace: async target => { route.query = target.query; } }) },
    '@/stores/auth.store': { useAuthStore: () => auth }, '@/views/talent/useTalentPermissions': { useTalentPermissions: () => ({ canEdit: vue.ref(true) }) },
    '@/views/talent/useRecruitmentLeaveGuard': { useRecruitmentLeaveGuard: () => ({ prepareToLeave: async () => true }) },
    '@/api/recruitment-intakes.api': { recruitmentIntakesApi: { list: async query => { options.onList?.(query); return { items: [], total: 0 }; }, mailReviews: async () => options.onMailReviews ? options.onMailReviews() : {items:[],total:0}, mailStatus: async () => ({ configured: false }) } },
    '@/api/recruitment-demands.api': { recruitmentDemandsApi: { detail: demandDetail, directories: async () => ({ departments: [], positions: [] }), intentOptions: async () => ({ items: [] }) } },
    '@/api/recruitment-postings.api': { recruitmentPostingsApi: { detail: postingDetail, list: async () => ({ items: [] }) } },
    '@/api/talent-recruitment.api': { talentRecruitmentApi: { owners: async () => ({ items: [] }) } },
    '@/api/talent-resume.api': { talentResumeApi: { status: async () => ({ enabled: false, configured: false }) } },
    '@/api/talent-pool.api': { talentPoolApi: {} }, '@/api/upload.api': { uploadApi: {} },
    '@/utils/image-compress': { isImageFile: () => false, compressImage: async file => file },
    'element-plus': { ElMessageBox: { confirm: async () => options.confirm ? options.confirm() : true } },
  };
  const component = load('views/recruitment/RecruitmentIntakesView.vue', dependencies).default;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  let state; const app = renderer.createApp({ setup() { state = component.setup({}, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount()); await flush();
  if (!options.useRouteEntry) state.review.start('pending_review');
  return state;
}

test('pending mail count rejects late previous-actor responses and distinguishes failed reads from zero', async t => {
  const reads=[];
  const state=await intakePage(t,async()=>({}),async()=>({}),{onMailReviews:()=>new Promise((resolve,reject)=>reads.push({resolve,reject}))});
  assert.equal(reads.length,1);state.auth.user={id:'editor-b',name:'Fictional editor B'};await flush();assert.equal(reads.length,2);
  reads[1].resolve({total:3});await flush();assert.equal(state.pendingMailCount.value,3);
  reads[0].resolve({total:99});await flush();assert.equal(state.pendingMailCount.value,3);
  const refresh=state.refreshIntakes();await flush();reads[2].reject(new Error('Synthetic count read failed'));await refresh;
  assert.equal(state.pendingMailCount.value,null);assert.equal(state.pendingMailError.value,true);
  const retry=state.loadPendingMailCount();reads[3].resolve({total:0});await retry;
  assert.equal(state.pendingMailCount.value,0);assert.equal(state.pendingMailError.value,false);
});

test('receipt shortcut opens once and an unverified posting remains a source clue', async t => {
  const state = await intakePage(t, async () => ({ usable: true, sourceState: 'approved', deptId: 'dept-a', positionName: 'Other job' }),
    async () => ({ id: 'posting-a', demandId: 'demand-a', active: true, verifiedIdentity: false, ownerId: 'other-owner' }),
    { query: { demandId: 'demand-a', postingId: 'posting-a', action: 'receive' }, useRouteEntry: true });
  assert.equal(state.opened.value, true);
  assert.equal(state.form.postingId, 'posting-a'); assert.equal(state.form.demandId, '');
  assert.equal(state.application.deptId, ''); assert.equal(state.form.ownerId, 'editor-a');
  assert.equal(state.destination.value, 'candidate_only');
  assert.equal(state.unverifiedPosting.value, true);
  await state.closeDrawer(); await state.resetFilters(); await flush();
  assert.equal(state.opened.value, false);
});

test('receipt shortcut does not open an unscoped intake when its approved demand becomes unavailable', async t => {
  const state = await intakePage(t, async () => ({ id: 'expired', sourceState: 'approved', usable: false }), async () => ({}),
    { query: { demandId: 'expired', action: 'receive' }, useRouteEntry: true });
  assert.equal(state.opened.value, false);
  assert.match(state.contextError.value, /需求当前不可收件/);
});

test('demand progress links filter the original intake list by exact demand and state', async t => {
  const calls = []; await intakePage(t, async () => ({}), async () => ({}), { query: { demandId: 'exact-demand', state: 'needs_material' }, onList: query => calls.push(query) });
  assert.equal(calls[0].demandId, 'exact-demand'); assert.equal(calls[0].state, 'needs_material');
});

test('demand and posting context is visible, reset preserves the named scope and view all removes it', async t => {
  const calls = [], state = await intakePage(t, async () => ({ departmentName: 'Fictional department', positionName: 'Fictional engineer' }), async () => ({ name: 'Fictional posting' }),
    { query: { demandId: 'exact-demand', postingId: 'exact-posting', state: 'needs_material' }, onList: query => calls.push(query) });
  await flush(); assert.equal(state.contextScopeName.value, '外部职位：Fictional posting'); assert.equal(state.hasContextScope.value, true);
  await state.resetFilters(); await flush();
  assert.equal(calls.at(-1).state, undefined); assert.equal(calls.at(-1).postingId, 'exact-posting');
  await state.viewAllIntakes(); await flush();
  assert.equal(state.hasContextScope.value, false); assert.equal(calls.at(-1).demandId, undefined); assert.equal(calls.at(-1).postingId, undefined);
});

test('workbench intake filters remain visible and clearing them removes both queue and owner from route and requests', async t => {
  const calls = [], state = await intakePage(t, async () => ({}), async () => ({}), { query: { demandId: 'demand-a', workQueue: 'review', ownerId: 'editor-a' }, onList: query => calls.push(query) });
  assert.equal(calls[0].workQueue, 'review'); assert.equal(calls[0].ownerId, 'editor-a');
  assert.equal(state.workQueueLabel.value, '待核对简历');
  await state.clearWorkQueue(); await flush();
  assert.equal(calls.at(-1).workQueue, undefined); assert.equal(calls.at(-1).ownerId, undefined); assert.equal(calls.at(-1).demandId, 'demand-a');
});

test('intake demand selection requires confirmation before replacing manually entered job fields', async t => {
  const state = await intakePage(t, async id => ({ id, usable: true, sourceState: 'approved', deptId: 'dept-b', positionName: 'Demand job' }), async () => ({}), { confirm: async () => { throw new Error('cancel'); } });
  Object.assign(state.application, { deptId: 'manual-dept', positionName: 'Manual job' }); state.form.demandId = 'old-demand';
  await state.useDemand('new-demand');
  assert.equal(state.form.demandId, 'old-demand'); assert.equal(state.application.positionName, 'Manual job'); assert.equal(state.application.deptId, 'manual-dept');
});
test('late demand A and posting A resolution cannot replace a newer demand B selection', async t => {
  for (const viaPosting of [false, true]) {
    let resolveA;
    const a = new Promise(resolve => { resolveA = resolve; });
    const row = id => ({ id, sourceState: 'approved', usable: true, deptId: `dept-${id}`, positionName: `Fictional ${id}` });
    const state = await intakePage(t, id => id === 'A' ? a : Promise.resolve(row(id)), async () => ({ id: 'posting-a', active: true, verifiedIdentity: true, demandId: 'A', ownerId: 'owner-a' }));
    const first = viaPosting ? state.choosePosting('posting-a') : state.useDemand('A'); await flush();
    await state.useDemand('B'); resolveA(row('A')); await first;
    assert.equal(state.form.demandId, 'B'); assert.equal(state.application.positionName, 'Fictional B');
  }
});

test('intake and posting selectors constrain long dropdown labels to their input width', () => {
  for (const relative of ['views/recruitment/RecruitmentIntakesView.vue', 'views/recruitment/components/RecruitmentPostingsPanel.vue']) {
    const source = fs.readFileSync(path.join(root, relative), 'utf8');
    const selects = source.match(/<el-select(?=[\s>])[^>]*>/g) || [];
    assert.ok(selects.length);
    for (const select of selects) assert.match(select, /:fit-input-width="true"/, select.slice(0, 120));
  }
});

test('intake keyword filter describes candidate identity and the supported job/source search', () => {
  const source = fs.readFileSync(path.join(root, 'views/recruitment/RecruitmentIntakesView.vue'), 'utf8');
  assert.match(source, /label="关键词"/);
  assert.match(source, /aria-label="姓名、手机号、岗位或来源线索"/);
  assert.doesNotMatch(source, /aria-label="姓名或岗位"/);
});

test('source issue codes give a short business next step without leaking unknown codes', () => {
  const { intakeIssueLabel } = load('views/recruitment/intake-presentation.ts');
  const expected = {
    source_unverified: '请选择实际资料来源后再入库。', posting_unverified: '外部职位尚未核实，请核对职位及内部需求。',
    link_only: '只有链接，请补充简历文件或人工核对资料。', notification_only: '仅收到通知，请补充简历材料。',
    body_too_large: '正文过长，请补充简历文件或人工核对资料。', file_too_large: '批量接收材料超出限制，可人工提取或上传20MB以内的附件；原邮件仍保留。',
    unsupported_attachment: '附件无法读取，请补充PDF、Word或图片简历。', missing_material: '缺少简历材料，请补充文件或人工填写。',
  };
  for (const [code, text] of Object.entries(expected)) assert.equal(intakeIssueLabel(code), text);
  assert.equal(intakeIssueLabel('private_unknown_detail'), '来源资料待核对，请补充或人工确认。');
});

test('intake mapping history exposes only exact old/new demand links and source revisions', () => {
  const { intakeMappingHistory } = load('views/recruitment/intake-presentation.ts');
  const links = intakeMappingHistory({ metadata: { mapping: {
    before: { demandId: 'demand-old', postingRevision: 3, privateText: 'must-not-render' },
    after: { demandId: 'demand-new', postingRevision: 4, candidateDraft: { name: 'must-not-render' } },
  }, phone: 'must-not-render' } });
  assert.deepEqual(links, [
    { label: '旧需求', reference: '需求名称未记录（查看原单）', referenceId: 'demand-old', target: { path: '/recruitment/demands', query: { demandId: 'demand-old' } }, postingRevision: 3 },
    { label: '新需求', reference: '需求名称未记录（查看原单）', referenceId: 'demand-new', target: { path: '/recruitment/demands', query: { demandId: 'demand-new' } }, postingRevision: 4 },
  ]);
  assert.doesNotMatch(JSON.stringify(links), /must-not-render|candidateDraft|privateText|phone/);
  assert.deepEqual(intakeMappingHistory({ metadata: { state: 'pending_review' } }), []);
});

test('posting snapshot history compares consecutive source versions and preserves exact demand IDs', () => {
  const { intakeMappingHistory, intakeEventLabel } = load('views/recruitment/intake-presentation.ts');
  const previous = { snapshot: { demandId: '11111111-1111-4111-8111-111111111111', name: 'Not public' } };
  const current = { snapshot: { demandId: '22222222-2222-4222-8222-222222222222', url: 'Not public' } };
  const links = intakeMappingHistory(current, previous);
  assert.equal(links[0].label, '旧需求'); assert.equal(links[0].target.query.demandId, previous.snapshot.demandId);
  assert.equal(links[1].reference, '需求名称未记录（查看原单）'); assert.equal(links[1].referenceId, current.snapshot.demandId); assert.equal(links[1].target.query.demandId, current.snapshot.demandId);
  assert.equal(intakeEventLabel('remap_posting'), '更换职位归属');
  assert.equal(intakeMappingHistory({ snapshot: { demandId: null } })[1].target, null);
});

test('a mapping demand deep link reads that exact detail only after demand access is available', async t => {
  const route = vue.reactive({ query: { demandId: 'demand-old' } }), allowed = vue.ref(false), reads = [];
  const component = load('views/recruitment/RecruitmentDemandsView.vue', {
    'vue-router': { useRoute: () => route, useRouter: () => ({ push() {} }) },
    'element-plus': { ElMessageBox: { confirm: async () => true } },
    '@/stores/auth.store': { useAuthStore: () => vue.reactive({ user: { id: 'editor-a' } }) },
    '../talent/useRecruitmentLeaveGuard': { useRecruitmentLeaveGuard: () => ({ prepareToLeave: async () => true }) },
    '../talent/useTalentPermissions': { useTalentPermissions: () => ({ canRead: vue.ref(false), canReadDemand: allowed, canEdit: vue.ref(false) }) },
    '@/api/recruitment-demands.api': { recruitmentDemandsApi: { list: async () => ({ items: [], total: 0 }), status: async () => ({ configured: false }),
      detail: async id => { reads.push(id); return { id }; } } },
  }).default;
  const renderer = vue.createRenderer({ createElement: () => ({}), createText: () => ({}), createComment: () => ({}), insert() {}, remove() {}, setText() {}, setElementText() {}, patchProp() {}, parentNode: () => null, nextSibling: () => null });
  let state; const app = renderer.createApp({ setup() { state = component.setup({}, { expose() {}, emit() {} }); return () => null; } });
  app.mount({}); t.after(() => app.unmount()); await flush(); assert.deepEqual(reads, []);
  allowed.value = true; await flush(); assert.deepEqual(reads, ['demand-old']); assert.equal(state.current.value.id, 'demand-old');
  route.query.demandId = 'demand-new'; await flush(); assert.equal(state.current.value.id, 'demand-new'); assert.equal(state.drawerOpen.value, true);
});
