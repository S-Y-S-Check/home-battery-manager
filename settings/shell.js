/*
 * HbmShell (0.7.0): the five tabs, the sheets in them and the switch
 * Uitgebreid.
 *
 * Until 0.6.11 the page had fourteen tabs, each a section of its own
 * (tab-overview, tab-plan, ...). Those sections are still there: each is a
 * sheet now, and this file says under which of the five tabs it is. It draws
 * the tabs, the row of choices under them, the list of Instellen with how
 * each line stands, the line with the mode of the app and the switch.
 *
 *   HbmShell.sheet(name, anchor)  the sheet behind a name (an old tab too)
 *   HbmShell.sections(sheet)      the sections of the page on that sheet
 *   HbmShell.fullOf(key)          the part a fold belongs to that only
 *                                 Uitgebreid shows, or null
 *   HbmShell.states(t, d)         how each line of Instellen stands: pure
 *   HbmShell.open(states)         the sheets that ask for something: pure
 *   HbmShell.create({...})        draws it all; the page calls show(sheet,
 *                                 what had the focus), mode(kind), level(name)
 *                                 and rows(states)
 *   HbmShell.places()             every sheet with the taps that lead to it
 *   HbmShell.stay(sheet, yes)     Opnemen and Systeem: not left out now
 *
 * Eenvoudig hides nothing but the parts in FULL (owner, 24-12-2026: no
 * explanation may get lost): lists and numbers for who wants to know more.
 * Such a part has the attribute data-full with its name. One with a fault, a
 * question or a value of the user's own behind it gets data-needed as well,
 * and then it stays. What is hidden is named at the end of the sheet, with a
 * button that shows it.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5, as the rest of the page.
 */
