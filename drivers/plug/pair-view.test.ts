import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

/**
 * 0.5.0: the script of the plug's pair view (pair/choose_plug.html)
 * in node:vm, with a small stand-in for the DOM and for Homey's pair API,
 * so the choices it offers and what it sends can be checked without a
 * browser (no jsdom in this project).
 */

const html = readFileSync(
  path.join(__dirname, 'pair/choose_plug.html'),
  'utf8'
);
const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';

class FakeEl {
  hidden = false;
  disabled = false;
  selected = false;
  // An accessor, not a field: a field would hide the select's accessor.
  private val = '';
  text = '';
  children: FakeEl[] = [];
  classes = new Set<string>();
  listeners: Record<string, (() => unknown)[]> = {};
  classList = {
    add: (...names: string[]): void => names.forEach(n => this.classes.add(n)),
    remove: (...names: string[]): void =>
      names.forEach(n => this.classes.delete(n)),
    toggle: (name: string, on: boolean): void =>
      void (on ? this.classes.add(name) : this.classes.delete(name)),
  };

  get value(): string {
    return this.val;
  }
  set value(v: string) {
    this.val = v;
  }
  get textContent(): string {
    return this.text;
  }
  set textContent(value: string) {
    this.text = value;
    if (value === '') this.children = [];
  }
  appendChild(child: FakeEl): void {
    this.children.push(child);
  }
  addEventListener(type: string, fn: () => unknown): void {
    (this.listeners[type] ??= []).push(fn);
  }
  async fire(type: string): Promise<void> {
    for (const fn of this.listeners[type] ?? []) await fn();
  }
}

/** A select: its value is that of the chosen option. */
class FakeSelect extends FakeEl {
  get options(): FakeEl[] {
    return this.children;
  }
  get selectedIndex(): number {
    const index = this.children.findIndex(o => o.selected);
    return index >= 0 ? index : this.children.length > 0 ? 0 : -1;
  }
  override get value(): string {
    return this.children[this.selectedIndex]?.value ?? '';
  }
  override set value(v: string) {
    for (const option of this.children) option.selected = option.value === v;
  }
}

interface Reply {
  options: { devAddr: number; label: string; disabled: boolean }[];
  message: string | null;
}

function open(answers: {
  batteries: { id: string; name: string }[];
  plugs: (batteryId: string) => Reply | Promise<Reply>;
  createDevice?: () => Promise<void>;
}) {
  const els: Record<string, FakeEl> = {
    'battery-group': new FakeEl(),
    battery: new FakeSelect(),
    'plug-group': new FakeEl(),
    plug: new FakeSelect(),
    none: new FakeEl(),
    message: new FakeEl(),
    'btn-next': new FakeEl(),
  };
  els['plug-group']!.hidden = true;
  els.none!.hidden = true;
  els.message!.hidden = true;
  els['btn-next']!.disabled = true;

  const emitted: { event: string; data: unknown }[] = [];
  const homey = {
    emit: vi.fn(async (event: string, data: unknown) => {
      emitted.push({ event, data });
      if (event === 'list_batteries') return answers.batteries;
      if (event === 'list_plugs') {
        return answers.plugs((data as { id: string }).id);
      }
      if (event === 'plug_selected') return { name: 'Thuisaccu stekker' };
      return undefined;
    }),
    createDevice: vi.fn(answers.createDevice ?? (async () => undefined)),
    done: vi.fn(),
    alert: vi.fn(),
    __: (key: string): string => key,
  };
  const document = {
    getElementById: (id: string): FakeEl => els[id]!,
    createElement: (): FakeEl => new FakeEl(),
  };
  vm.runInNewContext(script, { document, Homey: homey, String, Number });
  return { els, homey, emitted };
}

const settle = (): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, 0));

const TWO: Reply = {
  options: [
    { devAddr: 101, label: 'Stekker 1 · nu 35 W · aan', disabled: false },
    { devAddr: 120, label: 'Stekker 2 · al toegevoegd', disabled: true },
  ],
  message: null,
};

