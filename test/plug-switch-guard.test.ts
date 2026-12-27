import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.6.7: a Smart Socket may be switched by a person or by a flow of their
 * own, never by the plan, the group guard or any other part of the app
 * (decision of the owner, 22-12-2026). Read from the source itself, so a
 * later change that opens a way fails here.
 */

const ROOT = path.join(__dirname, '..');
const DIRECT = 'lib/plug-direct/';
const rel = (file: string): string =>
  path.relative(ROOT, file).split(path.sep).join('/');

function sources(folder: string): string[] {
  return readdirSync(path.join(ROOT, folder), {
    recursive: true,
    withFileTypes: true,
  })
    .filter(e => e.isFile() && /(?<!\.test|\.d)\.ts$/.test(e.name))
    .map(e => rel(path.join(e.parentPath, e.name)));
}

/** Source without its comments: a comment may name what it forbids. */
const textOf = (file: string): string =>
  readFileSync(path.join(ROOT, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

const ALL = [
  'app.ts',
  'api.ts',
  ...['lib', 'drivers', 'widgets'].flatMap(sources),
];

function importsOf(file: string): string[] {
  const out: string[] = [];
  for (const [, id] of textOf(file).matchAll(
    /(?:from|import|require\()\s*\(?\s*['"](\.[^'"]+)['"]/g
  )) {
    const base = path.resolve(ROOT, path.dirname(file), id!);
    const hit = [`${base}.ts`, path.join(base, 'index.ts'), base].find(
      f => f.endsWith('.ts') && existsSync(f)
    );
    if (hit !== undefined) out.push(rel(hit));
  }
  return out;
}

/** Everything these files load, directly or through another file. */
function reach(from: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const todo = [...from];
  for (let file = todo.pop(); file !== undefined; file = todo.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    todo.push(...importsOf(file));
  }
  return seen;
}

describe('no part of the app can switch a plug, only its own button', () => {
  it('the check itself sees the files and follows their imports', () => {
    expect(ALL.length).toBeGreaterThan(150);
    expect(reach(['app.ts'])).toContain('lib/ems/shadow.ts');
    expect(reach(['app.ts'])).toContain('lib/ems/group-guard.ts');
    expect(reach(['drivers/plug/device.ts'])).toContain(
      'lib/plug-direct/switch.ts'
    );
  });

  it('nothing of the direct plug is loaded by the plan, the guards, the app or its api', () => {
    const from = ALL.filter(
      file => !file.startsWith('drivers/plug/') && !file.startsWith(DIRECT)
    );
    expect(from).toContain('app.ts');
    expect(from).toContain('lib/ems/group-guard.ts');
    const touched = [...reach(from)].filter(file => file.startsWith(DIRECT));
    expect(touched).toEqual([]);
  });

  it('only the device calls the switch, once: from its button', () => {
    const callers = ALL.filter(
      file =>
        file !== `${DIRECT}switch.ts` && /\bswitchPlug\b/.test(textOf(file))
    );
    expect(callers).toEqual(['drivers/plug/device.ts']);
    const device = textOf('drivers/plug/device.ts');
    expect(device.match(/\bswitchPlug\(/g)).toHaveLength(1);
    // The method around it is private and only given to Homey's button.
    expect(device).toContain('private async onSwitch(');
    expect(device.match(/\bonSwitch\(/g)).toHaveLength(2);
    expect(device).toMatch(
      /registerCapabilityListener\(SWITCH_CAPABILITY, value =>\s*this\.onSwitch\(value\)/
    );
  });

  it('the command goes out in one place, and only the switch uses it', () => {
    const having = (what: RegExp) => ALL.filter(f => what.test(textOf(f)));
    expect(having(/aecc\/splug\/post/)).toEqual([`${DIRECT}client.ts`]);
    expect(having(/PLUG_SWITCH_PATH/)).toEqual([`${DIRECT}client.ts`]);
    expect(having(/\bcommandNow\b/).sort()).toEqual([
      `${DIRECT}client.ts`,
      `${DIRECT}switch.ts`,
    ]);
    expect(having(/method: 'POST'/)).toEqual([`${DIRECT}client.ts`]);
  });

  it('no code presses a button of a device, or looks up the plug driver', () => {
    for (const file of ALL) {
      const text = textOf(file);
      expect(text, file).not.toMatch(/trigger(Capability|Multiple)\w*Listener/);
      expect(text, file).not.toMatch(/getDriver\(\s*['"`]plug['"`]/);
      if (!file.startsWith('drivers/plug/')) {
        expect(text, file).not.toMatch(/\bonSwitch\b/);
      }
    }
  });

  it('the settings page and the widgets have no way to it either', () => {
    for (const file of ['settings/index.html', 'settings/wide.js']) {
      const text = readFileSync(path.join(ROOT, file), 'utf8');
      expect(text, file).not.toMatch(/splug|switchPlug|plug-direct/);
    }
    const manifest = readFileSync(
      path.join(ROOT, '.homeycompose/app.json'),
      'utf8'
    );
    expect(manifest).not.toMatch(/splug|plug\/switch|plug\/direct/i);
  });
});
