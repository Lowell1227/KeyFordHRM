const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');
const root = path.resolve(__dirname, '../src');
function loadSource(relative, dependencies = {}) {
  const filename = path.resolve(root, relative);
  const loaded = new Module(filename, module); loaded.paths = module.paths;
  loaded.require = name => {
    if (name in dependencies) return dependencies[name];
    const target = name.startsWith('@/') ? path.join(root, name.slice(2))
      : name.startsWith('.') ? path.resolve(path.dirname(filename), name) : null;
    if (target && fs.existsSync(target + '.ts')) return loadSource(target + '.ts', dependencies);
    return require(name);
  };
  loaded._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, filename);
  return loaded.exports;
}
module.exports = { loadSource };