(function (root) {
  'use strict';

  // The five tabs with their sheets. The first is what a tap on the tab
  // opens; Inzicht opens the one looked at last.
  var TABS = [
    ['today', ['overview']],
    ['steer', ['schedule']],
    ['insight', ['prices', 'battery', 'sun', 'appliances', 'report']],
    [
      'setup',
      [
        'setup',
        'settings',
        'sources',
        'contract',
        'fuse',
        'plugs',
        'notify',
        'record',
        'view',
        'backup',
      ],
    ],
    ['help', ['help', 'system']],
  ];
  // A sheet with more than one section of the page.
  var SECTIONS = { overview: ['overview', 'plan'] };
  // What else a sheet may be called: a tab until 0.6.11, or a tab of now.
  var NAMES = { plan: 'overview', today: 'overview', steer: 'schedule' };
  // Parts that got a sheet of their own: a jump to one of them (an id) goes
  // there, whatever tab the jump names.
  var MOVED = {
    pxSetup: 'contract',
    pxSetupFold: 'contract',
    tariffTitle: 'contract',
    tariff: 'contract',
    priceHelpTitle: 'contract',
    priceHelp: 'contract',
    grpFold: 'fuse',
    grpCard: 'fuse',
    applSetup: 'plugs',
    applDevices: 'plugs',
    applHidden: 'plugs',
    applMeters: 'plugs',
    applLamps: 'plugs',
    lampProbe: 'plugs',
    weekCard: 'view',
  };
  // What only Uitgebreid shows. The words are settings.shell.full_<name>.
  var FULL = [
    // Vandaag
    'now',
    'paper',
    'real',
    // Inzicht
    'steered',
    'perfect',
    'strategies',
    'figures',
    'values',
    'days',
    'models',
    'percent',
    // Instellen
    'losses',
    'plan',
    'sun',
    'trade',
    'cold',
    'more',
    'record',
    // Hulp
    'system',
  ];
  // The folds of the page among them, by the key the page keeps them under
  // (dsFold): the whole key, or what stands before the first : or |.
  var FOLDS = {
    planPaper: 'paper',
    planCompare: 'real',
    'eval-all': 'figures',
    'steer-all': 'figures',
    'px-cost-days': 'days',
    'px-store-days': 'days',
    'perfect:days': 'days',
    bal: 'values',
    'ps:eff': 'losses',
    'ps:plan': 'plan',
    'ps:solar': 'sun',
    'ps:trade': 'trade',
    'ps:cold': 'cold',
    'mb:set': 'more',
  };

  var ALL = [];
  var TAB_OF = {};
  TABS.forEach(function (x) {
    x[1].forEach(function (s) {
      ALL.push(s);
      TAB_OF[s] = x[0];
    });
  });
  var last = { insight: 'prices' }; // the sheet looked at last
  var simple = false; // Eenvoudig is on
  // Of the two sheets it leaves out: with something behind it, it stays.
  var stays = { record: false, system: false };

  function has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }
  function sheet(name, anchor) {
    if (anchor && has(MOVED, anchor)) return MOVED[anchor];
    if (has(last, name)) return last[name];
    if (has(NAMES, name)) return NAMES[name];
    return ALL.indexOf(name) >= 0 ? name : 'overview';
  }
  function sections(name) {
    return SECTIONS[name] || [name];
  }
  function fullOf(key) {
    var k = String(key);
    if (has(FOLDS, k)) return FOLDS[k];
    k = k.split(/[:|]/)[0];
    return has(FOLDS, k) ? FOLDS[k] : null;
  }
  // The button of a sheet: where it hangs differs, its id does not.
  function btnId(name) {
    return 'tabbtn-' + name;
  }
  // In Eenvoudig the two sheets it leaves out have no button (a link of the
  // page still opens them), unless there is something behind it.
  function places() {
    return ALL.filter(function (s) {
      return !simple || !has(stays, s) || stays[s];
    }).map(function (s) {
      var tab = TAB_OF[s];
      var first = tab === 'today' || tab === 'steer' ? s : tab;
      var taps = ['#' + btnId(first)];
      if (s !== first)
        taps.push(
          simple && s === 'system' ? '#helpSystem' : '#' + btnId(s)
        );
      return { key: s, taps: taps };
    });
  }
  function stay(name, yes) {
    stays[name] = !!yes;
  }

  // How each line of Instellen stands: [text, tone] by sheet. Tones: 'ok',
  // 'do' (something for the user to do), 'calm', 'now' (wrong at this moment;
  // it passes, so it is not counted), 'wait' while it is not read
  // and 'gone' when it could not be. t(key, map) gives a text; d is what the page read (see the page,
  // setupRead). Nothing is said of what is not known. A third value, true:
  // the user chose something there himself, so Eenvoudig keeps the line.
  function states(t, d) {
    var out = {};
    var wait = ['', 'wait'];
    var gone = [t('st_unread'), 'gone'];
    var known = function (x, f) {
      return x === undefined ? wait : x === null ? gone : f(x);
    };
    out.settings = known(d.plan, function (p) {
      if (d.ask) return [t('st_batt_ask'), 'do'];
      if (!p.chosen) return [t('st_batt_none'), 'do'];
      var kwh = t('st_batt', { kwh: p.kwh });
      return [p.model ? p.model + ', ' + kwh : kwh, 'ok'];
    });
    out.sources = known(d.meters, function (m) {
      if (!m.grid) return [t('st_meters_none'), 'do'];
      var text = t('st_meters', { n: m.filled, m: m.needed });
      return [text, m.filled === m.needed ? 'ok' : 'calm'];
    });
    out.contract = known(d.contract, function (c) {
      if (c.tax) return [t('st_contract_tax', { year: c.tax }), 'do'];
      // A new user: the step with the price formula is open.
      if (c.formula === false) return [t('st_contract_formula'), 'do'];
      // Chosen: the app is ready for it; the formula in Homey Energie still
      // has to change on that day.
      if (c.supplier)
        return c.ends
          ? [
              t('st_contract_both', { name: c.supplier, day: c.ends }),
              'calm',
            ]
          : [c.supplier, 'ok'];
      if (c.ends) return [t('st_contract_ends', { day: c.ends }), 'do'];
      return [t('st_contract_none'), 'calm'];
    });
    out.fuse = known(d.group, function (g) {
      if (!g.chosen) return [t('st_fuse_ask'), 'do'];
      if (g.shared && !g.plugs) return [t('st_fuse_plugs'), 'do'];
      if (g.shared && g.out) return [t('st_fuse_out'), 'do'];
      // 0.7.2: and the main connection of the house (never answered).
      if (g.mains === false) return [t('st_fuse_mains'), 'do'];
      if (!g.shared) return [t('st_fuse_own'), 'ok'];
      // 0.7.2: full right now. The app charges the battery slower for it: not
      // green, but nothing to do. When it cannot, or may not: 'now'.
      if (g.full)
        return [
          t('st_fuse_' + g.full),
          g.full === 'less' || g.full === 'stop' ? 'calm' : 'now',
        ];
      return [t('st_fuse', { a: g.amps }), 'ok'];
    });
    out.plugs = known(d.plugs, function (n) {
      if (!n) return [t('st_plugs_none'), 'calm'];
      return [t(n === 1 ? 'st_plugs_one' : 'st_plugs', { n: n }), 'ok'];
    });
    out.notify = known(d.notify, function (x) {
      return x.on
        ? [t('st_notify', { n: x.on, m: x.of }), 'ok']
        : [t('st_notify_off'), 'calm'];
    });
    out.record = known(d.record, function (r) {
      if (!r.on) return [t('st_record_off'), 'do'];
      // 0.7.1: nothing ticked: what the app needs itself, it records anyway.
      var text = r.n ? t('st_record', { n: r.n }) : t('st_record_need');
      return r.own ? [text, 'ok', true] : [text, 'ok'];
    });
    out.view = d.level
      ? [t('st_view_' + d.level, { day: d.day }), 'ok']
      : wait;
    // 0.7.2: in its own words (HbmBackup.row).
    out.backup = known(d.backup, function (x) {
      return x;
    });
    return out;
  }
  // The lines that ask for something, by sheet: they count for the line above
  // the list, and "Moet ik iets doen?" on Vandaag has the same ones.
  function open(st) {
    return Object.keys(st).filter(function (k) {
      return st[k][1] === 'do';
    });
  }
  // The line above the list: how many lines ask for something; null while
  // one of them is not read yet, and that not all could be read ('gone'). For a new user ({ n, m } in steps) the same
  // count as "Begin hier" on Vandaag and "Eerste stappen" on Hulp.
  function verdict(t, st, steps) {
    if (steps) return [t('steps', steps), 'go'];
    var tones = Object.keys(st).map(function (k) {
      return st[k][1];
    });
    if (tones.indexOf('wait') >= 0) return null;
    // One that could not be read: nobody knows whether all is set.
    if (tones.indexOf('gone') >= 0) return [t('some_unread'), 'calm'];
    var n = open(st).length;
    return n === 0
      ? [t('all_set'), 'ok']
      : [t(n === 1 ? 'to_do_one' : 'to_do', { n: n }), 'do'];
  }

  // Draws the shell in the page. p is what the page gives:
  //   doc, el(tag, text, class), t(key, map) for settings.shell, name(sheet)
  //   for the place in words, go(sheet), setLevel(name)
  function create(p) {
    var doc = p.doc;
    var t = p.t;
    var now = null; // the sheet that is open
    var byId = function (id) {
      return doc.getElementById(id);
    };
    var button = function (text, cls, press) {
      var b = p.el('button', text, cls);
      b.type = 'button';
      b.addEventListener('click', press);
      return b;
    };
    // A button that opens a sheet or a tab.
    var opener = function (name, text, cls) {
      var b = button(text, cls, function () {
        // The page may ask first: something typed is not saved.
        p.go(name);
      });
      b.id = btnId(name);
      b.setAttribute('data-tab', name);
      return b;
    };

    // The five tabs.
    var tabs = doc.querySelector('.tabs');
    tabs.setAttribute('aria-label', t('nav'));
    var tabBtn = {};
    TABS.forEach(function (x) {
      var first = x[0] === 'today' || x[0] === 'steer' ? x[1][0] : x[0];
      tabBtn[x[0]] = opener(first, t('tab_' + x[0]), 'sh-tab');
      tabs.appendChild(tabBtn[x[0]]);
    });

    // The mode of the app and the switch.
    var top = byId('shTop');
    var modeBtn = button('', 'sh-mode', function () {
      p.go('schedule');
    });
    modeBtn.id = 'shMode';
    modeBtn.hidden = true;
    var lamp = p.el('span', null, 'sh-lamp');
    var modeText = p.el('span', '');
    modeBtn.appendChild(lamp);
    modeBtn.appendChild(modeText);
    top.appendChild(modeBtn);
    var sw = button(t('level_full'), 'sh-switch', function () {
      p.setLevel(simple ? 'full' : 'simple');
    });
    sw.id = 'shLevel';
    sw.setAttribute('role', 'switch');
    sw.appendChild(p.el('i'));
    top.appendChild(sw);

    // Under the tabs: the choices of Inzicht and of Hulp, or the way back.
    var row = byId('shRow');
    var choices = {};
    // 0.7.2: a step of "Begin hier" on Vandaag opens a sheet of Instellen. Back
    // is back to the steps then: the list of Instellen does not know them, and
    // a new user stood there without knowing what came next.
    var backTo = 'setup';
    var back = button(t('back'), 'sh-back', function () {
      p.go(backTo);
    });
    back.id = 'shBack';
    row.appendChild(back);
    var title = p.el('h2', '', 'sh-title');
    row.appendChild(title);
    ['insight', 'help'].forEach(function (tab) {
      var box = p.el('div', null, 'sh-choice');
      box.setAttribute('role', 'group');
      box.setAttribute('aria-label', t('tab_' + tab));
      TABS.forEach(function (x) {
        if (x[0] !== tab) return;
        x[1].forEach(function (s) {
          // The tab itself has the id of its own sheet Hulp.
          var b = opener(s, t('sheet_' + s), 'sh-pick');
          if (s === tab) b.id = 'shPick-' + s;
          box.appendChild(b);
        });
      });
      choices[tab] = box;
      row.appendChild(box);
    });

    // The list of Instellen.
    var list = byId('setList');
    var stateOf = {};
    TABS[3][1].slice(1).forEach(function (s) {
      var b = opener(s, null, 'sh-line');
      var words = p.el('span', null, 'sh-line-t');
      words.appendChild(p.el('b', t('sheet_' + s)));
      words.appendChild(p.el('span', t('sub_' + s)));
      b.appendChild(words);
      stateOf[s] = p.el('span', '', 'sh-line-v');
      b.appendChild(stateOf[s]);
      if (s === 'record') b.setAttribute('data-full', 'record');
      list.appendChild(b);
    });

    // The keyboard and a screen reader stand on what was pressed. When that
    // goes out of sight (a line of the list, "Terug", a button in the text)
    // they would begin at the top of the page again.
    function inSight(x) {
      if (!x || !x.getClientRects || !x.getClientRects().length)
        return false;
      // What stands in a closed fold has a place all the same.
      for (var y = x; y.parentNode; y = y.parentNode) {
        var fold = y.parentNode;
        if (
          fold.tagName === 'DETAILS' &&
          !fold.open &&
          y.tagName !== 'SUMMARY'
        )
          return false;
      }
      return true;
    }
    function focusAt(x) {
      if (!/^(BUTTON|SUMMARY)$/.test(x.tagName))
        x.setAttribute('tabindex', -1);
      x.focus({ preventScroll: true });
    }
    function toSight(x) {
      if (x.scrollIntoView) x.scrollIntoView({ block: 'nearest' });
    }
    // To where the open sheet has its name: its title, the choice, or the tab.
    function focusName() {
      var tab = TAB_OF[now];
      var pick = choices[tab] && choices[tab].querySelector('.active');
      focusAt(!title.hidden ? title : inSight(pick) ? pick : tabBtn[tab]);
    }

    // The end of a sheet: what Eenvoudig leaves out here.
    // 0.7.2: one line with how many there are; the names behind it.
    var moreHome = byId('shMore');
    moreHome.className = 'sh-more sheet sh-end';
    var more = p.el('details');
    moreHome.appendChild(more);
    var moreLine = p.el('summary');
    moreLine.appendChild(p.el('span', t('more_short'), 'sh-name'));
    var moreN = p.el('span', '', 'sh-sum');
    moreLine.appendChild(moreN);
    more.appendChild(moreLine);
    var moreText = p.el('p', '', 'muted');
    more.appendChild(moreText);
    var moreBtn = button(t('more_go'), 'btn', function () {
      // The last of what comes into sight stands right above this button.
      var parts = [];
      hidden(parts);
      p.setLevel('full');
      var x = parts.filter(inSight).pop();
      if (!x) {
        // On Hulp: the choice Systeem, at the top.
        focusName();
        if (!row.hidden) toSight(row);
        return;
      }
      focusAt(
        (x.tagName === 'DETAILS' && x.querySelector('summary')) || x
      );
      toSight(x);
    });
    moreBtn.id = 'shMoreGo';
    more.appendChild(moreBtn);
    // Their names, each once; every part itself goes into the list parts.
    function hidden(parts) {
      var names = [];
      if (!simple || now === null) return names;
      sections(now).forEach(function (s) {
        var sec = byId('tab-' + s);
        sec.querySelectorAll('[data-full]').forEach(function (x) {
          var k = x.getAttribute('data-full');
          if (x.getAttribute('data-needed')) return;
          // Hidden for another reason, or inside a part that is named.
          for (var y = x; y && y !== sec; y = y.parentNode) {
            if (y.hidden) return;
            if (y === x) continue;
            if (
              y.getAttribute('data-full') &&
              !y.getAttribute('data-needed')
            )
              return;
          }
          // Once: the section of the plan stands inside that of Vandaag.
          if (parts && parts.indexOf(x) < 0) parts.push(x);
          if (names.indexOf(k) < 0) names.push(k);
        });
      });
      return names;
    }
    function moreSync() {
      var names = hidden();
      var text = names.length
        ? t('more', {
            list: names
              .map(function (k) {
                return t('full_' + k);
              })
              .join(', '),
          })
        : '';
      if (moreText.textContent !== text) moreText.textContent = text;
      moreN.textContent = t(names.length === 1 ? 'more_one' : 'more_n', {
        n: names.length,
      });
      moreHome.hidden = !names.length;
    }

    // came: the tab whose button opened this sheet, or null.
    function show(name, held, came) {
      var from = now;
      now = name;
      var tab = TAB_OF[name];
      if (has(last, tab)) last[tab] = name;
      Object.keys(tabBtn).forEach(function (k) {
        tabBtn[k].classList.toggle('active', k === tab);
        tabBtn[k].setAttribute(
          'aria-current',
          k === tab ? 'page' : 'false'
        );
      });
      // Large letters: the row slides, with the open tab in view.
      if (tabs.scrollWidth > tabs.clientWidth)
        tabs.scrollLeft = tabBtn[tab].offsetLeft - 40;
      back.hidden = tab !== 'setup' || name === 'setup';
      // "Doe dit nog" on Back-up is a list as well: he does the next line.
      backTo = /^(overview|backup)$/.test(came || '') ? came : 'setup';
      back.textContent = t(
        { setup: 'back', overview: 'back_today', backup: 'back_backup' }[
          backTo
        ]
      );
      title.hidden = back.hidden;
      title.textContent = back.hidden ? '' : t('sheet_' + name);
      Object.keys(choices).forEach(function (k) {
        // With one choice left there is nothing to choose.
        choices[k].hidden =
          k !== tab || (k === 'help' && simple && name === 'help');
        choices[k].querySelectorAll('button').forEach(function (b) {
          var on = b.getAttribute('data-tab') === name;
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', String(on));
        });
      });
      row.hidden =
        back.hidden && choices.insight.hidden && choices.help.hidden;
      moreSync();
      if (!held || held === doc.body || inSight(held)) return;
      // Back in the list: on the line that was opened, and that in view.
      var line = name === 'setup' && stateOf[from] && byId(btnId(from));
      if (!inSight(line)) return focusName();
      focusAt(line);
      toSight(line);
    }

    return {
      show: show,
      // After a question on the way here ("Save?"): its buttons are gone.
      found: function () {
        var at = doc.activeElement;
        if (!at || at === doc.body) focusName();
      },
      // How the app stands: 'steers', 'waits' or 'rests', in words. Null:
      // not known, and then nothing is said.
      mode: function (kind, text) {
        modeBtn.hidden = !text;
        lamp.className = 'sh-lamp sh-' + kind;
        if (modeText.textContent !== String(text || ''))
          modeText.textContent = text || '';
      },
      level: function (name) {
        simple = name === 'simple';
        doc.documentElement.classList.toggle('hbm-simple', simple);
        sw.setAttribute('aria-checked', String(!simple));
        if (now !== null) show(now);
      },
      rows: function (st, steps) {
        Object.keys(st).forEach(function (s) {
          stateOf[s].textContent = st[s][0];
          stateOf[s].className = 'sh-line-v sh-' + st[s][1];
        });
        // Off, or something of the user's own: not out of sight.
        stay('record', st.record[1] === 'do' || st.record[2] === true);
        needs(byId(btnId('record')), stays.record);
        var head = byId('setHead');
        var v = verdict(t, st, steps);
        head.hidden = !v;
        head.textContent = v ? v[0] : '';
        head.className = 'sh-head' + (v ? ' sh-' + v[1] : '');
        moreSync();
      },
      sync: moreSync,
    };
  }

  // Marks a part that only Uitgebreid shows; gives it back. A name that is
  // not in FULL marks nothing: better in sight than gone without a word.
  function only(node, name) {
    if (FULL.indexOf(name) >= 0) node.setAttribute('data-full', name);
    return node;
  }
  // A fault, a question or a value of the user's own: never hidden.
  function needs(node, yes) {
    if (node) node.setAttribute('data-needed', yes ? '1' : '');
    return node;
  }

  root.HbmShell = {
    TABS: TABS,
    SHEETS: ALL,
    MOVED: MOVED,
    FULL: FULL,
    FOLDS: FOLDS,
    sheet: sheet,
    tabOf: function (name) {
      return TAB_OF[name];
    },
    sections: sections,
    fullOf: fullOf,
    places: places,
    stay: stay,
    states: states,
    open: open,
    verdict: verdict,
    only: only,
    needs: needs,
    create: create,
  };
})(globalThis);
