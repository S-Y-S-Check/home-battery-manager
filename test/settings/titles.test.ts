import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The owner asked for this three times (12-12, 19-12 and 26-12-2026: "helemaal
// blauw"); 0.7.0 had taken it away. Which titles have the line is seen in a
// browser; here only that the rule stays, and that it is navy.
const html = readFileSync('settings/index.html', 'utf8');
/** The rule whose list of selectors begins with `first`. */
const rule = (first: string, has: string): string => {
  const all = html.split('\n      }\n').filter(r => r.includes(first));
  return all.find(r => r.includes(has)) ?? '';
};

describe('the title of a topic', () => {
  it('is navy with a navy line under it, on every sheet and on Vandaag', () => {
    const line = rule('.sheet > :is(h2, h3),', 'border-image: linear-gradient');
    expect(line).toContain('var(--accent) 0 2.6em');
    expect(line).toContain('var(--accent-soft) 2.6em');
    expect(line).not.toContain('--brand-hi');
    for (const s of ['.help-group', '.td-head', '.td-wide h2', '.ov-card'])
      expect(line).toContain(s);
    const colour = rule(
      '.sheet > :is(h2, h3),',
      'color: var(--accent) !important'
    );
    for (const s of [
      '.help-group',
      '.td .td-head h2',
      '.ov-head:first-child h3',
    ])
      expect(colour).toContain(s);
  });
});
