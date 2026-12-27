import { syncBuiltinESMExports } from 'node:module';
import vm from 'node:vm';
import { afterEach, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
});

/**
 * TEST_LOCALE=en-US: dates and numbers as on a computer set to that language.
 * A test that counts on the language of this computer is green here and red
 * on another one (0.6.4: "20:15" against "8:15:00 PM"). Works in the pages
 * too, which run in a world of their own. No language is also an empty list
 * (0.7.2: `toLocaleString([], …)` gave "Tue 20:00" in a Dutch table, unseen).
 */
const LOCALE = process.env.TEST_LOCALE;
if (LOCALE) {
  const patch = `(function (locale) {
    const none = l => l === undefined || (Array.isArray(l) && !l.length);
    const put = (proto, name) => {
      const own = proto[name];
      proto[name] = function (l, o) {
        return own.call(this, none(l) ? locale : l, o);
      };
    };
    put(Date.prototype, 'toLocaleString');
    put(Date.prototype, 'toLocaleDateString');
    put(Date.prototype, 'toLocaleTimeString');
    put(Number.prototype, 'toLocaleString');
    for (const name of ['DateTimeFormat', 'NumberFormat']) {
      const args = a => (none(a[0]) ? [locale, ...a.slice(1)] : a);
      Intl[name] = new Proxy(Intl[name], {
        apply: (f, self, a) => Reflect.apply(f, self, args(a)),
        construct: (f, a) => Reflect.construct(f, args(a)),
      });
    }
  })(${JSON.stringify(LOCALE)})`;
  vm.runInThisContext(patch);
  const create = vm.createContext;
  vm.createContext = ((...a: Parameters<typeof create>) => {
    const context = create(...a);
    vm.runInContext(patch, context);
    return context;
  }) as typeof create;
  syncBuiltinESMExports();
}
