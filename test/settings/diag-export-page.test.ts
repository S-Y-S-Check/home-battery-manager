import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import {
  dumpMeta,
  storedDump,
  type StoredDump,
} from '../../lib/diag/diag-export';
import type { DeviceDiag } from '../../lib/diag/diag-store';

/**
 * 0.5.0: tab Systeem, card Accu's: "Laatste diagnose: <dag tijd>
 * Exporteren", the file of the last press of the battery's diagnostics
 * button, with the same download pattern as the database export.
 */

const AT = '2026-12-17T08:41:00.000Z';

// Made-up serials, an address and ids; the app replaces them before the
// page can fetch anything.
const DUMP = {
  homey: { version: '13.5.4' },
  data: {
    device: { device_serial: 'SECRETSERIAL', host: '192.168.1.77', port: 8080 },
    last_poll: {
      Storage_list: [{ DevAddr: 1, StorageSN: 'SECRETUNIT', BatterySoc: 44 }],
      PlugInfoList: [{ DevAddr: 3, PlugSN: 'SECRETPLUG', PlugActvePower: 57 }],
      meterList: [{ SN: 'SECRETMETER', id: 'SECRETID', power: 412 }],
    },
  },
};

function kept(extra: Partial<StoredDump> = {}): StoredDump {
  return {
    ...storedDump(DUMP, {
      at: AT,
      name: 'Thuisaccu SECRETSERIAL',
      ids: ['SECRETSERIAL'],
    }),
    ...extra,
  };
}

function entry(dump?: unknown): DeviceDiag | Record<string, unknown> {
  return {
    name: 'Thuisaccu',
    updatedAt: AT,
    inventory: null,
    registerWatch: null,
    ...(dump === undefined ? {} : { dump }),
  };
}

function open(d: DeviceDiag | Record<string, unknown>, dumps?: unknown) {
  const s = openSettings();
  if (dumps !== undefined) s.settings.diagDumps = dumps;
  const homey = s.homey as { get: (k: string, cb: unknown) => void };
  const asked: string[] = [];
  const get = homey.get;
  homey.get = (key, cb) => {
    asked.push(key);
    get(key, cb);
  };
  const url = {
    createObjectURL: vi.fn(
      (_blob: unknown) => `blob:${url.createObjectURL.mock.calls.length}`
    ),
    revokeObjectURL: vi.fn(),
  };
  s.page.Blob = class {
    constructor(
      readonly parts: unknown[],
      readonly opts: { type: string }
    ) {}
  };
  s.page.URL = url;
  s.page.renderDevices(s.homey, { 'bat-1': d });
  return {
    s,
    asked,
    url,
    devices: s.byId('devices'),
    result: s.byId('diagExportResult'),
  };
}

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

function line(box: FakeEl): string {
  const p = box
    .querySelectorAll('p')
    .find(x => x.textContent.startsWith('Laatste diagnose'));
  return p ? plain(p.textContent) : '';
}

