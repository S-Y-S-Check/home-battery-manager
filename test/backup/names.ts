import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

/**
 * Every setting and every note (`meta`) that the code of the app names, read
 * from the code itself: for the test that puts each of them in one box of the
 * back-up (`lib/backup/lists.test.ts`).
 *
 * Three ways, so that a new one is not missed: a constant whose name says that
 * it is one (…KEY, …META), what is handed to `getMeta` and `setMeta`, and what
 * is asked of the settings. A name that is not written down there but comes
 * from somewhere else is told as `open`: those places are few and known.
 */

const ROOT = path.join(__dirname, '../..');

function files(): string[] {
  const out = ['app.ts', 'api.ts'];
  for (const dir of ['lib', 'drivers', 'widgets']) {
    for (const f of readdirSync(path.join(ROOT, dir), { recursive: true })) {
      const file = path.join(dir, String(f)).replace(/\\/g, '/');
      if (/\.ts$/.test(file) && !/\.(test|d)\.ts$/.test(file)) out.push(file);
    }
  }
  return out;
}

type Known = Map<string, string[]>;
interface Unit {
  file: string;
  source: ts.SourceFile;
  /** The constants of this file: 'NAME' or 'NAME.field' -> their texts. */
  own: Known;
  /** Name here -> the file and its name there. */
  from: Map<string, { file: string; name: string }>;
}

/** The texts an expression can be; null: not written down here. */
function texts(
  node: ts.Expression,
  look: (name: string) => string[] | null
): string[] | null {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return texts(node.expression, look);
  }
  if (ts.isParenthesizedExpression(node)) return texts(node.expression, look);
  if (ts.isConditionalExpression(node)) {
    const a = texts(node.whenTrue, look);
    const b = texts(node.whenFalse, look);
    return a === null || b === null ? null : [...a, ...b];
  }
  if (ts.isIdentifier(node)) return look(node.text);
  if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) {
    return look(`${node.expression.text}.${node.name.text}`);
  }
  return null;
}

function constants(source: ts.SourceFile): Known {
  const out: Known = new Map();
  const plain = (e: ts.Expression): ts.Expression =>
    ts.isAsExpression(e) || ts.isSatisfiesExpression(e)
      ? plain(e.expression)
      : e;
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const { text: name } = node.name;
      const value = plain(node.initializer);
      if (ts.isStringLiteralLike(value)) out.set(name, [value.text]);
      if (ts.isObjectLiteralExpression(value)) {
        for (const p of value.properties) {
          if (
            ts.isPropertyAssignment(p) &&
            ts.isIdentifier(p.name) &&
            ts.isStringLiteralLike(p.initializer)
          ) {
            out.set(`${name}.${p.name.text}`, [p.initializer.text]);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

function imports(file: string, source: ts.SourceFile): Unit['from'] {
  const out: Unit['from'] = new Map();
  for (const s of source.statements) {
    if (
      !ts.isImportDeclaration(s) ||
      !ts.isStringLiteral(s.moduleSpecifier) ||
      !s.moduleSpecifier.text.startsWith('.')
    ) {
      continue;
    }
    const there = path.posix.join(
      path.posix.dirname(file),
      `${s.moduleSpecifier.text}.ts`
    );
    const named = s.importClause?.namedBindings;
    if (named === undefined || !ts.isNamedImports(named)) continue;
    for (const e of named.elements) {
      out.set(e.name.text, {
        file: there,
        name: (e.propertyName ?? e.name).text,
      });
    }
  }
  return out;
}

export interface Names {
  /** The name of a setting or a note -> where it was seen first. */
  seen: Map<string, string>;
  /** Places where the name comes from somewhere else: "file: expression". */
  open: string[];
}

/** What a call of these is about: a note, or a setting. */
const NOTES = new Set(['getMeta', 'setMeta']);
const SETTINGS = new Set(['get', 'set', 'unset']);
/** What the settings are called in the code. */
const STORE = /(^|\.)(settings|settings\(\)|st|homeySettings)$/;

export function namesInCode(): Names {
  const units = new Map<string, Unit>();
  for (const file of files()) {
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(ROOT, file), 'utf8'),
      ts.ScriptTarget.Latest
    );
    units.set(file, {
      file,
      source,
      own: constants(source),
      from: imports(file, source),
    });
  }
  /** A constant by its name in a file, also when it came from another one. */
  const find = (file: string, name: string, deep = 0): string[] | null => {
    const unit = units.get(file);
    if (unit === undefined || deep > 5) return null;
    const known = unit.own.get(name);
    if (known !== undefined) return known;
    const [head, ...rest] = name.split('.');
    const there = unit.from.get(head!);
    return there === undefined
      ? null
      : find(there.file, [there.name, ...rest].join('.'), deep + 1);
  };

  const seen = new Map<string, string>();
  const open = new Set<string>();
  for (const { file, source, own } of units.values()) {
    const add = (name: string, how: string): void => {
      if (!seen.has(name)) seen.set(name, `${how} in ${file}`);
    };
    for (const [name, [value]] of own) {
      if (/(KEY|META)/.test(name.split('.')[0]!) && !/\s/.test(value!)) {
        add(value!, name);
      }
    }
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.arguments[0] !== undefined
      ) {
        const { name, expression } = node.expression;
        const on = expression.getText(source).replace(/[?!]/g, '');
        const note = NOTES.has(name.text);
        if (note || (SETTINGS.has(name.text) && STORE.test(on))) {
          const arg = node.arguments[0];
          const found = texts(arg, n => find(file, n));
          if (found === null) open.add(`${file}: ${arg.getText(source)}`);
          for (const x of found ?? []) add(x, note ? 'a note' : 'a setting');
        }
      }
      // The settings the page may ask for and change.
      if (
        ts.isVariableDeclaration(node) &&
        node.name.getText(source) === 'PAGE_SETTINGS_KEYS' &&
        node.initializer !== undefined
      ) {
        const names = (n: ts.Node): void => {
          if (ts.isStringLiteralLike(n)) add(n.text, 'a setting of the page');
          ts.forEachChild(n, names);
        };
        names(node.initializer);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { seen, open: [...open].sort() };
}
