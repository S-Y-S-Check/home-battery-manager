import { afterEach, describe, expect, it } from 'vitest';
import { world } from '../../test/set-world';
import { SHADOW_SOURCE } from './shadow';
import { setTone } from './text-lang';

/**
 * 0.6.10: the plan message as the service sends it: the question with its
 * reason, and the sun of a day that is over or not.
 */

async function message(isDark: ((s: number) => boolean) | null) {
  const x = world();
  x.w.now = Date.parse('2026-12-05T16:05:30Z'); // 17:05 local
  x.settings.set('notifySettings', {
    kinds: { plan: { timeline: true, flow: false } },
    planHours: [17],
  });
  x.s.writeContext([
    {
      ts: Date.parse('2026-12-05T00:20:00Z') / 1000,
      source: SHADOW_SOURCE,
      key: 'forecast',
      value: JSON.stringify({ date: '2026-12-05', roof: [4000], dc: [] }),
    },
  ]);
  if (isDark) Object.assign(x.service, { darkFn: () => isDark });
  await x.service.runOnce();
  const said = x.said.filter(([k]) => k === 'plan').map(([, t]) => t);
  expect(x.service.status().lastError).toBeNull();
  expect(said).toHaveLength(1);
  return { text: said[0]!, status: x.service.status() };
}
const night = (from: string) => (s: number) =>
  s >= Date.parse(from) / 1000 || s < Date.parse('2026-12-05T07:00:00Z') / 1000;

afterEach(() => void setTone('plain'));

describe('the plan message of the service', () => {
  it('asks why, about the first block that is a choice', async () => {
    const { text, status } = await message(null);
    const b = status.plan!.blocks.find(q => q.a !== 'SELF')!;
    expect(b).toBeDefined();
    const reason = status.reasons![status.plan!.blocks.indexOf(b)]!;
    expect(text).toMatch(/ Waarom (laden|bewaren|ontladen)[^?]*\? [A-Z]/);
    if (b.a === 'HOLD') expect(text).toContain(`? ${reason} `);
    expect(text).not.toMatch(/\.\.|: \.| {2}/);
    setTone('fun');
    expect((await message(null)).text.match(/☀️|🔋/g)).toHaveLength(1);
  });

  it('the sun is still up, has set, or nobody knows', async () => {
    const still = 'De zon gaf vandaag tot nu toe 0,0 kWh: ';
    const over = 'De zon gaf vandaag 0,0 kWh: ';
    expect((await message(night('2026-12-05T19:00:00Z'))).text).toContain(
      still
    );
    expect((await message(night('2026-12-05T15:30:00Z'))).text).toContain(over);
    // Without the place of the panels no quarter is dark, not even midnight.
    expect((await message(() => false)).text).toContain(over);
    expect((await message(null)).text).toContain(over);
  });
});