// The file name in the reader's own time, as the page writes it.
function fileTime(iso: string): string {
  const d = new Date(iso);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}`;
}

describe('Hulp, Systeem: the last diagnostics of a battery', () => {
  it('before the first press: how to make one, and no button', () => {
    for (const d of [
      entry(),
      entry(null),
      entry('garbage'),
      entry({ at: 'yesterday' }),
      entry([]),
    ]) {
      const { devices } = open(d);
      expect(devices.textContent).toContain(nl('settings.diagexport.none'));
      expect(devices.buttons()).not.toContain(nl('settings.db.export_button'));
    }
  });

  it('after a press: its day and time, and Exporteren', () => {
    const { devices } = open(entry(dumpMeta(kept())));
    expect(line(devices)).toMatch(
      /^Laatste diagnose: \S+ 17‑12 \d\d:\d\d Exporteren$/
    );
    expect(devices.textContent).not.toContain(nl('settings.diagexport.none'));
    expect(devices.textContent).not.toContain(
      nl('settings.diagexport.cut_short')
    );
    // Nothing is fetched until the button is pressed.
    expect(devices.textContent).not.toContain('SECRET');
  });

  it('says when the dump was cut', () => {
    const meta = dumpMeta(kept({ cut: ['data.last_poll'] }));
    expect(line(open(entry(meta)).devices)).toMatch(
      /\d Exporteren · ingekort$/
    );
  });

  it('the refresh never fetches the text; the press does, once', () => {
    const d = entry(dumpMeta(kept()));
    const { s, asked, devices } = open(d, { 'bat-1': kept() });
    s.settings.diagDevices = { 'bat-1': d };
    s.page.load(s.homey);
    s.intervals();
    expect(asked).toContain('diagDevices');
    expect(asked).not.toContain('diagDumps');
    devices.press('Exporteren');
    expect(asked.filter(k => k === 'diagDumps')).toHaveLength(1);
  });
});

describe('Exporteren: the file', () => {
  // 0.6.3: such a link only gives an error in the Homey app on a phone.
  it('in the Homey app on a phone: no link, the text to copy', () => {
    const k = kept();
    const { s, devices, result, url } = open(entry(dumpMeta(k)), {
      'bat-1': k,
    });
    s.page.location = { href: 'https://x.test/settings/index.html?webview=1' };
    devices.press('Exporteren');
    expect(result.querySelector('a')).toBeNull();
    expect(url.createObjectURL).not.toHaveBeenCalled();
    expect(result.textContent).toContain(nl('settings.db.download_app'));
    expect(result.textContent).not.toContain(nl('settings.db.download_hint'));
    expect(result.querySelector('textarea')!.value).toBe(k.text);
  });

  it('the database export does the same', () => {
    for (const webview of [false, true]) {
      const { s, url } = open(entry());
      if (webview) s.page.location = { href: '/settings/index.html?webview=1' };
      s.byId('exportFrom').value = '2026-12-01';
      s.byId('exportTo').value = '2026-12-02';
      const table = String(s.byId('exportTable').value);
      s.api[`GET /export/${table}/2026-12-01/2026-12-02/0`] = () => ({
        csv: 'a,b\n1,2\n',
        rows: 1,
        parts: 1,
        truncated: false,
        fileName: 'raw.csv',
      });
      s.page.runExport(s.homey);
      const box = s.byId('exportResult');
      expect(box.querySelector('a') === null).toBe(webview);
      expect(url.createObjectURL).toHaveBeenCalledTimes(webview ? 0 : 1);
      expect(box.textContent).toContain(
        nl(`settings.db.download_${webview ? 'app' : 'hint'}`)
      );
      expect(box.querySelector('textarea')!.value).toBe('a,b\n1,2\n');
    }
  });

  it('a download link, the text to copy and the hint, as the database export', () => {
    const k = kept();
    const { devices, result, url } = open(entry(dumpMeta(k)), { 'bat-1': k });
    devices.press('Exporteren');
    const a = result.querySelector('a')!;
    const name = `diagnose-thuisaccu-${fileTime(AT)}.json`;
    expect(a).not.toBeNull();
    const link = a as unknown as {
      download: string;
      href: string;
      target: string;
    };
    expect(link.download).toBe(name);
    expect(link.href).toBe('blob:1');
    expect(link.target).toBe('_blank');
    expect(plain(a.textContent)).toBe(`Download ${name} (1 kB)`);
    const blob = url.createObjectURL.mock.calls[0]![0] as unknown as {
      parts: string[];
      opts: { type: string };
    };
    expect(blob.parts).toEqual([k.text]);
    expect(blob.opts.type).toBe('application/json');
    expect(result.textContent).toContain(nl('settings.db.download_hint'));
    expect(result.textContent).toContain(nl('settings.diagexport.about'));
    const area = result.querySelector('textarea')!;
    expect(area.value).toBe(k.text);
    expect(JSON.parse(area.value)).toMatchObject({
      data: { last_poll: { meterList: [{ power: 412 }] } },
    });
  });

  it('never a serial number, id or address in what the page fetched', () => {
    const k = kept();
    const { devices, result } = open(entry(dumpMeta(k)), { 'bat-1': k });
    devices.press('Exporteren');
    const shown = [
      result.textContent,
      result.querySelector('textarea')!.value,
      (result.querySelector('a') as unknown as { download: string }).download,
    ].join('\n');
    for (const secret of [
      'SECRETSERIAL',
      'SECRETUNIT',
      'SECRETPLUG',
      'SECRETMETER',
      'SECRETID',
      '192.168.1.77',
    ]) {
      expect(shown).not.toContain(secret);
    }
    expect(shown).toContain('**REDACTED**');
    expect(shown).not.toMatch(/DeviceManagement/i);
  });

  it('stays when the card refreshes, and a second press replaces the link', () => {
    const k = kept();
    const { s, devices, result, url } = open(entry(dumpMeta(k)), {
      'bat-1': k,
    });
    devices.press('Exporteren');
    s.page.renderDevices(s.homey, { 'bat-1': entry(dumpMeta(k)) });
    expect(result.querySelector('textarea')!.value).toBe(k.text);
    s.byId('devices').press('Exporteren');
    expect(url.revokeObjectURL).toHaveBeenCalledWith('blob:1');
    expect(result.querySelectorAll('a')).toHaveLength(1);
  });

  it('brings the result into view: it stands under all batteries', () => {
    const k = kept();
    const { devices, result } = open(entry(dumpMeta(k)), { 'bat-1': k });
    const scroll = vi.fn();
    (result as unknown as { scrollIntoView: unknown }).scrollIntoView = scroll;
    devices.press('Exporteren');
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
  });

  it('names the file after the text it holds (a press in between)', () => {
    const newer = kept({ at: '2026-12-17T10:05:00.000Z' });
    const { devices, result } = open(entry(dumpMeta(kept())), {
      'bat-1': newer,
    });
    devices.press('Exporteren');
    expect(
      (result.querySelector('a') as unknown as { download: string }).download
    ).toBe(`diagnose-thuisaccu-${fileTime('2026-12-17T10:05:00.000Z')}.json`);
  });

  it('a cut dump says what is missing', () => {
    const k = kept({
      cut: ['data.last_poll', 'data.control_registers'],
      fullBytes: 250_000,
    });
    const { devices, result } = open(entry(dumpMeta(k)), { 'bat-1': k });
    devices.press('Exporteren');
    expect(plain(result.textContent)).toContain(
      'Te groot voor de export: last_poll, control_registers weggelaten (het geheel was 250 kB).'
    );
    const all = kept({ cut: ['all'], fullBytes: 3_000_000 });
    const second = open(entry(dumpMeta(all)), { 'bat-1': all });
    second.devices.press('Exporteren');
    expect(plain(second.result.textContent)).toContain(
      'Te groot voor de export (3000 kB): alleen de grootte is bewaard.'
    );
  });

  it('an unusable file name from the settings becomes "accu"', () => {
    const k = kept({ file: '../x' });
    const { devices, result } = open(entry(dumpMeta(k)), { 'bat-1': k });
    devices.press('Exporteren');
    expect(
      (result.querySelector('a') as unknown as { download: string }).download
    ).toBe(`diagnose-accu-${fileTime(AT)}.json`);
  });

  it('the text gone (an old install, garbage): says to press again', () => {
    for (const dumps of [undefined, null, 'x', {}, { 'bat-1': { at: AT } }]) {
      const { devices, result } = open(entry(dumpMeta(kept())), dumps);
      devices.press('Exporteren');
      expect(result.textContent).toBe(nl('settings.diagexport.missing'));
    }
  });

  it('an error of Homey is shown', () => {
    const { s, devices, result } = open(entry(dumpMeta(kept())), {});
    (s.homey as { get: unknown }).get = (_k: string, cb: (e: string) => void) =>
      cb('App Not Ready');
    devices.press('Exporteren');
    expect(result.textContent).toBe(
      `${nl('settings.data.error')}: App Not Ready`
    );
  });

  it('without Blob (some web views) the text is still there to copy', () => {
    const k = kept();
    const { s, devices, result } = open(entry(dumpMeta(k)), { 'bat-1': k });
    delete s.page.Blob;
    delete s.page.URL;
    devices.press('Exporteren');
    expect(result.querySelector('a')).toBeNull();
    expect(result.querySelector('textarea')!.value).toBe(k.text);
  });
});

describe('the texts', () => {
  const texts = (lang: string) =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      }
    ).settings.diagexport!;

  it('exist in Dutch and English with the same keys and placeholders', () => {
    const nlTexts = texts('nl');
    const enTexts = texts('en');
    expect(Object.keys(enTexts)).toEqual(Object.keys(nlTexts));
    for (const key of Object.keys(nlTexts)) {
      const holes = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
      expect(holes(enTexts[key]!), key).toEqual(holes(nlTexts[key]!));
    }
  });

  it('name the button by its own title in that language', () => {
    const compose = JSON.parse(
      readFileSync('drivers/battery/driver.compose.json', 'utf8')
    ) as {
      capabilitiesOptions: Record<string, { title: Record<string, string> }>;
    };
    const title = compose.capabilitiesOptions['button.diagnostics']!.title;
    for (const key of ['none', 'missing']) {
      expect(texts('nl')[key]).toContain(`“${title.nl}”`);
      expect(texts('en')[key]).toContain(`“${title.en}”`);
    }
  });
});
