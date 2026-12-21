const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

test('recruitment file transfers tolerate the measured slow public connection', async () => {
  const calls = [];
  const http = {
    post(url, body, options) { calls.push({ url, options }); return Promise.resolve({}); },
    get(url, options) { calls.push({ url, options }); return Promise.resolve({ data: new Blob() }); },
  };
  function load(name) {
    const filename = path.resolve(__dirname, '../src/api', name + '.ts');
    const subject = new Module(filename, module);
    subject.require = id => id === './http' ? http : id === './upload.api' ? load('upload.api') : require(id);
    subject._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText, filename);
    return subject.exports;
  }
  const { uploadApi, RECRUITMENT_FILE_TRANSFER_TIMEOUT_MS: timeout } = load('upload.api');
  const { recruitmentIntakesApi } = load('recruitment-intakes.api');
  const { talentResumeApi } = load('talent-resume.api');
  const file = new File(['fictional'], 'portfolio.pdf', { type: 'application/pdf' });
  assert.equal(timeout, 900000);
  await uploadApi.upload(file, 'talent-resume');
  const { signal } = new AbortController();
  const onDownloadProgress = () => {};
  await uploadApi.download('/storage/download?key=fictional', timeout, { signal, onDownloadProgress });
  assert.equal(calls.at(-1).options.signal, signal);
  assert.equal(calls.at(-1).options.onDownloadProgress, onDownloadProgress);
  await recruitmentIntakesApi.upload('fictional', 1, file);
  await recruitmentIntakesApi.file('fictional', 'attachment');
  await talentResumeApi.start(file, 'new');
  await talentResumeApi.file('fictional');
  assert.equal(calls.length, 6);
  for (const call of calls) assert.equal(call.options.timeout, timeout, call.url);
  calls.length = 0;
  await uploadApi.upload(file, 'general');
  await uploadApi.download('/storage/download?key=general');
  assert.ok(calls.every(call => call.options.timeout === undefined));
});
