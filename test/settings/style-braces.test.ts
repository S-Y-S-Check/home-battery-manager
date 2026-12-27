import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 0.5.6: the style block of the settings page closes every rule it
 * opens. A missing "}" swallows the rule after it, one too many drops it,
 * and the browser reports neither.
 */

/** The depth of the braces after each "}" or at the end; -1 = one too many. */
export function braceDepth(css: string): { end: number; min: number } {
  // Without comments and quoted texts (a "}" inside those opens nothing).
  const bare = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/"[^"\n]*"|'[^'\n]*'/g, '');
  let depth = 0;
  let min = 0;
  for (const ch of bare) {
    if (ch === '{') depth++;
    else if (ch === '}') min = Math.min(min, --depth);
  }
  return { end: depth, min };
}

const styleOf = (html: string): string =>
  html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));

describe('the style block of the settings page', () => {
  it('closes every rule: depth 0 at the end, never below 0', () => {
    const css = styleOf(readFileSync('settings/index.html', 'utf8'));
    expect(css.length).toBeGreaterThan(10_000);
    expect(braceDepth(css)).toEqual({ end: 0, min: 0 });
  });

  it('the count sees a missing and a doubled brace', () => {
    const ok = '@media (x) { .a { color: red; } } /* } */ .b { content: "}"; }';
    expect(braceDepth(ok)).toEqual({ end: 0, min: 0 });
    expect(braceDepth(ok.replace('} }', '}'))).toEqual({ end: 1, min: 0 });
    expect(braceDepth(ok.replace('} }', '} } }'))).toEqual({
      end: -1,
      min: -1,
    });
  });
});
