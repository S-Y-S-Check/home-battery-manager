import { readFileSync } from 'node:fs';
import path from 'node:path';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';
import { describeError } from '../lib/logger';

/**
 * The class of app.ts without its libraries: compiled as for Homey, every
 * import a stand-in, except those in `real` (`export =` and `export default`
 * in one file do not load in the test runner).
 */
export function appClass<T>(real: Record<string, unknown> = {}): {
  prototype: T;
  new (): T;
} {
  const source = readFileSync(path.join(__dirname, '../app.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const stand: unknown = new Proxy(function () {}, {
    get: (_, key) => (key === Symbol.toPrimitive ? () => '' : stand),
    apply: () => stand,
    construct: () => ({}),
  });
  const mods: Record<string, unknown> = {
    homey: { __esModule: true, default: { App: class {} } },
    './lib/logger': { describeError },
    ...real,
  };
  const load = (id: string): unknown => mods[id] ?? stand;
  const module = { exports: {} as unknown };
  runInThisContext(`(function (require, module, exports) {${outputText}\n})`)(
    load,
    module,
    module.exports
  );
  return module.exports as { prototype: T; new (): T };
}