describe('plug pair view', () => {
  it('offers the plugs of the first battery and adds the chosen one', async () => {
    const { els, homey, emitted } = open({
      batteries: [{ id: 'b1', name: 'Thuisaccu' }],
      plugs: () => TWO,
    });
    await settle();

    const plug = els.plug as FakeSelect;
    expect(plug.options.map(o => [o.value, o.textContent, o.disabled])).toEqual(
      [
        ['101', 'Stekker 1 · nu 35 W · aan', false],
        ['120', 'Stekker 2 · al toegevoegd', true],
      ]
    );
    expect(plug.value).toBe('101');
    expect(els['plug-group']!.hidden).toBe(false);
    expect(els.message!.hidden).toBe(true);
    expect(els['btn-next']!.disabled).toBe(false);

    await els['btn-next']!.fire('click');
    expect(emitted.at(-1)).toEqual({
      event: 'plug_selected',
      data: { id: 'b1', devAddr: 101 },
    });
    expect(homey.createDevice).toHaveBeenCalledWith({
      name: 'Thuisaccu stekker',
    });
    expect(homey.done).toHaveBeenCalled();
  });

  it('says so when the battery reports no plug', async () => {
    const { els } = open({
      batteries: [{ id: 'b1', name: 'Thuisaccu' }],
      plugs: () => ({ options: [], message: 'Deze accu meldt geen stekker.' }),
    });
    await settle();

    expect(els['plug-group']!.hidden).toBe(true);
    expect(els.message!.hidden).toBe(false);
    expect(els.message!.textContent).toBe('Deze accu meldt geen stekker.');
    expect(els['btn-next']!.disabled).toBe(true);
  });

  it('keeps continue off when every plug was already added', async () => {
    const { els } = open({
      batteries: [{ id: 'b1', name: 'Thuisaccu' }],
      plugs: () => ({
        options: [TWO.options[1]!],
        message: 'Alle stekkers van deze accu zijn al toegevoegd.',
      }),
    });
    await settle();

    expect(els['plug-group']!.hidden).toBe(false);
    expect(els.message!.hidden).toBe(false);
    expect(els['btn-next']!.disabled).toBe(true);
  });

  it('asks to add a battery first when there is none', async () => {
    const { els, emitted } = open({ batteries: [], plugs: () => TWO });
    await settle();

    expect(els['battery-group']!.hidden).toBe(true);
    expect(els.none!.hidden).toBe(false);
    expect(emitted.map(e => e.event)).toEqual(['list_batteries']);
  });

  it('reloads on another battery and ignores a late answer for the first', async () => {
    let releaseFirst: (reply: Reply) => void = () => undefined;
    const { els } = open({
      batteries: [
        { id: 'b1', name: 'Thuisaccu' },
        { id: 'b2', name: 'Tweede accu' },
      ],
      plugs: id =>
        id === 'b1'
          ? new Promise<Reply>(resolve => (releaseFirst = resolve))
          : { options: [], message: 'Deze accu meldt geen stekker.' },
    });
    await settle();

    (els.battery as FakeSelect).value = 'b2';
    await els.battery!.fire('change');
    releaseFirst(TWO);
    await settle();

    expect((els.plug as FakeSelect).options).toHaveLength(0);
    expect(els.message!.textContent).toBe('Deze accu meldt geen stekker.');
    expect(els['btn-next']!.disabled).toBe(true);
  });

  it('shows the error and lets the user try again when adding fails', async () => {
    const { els, homey } = open({
      batteries: [{ id: 'b1', name: 'Thuisaccu' }],
      plugs: () => TWO,
      createDevice: async () => {
        throw new Error('Deze stekker is al toegevoegd.');
      },
    });
    await settle();

    await els['btn-next']!.fire('click');
    expect(homey.alert).toHaveBeenCalledWith('Deze stekker is al toegevoegd.');
    expect(homey.done).not.toHaveBeenCalled();
    expect(els['btn-next']!.classes.has('is-loading')).toBe(false);
    expect(els['btn-next']!.disabled).toBe(false);
  });

  it('shows the error of the driver when the list cannot be read', async () => {
    const { els } = open({
      batteries: [{ id: 'b1', name: 'Thuisaccu' }],
      plugs: () => {
        throw new Error('Die accu is niet meer beschikbaar.');
      },
    });
    await settle();

    expect(els.message!.textContent).toBe('Die accu is niet meer beschikbaar.');
    expect(els['btn-next']!.disabled).toBe(true);
  });
});

// 0.6.7: the two pages in front of and next to it.

const page = (name: string): { html: string; script: string } => {
  const text = readFileSync(path.join(__dirname, 'pair', name), 'utf8');
  return {
    html: text,
    script: /<script[^>]*>([\s\S]*?)<\/script>/.exec(text)?.[1] ?? '',
  };
};
const words = (lang: 'nl' | 'en'): unknown =>
  JSON.parse(
    readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
  );
const wordAt = (lang: 'nl' | 'en', key: string): unknown =>
  key
    .split('.')
    .reduce<unknown>(
      (at, part) => (at as Record<string, unknown> | undefined)?.[part],
      words(lang)
    );

describe('the pages of the plug pairing', () => {
  const PAGES = ['start.html', 'choose_plug.html', 'choose_direct.html'];

  it('are the ones in the driver json, the start page first', () => {
    const compose = JSON.parse(
      readFileSync(path.join(__dirname, 'driver.compose.json'), 'utf8')
    ) as { pair: { id: string }[] };
    expect(compose.pair.map(({ id }) => `${id}.html`)).toEqual(PAGES);
  });

  it.each(PAGES)('%s: every text exists in both languages', name => {
    const { html: text } = page(name);
    const keys = [
      ...text.matchAll(/data-i18n="([^"]+)"/g),
      ...text.matchAll(/Homey\.__\('([^']+)'\)/g),
    ].map(match => match[1]!);
    expect(keys.length).toBeGreaterThan(3);
    for (const key of keys) {
      expect(typeof wordAt('nl', key), key).toBe('string');
      expect(typeof wordAt('en', key), key).toBe('string');
    }
  });

  it('say the safety of "http" before the plug can be added', () => {
    expect(page('choose_direct.html').html).toContain(
      'data-i18n="pair.plug.direct.safety"'
    );
    const nl = wordAt('nl', 'pair.plug.direct.safety') as string;
    const en = wordAt('en', 'pair.plug.direct.safety') as string;
    expect(nl).toMatch(/geen wachtwoord.*Elk apparaat op je thuisnetwerk/s);
    expect(en).toMatch(/no password.*Any device on your home network/s);
    expect(wordAt('nl', 'pair.plug.start.battery')).toContain('aanbevolen');
  });

  it('the start page leads to both ways', () => {
    const els: Record<string, FakeEl> = {
      'btn-battery': new FakeEl(),
      'btn-direct': new FakeEl(),
    };
    const showView = vi.fn();
    vm.runInNewContext(page('start.html').script, {
      document: { getElementById: (id: string): FakeEl => els[id]! },
      Homey: { showView },
    });
    void els['btn-battery']!.fire('click');
    void els['btn-direct']!.fire('click');
    expect(showView.mock.calls).toEqual([['choose_plug'], ['choose_direct']]);
  });
});

describe('the page for a plug that is read directly', () => {
  interface DirectReply {
    options: { key: string; label: string; disabled: boolean }[];
    message: string | null;
  }

  function openDirect(
    list: () => DirectReply | Promise<DirectReply>,
    select: () => unknown = () => ({ name: 'Smart Socket' })
  ) {
    const els: Record<string, FakeEl> = {
      'plug-group': new FakeEl(),
      plug: new FakeSelect(),
      searching: new FakeEl(),
      message: new FakeEl(),
      host: new FakeEl(),
      port: new FakeEl(),
      'btn-add': new FakeEl(),
    };
    els['plug-group']!.hidden = true;
    els.message!.hidden = true;
    els.port!.value = '80';
    const emitted: { event: string; data: unknown }[] = [];
    const homey = {
      emit: vi.fn(async (event: string, data: unknown) => {
        emitted.push({ event, data });
        return event === 'list_direct' ? list() : select();
      }),
      createDevice: vi.fn(async () => undefined),
      done: vi.fn(),
      alert: vi.fn(),
      __: (key: string): string => key,
    };
    vm.runInNewContext(page('choose_direct.html').script, {
      document: {
        getElementById: (id: string): FakeEl => els[id]!,
        createElement: (): FakeEl => new FakeEl(),
      },
      Homey: homey,
      String,
      Number,
    });
    return { els, homey, emitted };
  }

  const FOUND: DirectReply = {
    options: [
      { key: 'aa', label: 'Smart Socket 1 · al toegevoegd', disabled: true },
      { key: 'bb', label: 'Smart Socket 2 · nu 35 W', disabled: false },
    ],
    message: null,
  };

  it('picks the first plug that is not added yet', async () => {
    const { els, homey, emitted } = openDirect(() => FOUND);
    await settle();
    expect(els.searching!.hidden).toBe(true);
    expect(els['plug-group']!.hidden).toBe(false);
    expect((els.plug as FakeSelect).value).toBe('bb');

    await els['btn-add']!.fire('click');
    expect(emitted.at(-1)).toEqual({
      event: 'direct_selected',
      data: { key: 'bb' },
    });
    expect(homey.createDevice).toHaveBeenCalledWith({ name: 'Smart Socket' });
    expect(homey.done).toHaveBeenCalled();
  });

  it('a typed address goes before the list', async () => {
    const { els, emitted } = openDirect(() => FOUND);
    await settle();
    els.host!.value = ' 192.168.1.20 ';
    await els['btn-add']!.fire('click');
    expect(emitted.at(-1)!.data).toEqual({ host: '192.168.1.20', port: '80' });
  });

  it('says why nothing was found, and asks for an address', async () => {
    const { els, homey, emitted } = openDirect(() => ({
      options: [],
      message: 'Geen Smart Socket gevonden.',
    }));
    await settle();
    expect(els['plug-group']!.hidden).toBe(true);
    expect(els.message!.textContent).toBe('Geen Smart Socket gevonden.');
    await els['btn-add']!.fire('click');
    expect(homey.alert).toHaveBeenCalledWith(
      'pair.plug.direct.choice_required'
    );
    expect(emitted).toHaveLength(1);
  });

  it('shows the sentence of the driver when the plug refuses', async () => {
    const { els, homey } = openDirect(
      () => FOUND,
      () => {
        throw new Error('De verbinding wordt geweigerd.');
      }
    );
    await settle();
    await els['btn-add']!.fire('click');
    expect(homey.alert).toHaveBeenCalledWith('De verbinding wordt geweigerd.');
    expect(homey.createDevice).not.toHaveBeenCalled();
    expect(els['btn-add']!.classes.has('is-loading')).toBe(false);
  });
});
