/*
 * HbmBackup (0.7.2): the sheet Back-up of Instellen. All of the app in one
 * file, a look whether such a file is good, and putting it back.
 *
 *   HbmBackup.row(w, v)       the line in the list of Instellen: pure
 *   HbmBackup.day(w, x)       the line on Vandaag: pure
 *   HbmBackup.card(w, v, me)  what goes on, or how it ended: pure
 *   HbmBackup.parts(w, v, me) the parts under it: pure
 *   HbmBackup.know(w, v, full)  "Goed om te weten": pure
 *   HbmBackup.head(bytes, size) what is wrong with a file, as far as its
 *                             first bytes tell: pure; null: nothing
 *   HbmBackup.create({...})   draws the sheet and does the work; the page
 *                             calls show() when it opens, look() every
 *                             minute, draw() when something around it changed
 *
 * v is the answer of GET /backup (lib/backup/types.ts): codes, numbers and
 * names. The sentences are made here, from settings.backup; w has what that
 * takes: t(key, map), num(x, decimals), eur(x), day(date, year), clock(ms)
 * and restart, how the app is started again. me is what this page knows:
 *
 *   role     'frame' (in Homey), 'tab' (the wide window) or 'app' (a phone)
 *   door     can a wide window be opened here: 'open', 'phone' (no room for
 *            it), or why not ('address', 'reach'); undefined: not known yet
 *   tap      how far he is: 'restore', 'undo' or 'forget' was pressed
 *   got      so many bytes came in or went out here
 *   sends    this page sends that file; idle: nobody does
 *   opened   the window that saves it was opened from here
 *
 * The file goes to Homey in parts, one at a time, and every answer says how
 * far it is; so nothing else is asked meanwhile. A part that is refused goes
 * again in smaller ones, and without an answer it is tried until there is
 * one. The way back is only for the wide window: a page in the frame of Homey
 * can not save a file. 0.7.3: making one works in Homey as well; its button to
 * save opens that window, which fetches the file and saves it by itself.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5 plus Promise, as the rest of
 * the page.
 */
(function (root) {
  'use strict';

  var MAGIC = 'HBM-BACK-UP ';
  var FORM = 1; // the shape of the file this app knows
  var SCHEMA = 1; // and of the database in it (lib/db/sqlite-storage.ts)
  var HEAD = 8192; // the label stands in its first bytes
  // Nobody knows how much a Homey takes at once.
  var PARTS = [262144, 65536, 16384];
  var LARGER = 12; // so many small ones went well: a larger one again
  var ANSWER_MS = 20000; // no answer by then: asked again
  // What the wide window asks waits in the line of the page in Homey, that is
  // out of sight then (settings/wide.js).
  var LINE_MS = 60000;
  var AGAIN_MS = 3000; // after no answer, and while the app starts
  var BUSY_MS = 1000; // while the app works on it
  var SEND_MS = 2000; // while another screen sends
  var WAIT_MS = 5000; // while it waits for something
  // Nothing came in for so long: nobody sends. Homey itself gives a part up
  // after ten seconds, and from out of sight or from afar it goes slowly.
  var IDLE_MS = 10000;
  var AWAY_MS = 180000; // the app starts again: no longer than this

  // ---- words --------------------------------------------------------
  function days(w, n) {
    return n === 1 ? w.t('day_1') : w.t('day_n', { n: w.num(n) });
  }
  // With the years only when there are two of them.
  function span(w, s) {
    var years = s.from.slice(0, 4) !== s.to.slice(0, 4);
    return {
      days: days(w, s.days),
      from: w.day(s.from, years),
      to: w.day(s.to, years),
    };
  }
  function moment(w, s, year) {
    return w.day(s, year) + (year ? ', ' : ' ') + s.slice(11, 16);
  }
  function list(w, names) {
    var n = names.length;
    return n < 2
      ? names.join('')
      : names.slice(0, n - 1).join(', ') +
          ' ' +
          w.t('and') +
          ' ' +
          names[n - 1];
  }
  // "12 van 29 MB", and of a small one "0,1 van 0,3 MB".
  function mb(w, bytes, of) {
    var small = (of === undefined ? bytes : of) < 950000;
    return small
      ? w.num(Math.max(0.1, bytes / 1e6), 1)
      : w.num(bytes / 1e6);
  }
  function many(w, key, names) {
    return w.t(key + (names.length === 1 ? '_1' : '_n'), {
      names: list(w, names),
    });
  }
  function sum(w, s) {
    var kwh = w.num(s.kwh, 1);
    return s.eur === null
      ? w.t('sum_kwh', { kwh: kwh })
      : w.t('sum_eur', { kwh: kwh, eur: w.eur(s.eur) });
  }
  function faultText(w, f) {
    if (f.code === 'no_room')
      return w.t('fault_no_room', {
        need: w.num(Math.ceil(f.needMb)),
        free: w.num(Math.floor(f.freeMb)),
      });
    if (f.code === 'newer')
      return f.v
        ? w.t('fault_newer', { v: f.v })
        : w.t('fault_newer_form');
    if (f.code === 'half')
      return w.t('fault_half', { mb: mb(w, f.missingMb * 1e6) });
    if (f.code === 'other_zone')
      return w.t('fault_other_zone', { zone: f.zone });
    return w.t('fault_' + f.code);
  }
  // An answer that says how it stands; anything else is none.
  function fits(x) {
    return !!x && typeof x.can === 'string';
  }
  function first(all, test) {
    return all.filter(test)[0];
  }

  // ---- the line of Instellen, and the one on Vandaag ----------------
  // What is left for him to do: what goes by itself does not count.
  function left(r) {
    return ((r && r.todo) || []).filter(function (x) {
      return x.k !== 'counting';
    });
  }
  function onTrial(r) {
    return !!(r && r.trial && r.trial.step !== 'done');
  }
  // [text, tone], as HbmShell.states has them, or null: not read. 'do' counts
  // for "Nog 1 ding om te doen" above the list: only what stands on Vandaag as
  // well (day).
  function row(w, v) {
    if (!fits(v)) return null;
    if (v.can !== 'yes') return ['', 'calm'];
    var j = v.job;
    if (j && !j.fault) {
      if (j.step === 'ready') return [w.t('row_restart'), 'do'];
      if (j.step === 'made') return [w.t('row_made'), 'ok'];
      if (j.step === 'checked') return [w.t('row_checked'), 'ok'];
      return [
        j.pct === null
          ? w.t('row_work')
          : w.t('row_busy', { pct: w.num(j.pct) }),
        'calm',
      ];
    }
    var r = v.result;
    var n = left(r).length;
    if (onTrial(r))
      return [
        w.t('row_trial'),
        n || r.trial.step === 'late' ? 'do' : 'calm',
      ];
    if (r && r.did !== 'changed' && r.did !== 'undone')
      return [w.t('row_failed'), 'do'];
    if (n)
      return [
        n === 1 ? w.t('row_todo_1') : w.t('row_todo_n', { n: w.num(n) }),
        'do',
      ];
    return v.last
      ? [w.t('row_last', { date: w.day(v.last.madeAt) }), 'ok']
      : [w.t('row_none'), 'calm'];
  }
  function day(w, x) {
    var undo = x.of === 'undo' ? '_undo' : '';
    if (x.k === 'restart')
      return w.t('day_restart' + undo, { t: w.clock(x.untilMs) });
    if (x.k === 'todo' && x.live !== undefined)
      return x.live === null
        ? w.t('day_live')
        : w.t('day_live_from', { t: w.clock(x.live) });
    if (x.k === 'todo')
      return x.n === 1
        ? w.t('day_todo_1')
        : w.t('day_todo_n', { n: w.num(x.n) });
    return w.t('day_' + x.k + undo);
  }

  // ---- the card on top ----------------------------------------------
  // { key: which one it is, tone: 'ok', 'busy', 'do', 'bad', 'ask' or
  //   'calm', lines: a text, or [text, button, what it is about], how: a
  //   list under them, bar: 0 to 100, or null while that is not known (none:
  //   no bar), ask: the question above the choices, pick: the choices
  //   ('settings', or [{id, name}]), about: what the question is about,
  //   todo: [text, buttons, name of the line], buttons }
  function says(key, tone, lines, buttons, more) {
    var c = {
      key: key,
      tone: tone,
      lines: lines.filter(Boolean),
      buttons: buttons,
    };
    Object.keys(more || {}).forEach(function (k) {
      c[k] = more[k];
    });
    return c;
  }
  // Its first words, that say what it is, and the rest of that line. With a
  // bar "Ophalen: 12 van 29 MB." belongs together.
  function headOf(c, text) {
    var stop = c.bar === undefined ? /[.:?!](?=\s)/g : /[.?!](?=\s)/g;
    var at = -1;
    for (var n = c.key === 'ready' ? 2 : 1; n > 0; n--) {
      var m = stop.exec(text);
      at = m ? m.index + 1 : text.length;
    }
    return [text.slice(0, at), text.slice(at)];
  }
  // What it is without its colour. While something goes on there is a bar.
  var MARKS = { ok: '\u2713', do: '!', bad: '!', ask: '?' };

  function card(w, v, me) {
    var c = cardOf(w, v, me);
    if (!me.late) return c;
    // What was read before stays, and this with it.
    if (!c) return says('late', 'bad', [w.t('no_answer')], []);
    if (c.key !== 'away') c.lines.push(w.t('no_answer'));
    return c;
  }
  function cardOf(w, v, me) {
    if (me.fault)
      return says('fault', 'bad', [faultText(w, me.fault)], ['ok']);
    if (me.gone)
      return says('gone', 'bad', [w.t('gone_' + me.gone)], ['ok']);
    if (me.away)
      return says('away', 'busy', [w.t('restarting')], [], { bar: null });
    if (!v) return null;
    if (v.can === 'starting')
      return says('starting', 'busy', [w.t('starting')], [], {
        bar: null,
      });
    if (v.can !== 'yes')
      return says(
        v.can,
        v.can === 'no_data' ? 'bad' : 'calm',
        [w.t(v.can)],
        []
      );
    var j = v.job;
    // Nobody is busy when it is his own back-up that waits to be saved: he took
    // the one of last week from his downloads.
    if (me.other)
      return me.other === 'take' && j && j.step === 'made'
        ? says('other', 'do', [w.t('busy_made')], ['instead', 'cancel'])
        : says('other', 'do', [w.t('busy')], ['stop_that', 'cancel']);
    if (j && j.fault)
      return says('fault', 'bad', [faultText(w, j.fault)], ['ok']);
    if (j && j.kind === 'make') return making(w, j, me);
    if (j) return taking(w, v, me);
    if (me.tap === 'undo' && me.top) return undo(w, v);
    return v.result ? outcome(w, v) : null;
  }

  function making(w, j, me) {
    if (j.step === 'copy' || j.step === 'pack')
      return says(
        'make_' + j.step,
        'busy',
        [
          j.step === 'copy'
            ? w.t('make_copy')
            : w.t('make_pack', { pct: w.num(j.pct || 0) }),
          w.t(j.slow ? 'slow' : 'long'),
        ],
        ['stop'],
        { bar: j.pct }
      );
    var f = j.file;
    if (me.role !== 'tab') {
      var way = wide(w, me);
      var here = me.role === 'frame';
      if (here && me.door === 'open' && !me.opened)
        return says(
          'made',
          'ok',
          [w.t('made', size(w, f)), w.t('made_tab')],
          ['save', 'choose', 'not_now']
        );
      // Saved there, and that window closed: this one does not know that he
      // did. The next step is here: is what he saved good?
      if (here && me.door === 'open')
        return says(
          'made',
          'ok',
          [w.t('made_look')],
          ['choose', 'save', 'not_now']
        );
      return says(
        'made',
        'ok',
        (here
          ? [w.t('made_look'), w.t('made_not_yet')]
          : [w.t('made_wide')]
        ).concat(way.why),
        (here ? ['choose'] : []).concat(way.buttons, 'not_now')
      );
    }
    if (me.saved)
      return says(
        'saved',
        'ok',
        [w.t('saved_1', { file: f.name }), w.t('saved_2')],
        // Not there? Then once more.
        ['done', 'save']
      );
    if (me.got < f.size)
      return says(
        'fetch',
        'busy',
        [
          w.t('make_fetch', {
            got: mb(w, me.got, f.size),
            size: mb(w, f.size),
          }),
        ],
        ['stop'],
        { bar: (100 * me.got) / f.size }
      );
    return says(
      'made_here',
      'ok',
      [w.t('made', size(w, f))],
      ['save', 'not_now']
    );
  }
  function size(w, f) {
    var made = span(w, f.span);
    made.size = mb(w, f.size);
    return made;
  }
  // How a wide window opens from here, or why it does not.
  function wide(w, me) {
    if (me.role === 'app' || me.door === 'phone')
      return { why: [w.t('phone')], buttons: [] };
    if (me.door === 'address' || me.door === 'reach')
      return { why: [w.home(me.door)], buttons: ['home'] };
    return { why: [], buttons: me.door === 'open' ? ['wide'] : [] };
  }

  function taking(w, v, me) {
    var j = v.job;
    var f = j.found;
    if (j.step === 'receive') {
      // Where the file can be chosen again: not in every window.
      var again = { frame: 'take_same', tab: 'b_normal', app: 'phone' };
      return says(
        'receive',
        me.idle ? 'do' : 'busy',
        [
          w.t('take_send', {
            made: moment(w, j.madeAt, true),
            got: mb(w, me.got, j.size),
            size: mb(w, j.size),
          }),
          me.sends && w.t('take_stay'),
          me.idle && w.t(again[me.role]),
        ],
        me.idle && me.role === 'frame' ? ['choose', 'stop'] : ['stop'],
        { bar: (100 * me.got) / j.size }
      );
    }
    if (j.step === 'check' || j.step === 'merge')
      return says(
        j.step,
        'busy',
        [
          w.t(j.step === 'check' ? 'take_check' : 'merging', {
            pct: w.num(j.pct || 0),
          }),
          w.t(j.slow ? 'slow' : 'long'),
        ],
        ['stop'],
        { bar: j.pct }
      );
    if (j.step === 'ready')
      return says(
        'ready',
        'do',
        [
          w.t(j.kind === 'undo' ? 'undo_ready' : 'ready', {
            t: w.clock(j.untilMs),
          }),
        ],
        ['not_now'],
        { how: w.restart }
      );
    // What is in it: who is about to remove the app goes by this.
    var good = w.t('good', span(w, f.span));
    var later = f.later && w.t('good_later', { v: f.version });
    // Here he stands before he removes the app, and a battery that is steered
    // goes on with its last order then: nothing of the app can end it.
    var shadow = v.steers === 'live' && w.t('good_same_live');
    if (!f.adds)
      return says(
        'same',
        'ok',
        [good, w.t('good_same'), later, shadow],
        ['done']
      );
    if (me.tap === 'restore') return restore(w, v, me);
    return says('good', 'ok', [good, later], ['restore', 'only_look']);
  }

  // After "Terugzetten": the first thing that stands in the way, in this
  // order; with nothing left the question.
  function restore(w, v, me) {
    var f = v.job.found;
    var must = first(f.own, function (x) {
      return x.must;
    });
    if (must)
      return says(
        'must',
        'do',
        [w.t('need_battery'), w.t('need_name', { name: must.name })],
        ['look', 'cancel']
      );
    var q = first(f.own, function (x) {
      return x.state === 'ask';
    });
    if (q) return whichPlug(w, q);
    var gone = f.own
      .filter(function (x) {
        return x.state === 'missing';
      })
      .map(function (x) {
        return x.name;
      });
    if (gone.length && !me.without)
      return says(
        'missing',
        'do',
        [many(w, 'need_own', gone)],
        ['look', 'without', 'cancel']
      );
    if (v.steers) return steers(w, v);
    if (f.waitMs !== null) {
      var n = Math.max(1, Math.ceil(f.waitMs / 60000));
      return says(
        'wait',
        'busy',
        [n === 1 ? w.t('wait_1') : w.t('wait_n', { n: w.num(n) })],
        ['cancel']
      );
    }
    var hole = f.hole;
    var drops = f.drops && { at: w.day(f.drops) };
    // After "Zet die terug" the set that goes away is the one with all days of
    // then in it, and what the app measured since: that comes first.
    var after = drops && v.previous && v.previous.kind === 'after';
    return says(
      'question',
      'ask',
      [
        after ? w.t('ask_drops_after', drops) : w.t('ask_what'),
        hole &&
          w.t('ask_hole', {
            from: moment(w, hole.from),
            // Removed and installed again on one afternoon: the day once.
            to:
              hole.from.slice(0, 10) === hole.to.slice(0, 10)
                ? hole.to.slice(11, 16)
                : moment(w, hole.to),
          }),
      ]
        .concat(
          f.own
            .filter(function (x) {
              return x.said;
            })
            .map(function (x) {
              var words = x.now
                ? w.t('said', { old: x.name, new: x.now })
                : w.t('said_same', { name: x.name });
              return [words, 'wrong', x.id];
            })
        )
        .concat(drops && !after && w.t('ask_drops', drops)),
      ['go', 'cancel'],
      { ask: w.t('ask_settings'), pick: 'settings' }
    );
  }
  function whichPlug(w, q) {
    var one = q.choices.length === 1 ? q.choices[0] : null;
    return says(
      'plug:' + q.id,
      'ask',
      [
        !one
          ? w.t('ask_which', { old: q.name })
          : one.name === q.name
            ? w.t('ask_plug_same', { name: q.name })
            : w.t('ask_plug', { new: one.name, old: q.name }),
        // The plug that measured the battery: a wrong one spoils all of it.
        q.atBattery &&
          (one
            ? w.t('ask_battery_yes', { new: one.name })
            : w.t('ask_battery')),
      ],
      one ? ['yes', 'no'] : ['none', 'cancel'],
      one ? { about: q } : { about: q, pick: q.choices }
    );
  }
  // The app steers, or the battery did not say yet that it does it itself.
  function steers(w, v) {
    return v.steers === 'live'
      ? says('steers', 'do', [w.t('steers_live')], ['shadow', 'cancel'])
      : says('owed', 'busy', [w.t('steers_owed')], ['cancel']);
  }
  function undo(w, v) {
    if (v.steers) return steers(w, v);
    var p = v.previous;
    var key = p.kind === 'before' ? 'undo_before' : 'undo_after';
    return says(
      'undo',
      'ask',
      [w.t(key, { date: w.day(p.at) })],
      ['undo_go', 'cancel']
    );
  }
  function forget(w, v) {
    var p = v.previous;
    return says(
      'forget',
      'ask',
      [w.t('forget_' + p.kind, { date: w.day(p.at) })],
      ['forget_go', 'no']
    );
  }

  function outcome(w, v) {
    var r = v.result;
    if (r.did !== 'changed' && r.did !== 'undone')
      return says(
        r.did,
        'bad',
        [
          w.t(
            r.did +
              (r.did === 'expired' && r.of === 'undo' ? '_undo' : '')
          ),
        ],
        ['ok']
      );
    var lines = [];
    var facts = r.facts;
    if (r.to)
      lines.push(
        w.t(r.to.kind === 'before' ? 'undone_before' : 'undone_after', {
          date: w.day(r.to.at),
        })
      );
    if (facts) {
      var all = v.now ? v.now.days : 0;
      lines.push(
        w.t('back', span(w, facts.span)) +
          (all > facts.span.days
            ? ' ' + w.t('back_all', { all: w.num(all) })
            : '')
      );
    }
    if (r.settings === 'now') lines.push(w.t('back_now'));
    var differs = !!(facts && facts.file);
    if (facts)
      lines.push(
        differs
          ? w.t('back_differs', {
              days: days(w, facts.sum.days),
              sum: sum(w, facts.sum),
              file: sum(w, facts.file),
            })
          : // Nothing to count: the back-up is of the first day.
            facts.sum.days > 0 &&
              w.t('back_sum', {
                days: days(w, facts.sum.days),
                sum: sum(w, facts.sum),
              })
      );
    var step = r.trial ? r.trial.step : 'done';
    if (step === 'busy')
      lines.push(w.t('trial', { t: w.clock(r.trial.untilMs) }));
    if (step === 'late') lines.push(w.t('trial_late'));
    var wrong = differs || step === 'late';
    // Only what goes by itself is left: that is nothing to do.
    var list = left(r).length ? r.todo : [];
    r.todo.forEach(function (x) {
      if (!list.length) lines.push(todo(w, x)[0]);
    });
    return says(
      r.did,
      wrong ? 'bad' : 'ok',
      lines,
      wrong
        ? ['back']
        : step === 'done' && !left(r).length
          ? ['ok', 'today']
          : [],
      {
        todo: list.map(function (x) {
          return todo(w, x);
        }),
      }
    );
  }
  // One line of "Doe dit nog": [text, its buttons, which one it is].
  function todo(w, x) {
    var k = x.k;
    if (k === 'battery') {
      var how =
        x.mode === 'unknown'
          ? 'unknown'
          : x.watts === 0
            ? 'hold'
            : x.watts > 0
              ? 'charge'
              : 'give';
      var watts = w.num(Math.abs(x.watts));
      return [w.t('todo_battery_' + how, { w: watts }), ['self'], k];
    }
    if (k === 'limits')
      return [
        w.t('todo_limits', {
          name: x.name,
          a: w.num(x.is.chargeW),
          b: w.num(x.is.dischargeW),
          c: w.num(x.was.chargeW),
          d: w.num(x.was.dischargeW),
        }),
        ['limits', 'skip'],
        k,
      ];
    if (k === 'sets')
      return [
        w.t('todo_sets', {
          name: x.name,
          list: list(
            w,
            // "Poll-interval 20 s", "Basisregeling 6".
            x.was.map(function (s) {
              return w.t('set_' + s[0], { v: s[1] });
            })
          ),
        }),
        ['skip'],
        k,
      ];
    if (k === 'missing' || k === 'gone')
      return [many(w, 'todo_' + k, x.names), ['devices', 'skip'], k];
    if (k === 'hidden')
      return [
        w.t('todo_hidden', { names: list(w, x.names) }),
        ['skip'],
        k,
      ];
    if (k === 'unrecorded')
      return [
        w.t('todo_unrecorded', {
          names: x.more
            ? w.t('and_more', {
                names: x.names.join(', '),
                n: w.num(x.more),
              })
            : list(w, x.names),
        }),
        ['record', 'skip'],
        k,
      ];
    if (k === 'intervene')
      return [w.t('todo_intervene'), ['fuse', 'skip'], k];
    if (k === 'planned')
      return [
        w.t('todo_planned', {
          names: list(
            w,
            x.names.concat(
              x.night ? w.t('planned_night') : [],
              x.away ? w.t('planned_away') : []
            )
          ),
        }),
        ['skip'],
        k,
      ];
    if (k === 'counting')
      return [w.t('todo_counting', { days: days(w, x.days) }), [], k];
    return x.fromMs === null
      ? [w.t('todo_live'), ['steer', 'skip'], k]
      : [w.t('todo_live_from', { t: w.clock(x.fromMs) }), [], k];
  }

  // ---- the parts under it -------------------------------------------
  // [{ id, lines, tones, buttons }]; none while something goes on. A tone
  // per line: 'ok' and 'none' say how it stands, 'muted' what goes with it.
  function parts(w, v, me) {
    if (!v || v.can !== 'yes' || (v.job && !v.job.fault)) return [];
    var tab = me.role === 'tab';
    var way = wide(w, me);
    // Can it be made and saved from this window?
    var can = tab || (me.role === 'frame' && me.door === 'open');
    var unseen =
      v.made && w.t('a_unseen', { made: moment(w, v.made, true) });
    var save = {
      id: 'save',
      lines: [
        w.t('a_what'),
        v.last
          ? w.t('a_last', { made: moment(w, v.last.madeAt, true) })
          : v.made
            ? unseen
            : w.t(v.now === null ? 'a_empty' : 'a_none'),
      ],
      tones: ['', v.last ? 'ok' : 'none', 'muted', 'muted'],
      buttons: [],
    };
    if (v.last && v.made) save.lines.push(unseen);
    if (v.now !== null && !can && way.why[0] !== w.t('phone'))
      save.lines.push(w.t('a_wide'));
    if (me.role === 'app' || v.now !== null)
      save.lines = save.lines.concat(way.why);
    if (v.now !== null) save.buttons = can ? ['make'] : way.buttons;
    var out = [
      save,
      {
        id: 'look',
        lines: [
          w.t(me.role === 'app' ? 'phone' : tab ? 'b_normal' : 'b_what'),
        ],
        tones: [me.role === 'frame' ? '' : 'muted'],
        buttons: me.role === 'frame' ? ['choose'] : [],
      },
    ];
    var p = v.previous;
    if (p)
      out.push({
        id: 'back',
        lines: [
          w.t(p.kind === 'before' ? 'c_before' : 'c_after', {
            at: w.day(p.at),
            mb: mb(w, p.size),
          }),
        ],
        tones: [''],
        buttons: onTrial(v.result) ? ['undo'] : ['undo', 'forget'],
      });
    return out;
  }
  function know(w, v, full) {
    var out = [
      'd_home',
      'd_long',
      'd_merge',
      'd_after',
      'd_private',
      'd_same',
      'd_homey',
    ].map(function (k) {
      return w.t(k);
    });
    var c = full && v && v.cost;
    if (c)
      out.push(
        w.t('d_cost', {
          took:
            c.tookS < 90
              ? w.t(Math.round(c.tookS) === 1 ? 'took_s_1' : 'took_s', {
                  n: w.num(c.tookS),
                })
              : w.t('took_min', { n: w.num(c.tookS / 60) }),
          cpu: w.num(c.cpuS),
          mb: w.num(c.topMb),
          still: w.num(c.stillMs),
          n: w.num(c.warned),
        })
      );
    return out;
  }

  // ---- the first bytes of a file ------------------------------------
  // The page says these itself, before anything is sent; the app looks at
  // them as well (lib/backup/file.ts).
  function head(bytes, size) {
    var text = '';
    for (var i = 0; i < bytes.length; i++)
      text += String.fromCharCode(bytes[i]);
    // The table of an export, also after a visit to a spreadsheet.
    if (text.indexOf(MAGIC) !== 0)
      return {
        code: /^(\u00ef\u00bb\u00bf)?"?(time|id)"?[,;\t]/.test(text)
          ? 'export'
          : 'not_ours',
      };
    var one = text.indexOf('\n');
    var two = text.indexOf('\n', one + 1);
    if (one > 0 && Number(text.slice(MAGIC.length, one)) > FORM)
      return { code: 'newer', v: null };
    var label = null;
    try {
      label = JSON.parse(text.slice(one + 1, two));
    } catch (e) {
      void e; // no label: damaged
    }
    if (
      two < 0 ||
      !label ||
      label.app !== 'nl.syscheck.ems' ||
      typeof label.v !== 'string' ||
      typeof label.schema !== 'number' ||
      typeof label.bytes !== 'number'
    )
      return { code: 'damaged' };
    if (label.schema > SCHEMA) return { code: 'newer', v: label.v };
    var want = two + 1 + label.bytes;
    if (size < want)
      return { code: 'half', missingMb: (want - size) / 1e6 };
    return size > want ? { code: 'damaged' } : null;
  }

  // ---- bytes and base64 ---------------------------------------------
  function b64(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 32768)
      out += String.fromCharCode.apply(
        null,
        bytes.subarray(i, i + 32768)
      );
    return root.btoa(out);
  }
  function bytesOf(text) {
    var s = root.atob(text);
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  // p is what the page gives:
  //   doc, win, el(tag, text, class), w (the words, see above; and
  //                     home(k): settings.wide.home_<k>)
  //   role, door()      see me above; full(): Uitgebreid is on
  //   open()            the sheet is in sight, and can ask something
  //   get(path, done), ask(body, done), put(body, done)
  //                     GET, POST /backup, POST /backup/part
  //   wide(), home()    opens the wide window · where that can be done
  //   shadow(done)      sets the app to Schaduw; done(why it did not)
  //   go(name)          the button to another sheet, or null
  //   drawn()           hears that the sheet was drawn
  function create(p) {
    var w = p.w;
    var win = p.win;
    var v = null; // the last answer of the app
    var known = null; // and the last one that knew of the jobs
    var tap = null; // 'restore', 'undo', 'forget': how far he is
    var top = false; // "Ga terug" was pressed in the card on top
    var without = false; // "Ga verder zonder"
    var keep = 'backup'; // the settings to keep
    var fault = null; // of a file that is not sent
    var gone = null; // 'file' or 'made': went away without a word
    var opened = null; // the back-up whose window to save it was opened
    var note = null; // why the app is not on Schaduw
    var wish = null; // what he wanted, while another screen is busy
    var wanted = null; // the same, while there is no answer
    var soon = false; // looks again in a moment, whatever the pause is
    var left = false; // he ended the job here
    var busy = false; // a tap is under way
    var moved = false; // the keyboard goes along with it
    var asking = false;
    var fails = 0; // questions in a row without an answer
    var downAt; // since the first of them
    var turn = 0;
    var timer = null;
    var file = null; // the file he chose
    var send = null; // it goes to Homey now
    var still = {}; // how far a file is, and since when
    var got = null; // the wide window: the file that comes in
    var picker = null;
    var told = null;
    // What stands in each box.
    var drawn = { bkNow: {}, bkSave: {}, bkLook: {}, bkBack: {} };

    function id(x) {
      return p.doc.getElementById(x);
    }
    function now() {
      return win.Date.now();
    }
    // What goes on: a job that stopped by itself does not.
    function live(x) {
      var j = x && x.job;
      return j && !j.fault ? j : null;
    }
    function me() {
      var j = live(v);
      return {
        role: p.role,
        door: p.door(),
        tap: tap,
        top: top,
        without: without,
        fault: fault,
        gone: gone,
        other: wish && wish.do,
        saved: !!got && got.saved,
        got: got ? got.at : j && j.got,
        sends: !!send,
        opened: !!j && opened === j.id,
        idle: !send && now() - still.at >= IDLE_MS,
        away: away(j),
        late: p.open() && late(),
      };
    }
    // Ready to change over, and the app gives no answer: it starts again.
    function away(j) {
      return (
        !!j && j.step === 'ready' && fails > 1 && now() - downAt < AWAY_MS
      );
    }
    function late() {
      if (send) return send.late;
      return (!!got && got.late) || fails > (v ? 1 : 0);
    }

    // ---- asking ------------------------------------------------------
    // done(answer), once; an answer that comes too late is none.
    function once(ask, done) {
      var over = false;
      var end = function (err, x) {
        if (over) return;
        over = true;
        win.clearTimeout(watch);
        done(x); // with an error there is none
      };
      var watch = win.setTimeout(
        function () {
          end('no answer');
        },
        p.role === 'tab' ? LINE_MS : ANSWER_MS
      );
      ask(end);
    }
    function look() {
      // The answers to the parts say how far it is.
      if (!p.open() || send || asking || busy) return;
      asking = true;
      var mine = ++turn;
      once(
        function (end) {
          p.get('/backup', end);
        },
        function (x) {
          if (mine !== turn) return;
          asking = false;
          came(x);
          later();
        }
      );
    }
    // One tap: what he chose goes to the app, and the answer says how it
    // stands now.
    function ask(body, then) {
      busy = true;
      wish = wanted = note = null;
      turn++; // an older look does not count any more
      asking = false;
      waits();
      once(
        function (end) {
          p.ask(body, end);
        },
        function (x) {
          busy = false;
          var here = fits(x);
          if (here && x.no === 'busy') wish = body;
          // Did it come in? The next look tells.
          if (!here && /^(make|take)$/.test(body.do))
            wanted = { body: body, at: now() };
          came(x);
          if (then && here && !wish) then();
          later();
        }
      );
    }
    function came(x) {
      if (!fits(x)) {
        if (!fails) downAt = now();
        fails++;
        return draw();
      }
      fails = 0;
      take(x);
    }
    function take(x) {
      var was = live(known);
      var j = live(x);
      if (x.can === 'yes') {
        // It was there, and it is not any more: the app started again, or
        // its hour was over. Not when he ended it, or when it is of another
        // screen, or done.
        if (was && !x.job && !left && !wish && !(got && got.saved))
          if (when(x) === when(known)) gone = lost(was);
        left = false;
        known = x;
      }
      v = x;
      if (j) gone = null;
      if (!j || j.step !== 'checked') {
        if (tap === 'restore') tap = null;
        keep = 'backup';
      }
      if ((j || !x.previous) && tap !== 'restore') tap = null;
      if (!j) wish = null;
      if (got && (!j || j.id !== got.id)) drop();
      heard(j);
      if (j && j.step === 'made' && p.role === 'tab') bring(j);
      if (wanted && x.can === 'yes') {
        var b = wanted;
        wanted = null;
        if (j) begin();
        else if (now() - b.at < LINE_MS) return ask(b.body, begin);
      }
      draw();
    }
    // Of when the result is that stands there.
    function when(x) {
      return x.result ? x.result.atMs : null;
    }
    function lost(j) {
      if (j.kind === 'make') return 'made';
      return /^(receive|check|merge)$/.test(j.step) ||
        (j.step === 'checked' && j.found.adds)
        ? 'file'
        : null;
    }
    // Does another screen send this file, or nobody?
    function heard(j) {
      var is = j ? j.id + ' ' + j.got : '';
      if (still.is !== is) still = { is: is, at: now() };
    }
    // When it looks again: as long as something can change by itself.
    function later() {
      win.clearTimeout(timer);
      var ms = pause();
      if (ms !== null) timer = win.setTimeout(look, ms);
    }
    function pause() {
      if (fails || v.can === 'starting') return AGAIN_MS;
      if (soon) {
        soon = false;
        return BUSY_MS;
      }
      var j = live(v);
      if (j)
        return /^(copy|pack|check|merge)$/.test(j.step)
          ? BUSY_MS
          : j.step === 'receive'
            ? SEND_MS
            : WAIT_MS;
      // The battery says by itself what it does.
      var battery = ((v.result && v.result.todo) || []).some(
        function (x) {
          return x.k === 'battery';
        }
      );
      return onTrial(v.result) || battery || (v.steers && tap)
        ? WAIT_MS
        : null;
    }

    // ---- a file to Homey ---------------------------------------------
    function choose() {
      off(picker);
      var x = (picker = p.el('input'));
      x.type = 'file';
      // A phone does not know this kind of file: all would be grey there.
      if (!win.matchMedia('(pointer: coarse)').matches) x.accept = '.hbm';
      x.hidden = true;
      x.addEventListener('change', function () {
        var f = x.files && x.files[0];
        off(x);
        if (f) picked(f);
      });
      p.doc.body.appendChild(x);
      x.click();
    }
    function off(x) {
      if (x && x.parentNode) x.parentNode.removeChild(x);
    }
    function read(f, from, to) {
      return f
        .slice(from, to)
        .arrayBuffer()
        .then(function (buf) {
          return new Uint8Array(buf);
        });
    }
    function picked(f) {
      var see = function (bad) {
        fault = bad;
        draw();
      };
      moved = true;
      read(f, 0, HEAD).then(
        function (bytes) {
          var bad = head(bytes, f.size);
          if (bad) return see(bad);
          fault = null;
          file = f;
          var body = { do: 'take', head: b64(bytes), size: f.size };
          var j = live(v);
          // 0.7.3: what he just saved, to see whether it is good: not another
          // file, so no question; the new one needs not wait any more.
          if (j && j.step === 'made' && j.file.size === f.size)
            return stopThat(body);
          ask(body, begin);
        },
        function () {
          see({ code: 'damaged' });
        }
      );
    }
    function begin() {
      var j = live(v);
      if (!j || j.step !== 'receive') return;
      send = {
        id: j.id,
        at: j.got,
        size: file.size,
        file: file,
        part: 0, // which of PARTS
        most: 0, // the largest one that Homey takes
        good: 0,
        fails: 0,
        okAt: now(),
        late: false,
      };
      part(send);
      draw();
    }
    function part(s) {
      var to = Math.min(s.size, s.at + PARTS[s.part]);
      read(s.file, s.at, to).then(
        function (bytes) {
          if (send !== s) return;
          once(
            function (end) {
              p.put({ id: s.id, at: s.at, b64: b64(bytes) }, end);
            },
            function (x) {
              if (send === s) put(s, x);
            }
          );
        },
        function () {
          // The stick is out, or the file was changed: choose it again.
          if (send !== s) return;
          send = null;
          still = { is: s.id + ' ' + s.at, at: 0 };
          draw();
          later();
        }
      );
    }
    function put(s, x) {
      var at = x ? x.got : undefined;
      if (at === null) {
        send = null;
        return ended('file');
      }
      if (at > s.at) {
        s.at = at;
        s.okAt = now();
        s.fails = 0;
        s.late = false;
        // It went wrong once: that may be over by now.
        if (++s.good >= LARGER && s.part > s.most) {
          s.part--;
          s.good = 0;
        }
        v.job.got = at;
        if (at < s.size) {
          draw();
          return part(s);
        }
        // All of it: now the app looks whether it is good.
        send = null;
        draw();
        return look();
      }
      // Refused, or no answer: smaller, and then with a pause.
      if (at >= 0) s.at = at;
      if (!s.good && !s.fails && s.at) s.most = s.part + 1;
      s.good = 0;
      s.fails++;
      s.part = Math.min(PARTS.length - 1, s.part + 1);
      s.late = s.fails >= PARTS.length || now() - s.okAt > WAIT_MS;
      draw();
      win.setTimeout(
        function () {
          part(s);
        },
        s.late ? AGAIN_MS : 0
      );
    }
    // The app does not know that job any more.
    function ended(what) {
      gone = what;
      v.job = null;
      draw();
    }

    // ---- a file from Homey, in the wide window -------------------------
    function bring(j) {
      if (got) return;
      got = {
        id: j.id,
        at: 0,
        size: j.file.size,
        name: j.file.name,
        parts: [],
        late: false,
        saved: false,
      };
      next(got);
    }
    function next(g) {
      once(
        function (end) {
          p.get('/backup/part/' + g.id + '/' + g.at, end);
        },
        function (x) {
          if (got !== g) return;
          if (x && x.gone) return ended('made');
          var ok = !!x && x.at === g.at;
          g.late = !ok;
          if (ok) {
            var bytes = bytesOf(x.b64);
            g.parts.push(new win.Blob([bytes]));
            g.at += bytes.length;
          }
          draw();
          if (g.at >= g.size) {
            // Opened from Homey to save it: then it does so by itself, once.
            if (p.auto && p.auto()) save();
            return;
          }
          win.setTimeout(
            function () {
              if (got === g) next(g);
            },
            ok ? 0 : AGAIN_MS
          );
        }
      );
    }
    function drop() {
      if (got.url) win.URL.revokeObjectURL(got.url);
      got = null;
    }
    function save() {
      if (!got.url)
        got.url = win.URL.createObjectURL(
          new win.Blob(got.parts, { type: 'application/octet-stream' })
        );
      var a = p.el('a');
      a.href = got.url;
      a.download = got.name;
      p.doc.body.appendChild(a);
      a.click();
      off(a);
      got.saved = true;
      draw();
    }

    // ---- the buttons ---------------------------------------------------
    function end(body) {
      send = null;
      left = true;
      ask(body);
    }
    // about: what the button is about (a plug, a line of the list).
    function press(name, about) {
      if (busy) return;
      note = null;
      // With these three nothing changes here, not yet at least.
      var away = name === 'save' && p.role !== 'tab';
      moved = !away && !/^(wide|home|choose)$/.test(name);
      if (name === 'wide') p.wide();
      else if (name === 'home') p.home();
      else if (name === 'choose') choose();
      else if (away) {
        opened = v.job.id;
        p.wide(true);
        draw();
      } else if (name === 'save') save();
      else if (name === 'make') ask({ do: 'make' });
      else if (/^(stop|done|only_look|not_now)$/.test(name))
        end({ do: 'stop' });
      else if (/^(stop_that|instead)$/.test(name)) stopThat(wish);
      else if (name === 'ok') {
        if (fault || gone) {
          fault = gone = null;
          draw();
        } else end({ do: v.job ? 'stop' : 'seen' });
      } else if (name === 'look') {
        // The app asks Homey which devices there are now, and answers before
        // Homey did: what was just added is in the next answer.
        soon = true;
        ask({ do: 'look' });
      } else if (name === 'yes') link(about, about.choices[0].id);
      else if (name === 'none' || (name === 'no' && about))
        link(about, null);
      else if (name === 'wrong') ask({ do: 'ask', old: about });
      else if (name === 'go') {
        var body = { do: 'merge', settings: keep };
        if (without) body.without = true;
        ask(body);
      } else if (name === 'undo_go') ask({ do: 'undo' });
      else if (name === 'forget_go') ask({ do: 'forget' });
      else if (name === 'self' || name === 'limits') ask({ do: name });
      else if (name === 'skip') ask({ do: 'done', k: about });
      else if (name === 'shadow') shadow();
      else step(name);
    }
    function link(plug, to) {
      ask({ do: 'link', old: plug.id, to: to });
    }
    // The job of the other screen goes, and then what he wanted goes on.
    function stopThat(body) {
      left = true;
      ask({ do: 'stop' }, function () {
        if (/^(make|take)$/.test(body.do)) ask(body, begin);
      });
    }
    function shadow() {
      busy = true;
      waits();
      p.shadow(function (why) {
        busy = false;
        note = why;
        draw();
        look();
      });
    }
    // Nothing for the app: only how far he is.
    function step(name) {
      wish = null;
      if (name === 'without') without = true;
      else {
        without = false;
        top = name === 'back';
        tap = top
          ? 'undo'
          : name === 'cancel' || name === 'no'
            ? null
            : name;
      }
      draw();
      later();
    }

    // ---- drawing -------------------------------------------------------
    function waits() {
      ['bkNow', 'bkSave', 'bkLook', 'bkBack'].forEach(function (x) {
        id(x).classList.toggle('bk-wait', busy);
      });
    }
    function button(name, cls, about) {
      var b = p.go(name);
      if (b) return b;
      var text = name === 'home' ? w.home('go') : w.t('btn_' + name);
      b = p.el('button', text, cls);
      b.addEventListener('click', function () {
        press(name, about);
      });
      return b;
    }
    // The first one is what it is about; the way out, and what throws
    // something away, never is.
    function buttons(names, about) {
      var box = p.el('div', null, 'bk-btns');
      names.forEach(function (name, i) {
        var cls =
          name === 'skip'
            ? 'dv-link'
            : name === 'forget_go'
              ? 'btn btn-danger'
              : /^(stop|not_now|cancel|no|none|without)$/.test(name)
                ? 'btn btn-quiet'
                : i || /^(self|limits|undo)$/.test(name)
                  ? 'btn'
                  : 'btn btn-go';
        box.appendChild(button(name, cls, about));
      });
      return box;
    }
    function level(bar, pct) {
      var n = Math.max(0, Math.min(100, Math.round(pct)));
      bar.setAttribute('aria-valuenow', String(n));
      bar.childNodes[0].style.width = n + '%';
    }
    function barOf(c) {
      var bar = p.el('div', null, 'bk-bar');
      bar.setAttribute('role', 'progressbar');
      // "Inpakken", "Back-up van 12 maart 2027, 21:14".
      bar.setAttribute('aria-label', c.lines[0].split(/[:.](?=\s|$)/)[0]);
      bar.appendChild(p.el('i'));
      if (c.bar === null) bar.classList.add('bk-any');
      else {
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        level(bar, c.bar);
      }
      return bar;
    }
    function headLine(c, text) {
      var line = p.el('p', null, 'bk-head');
      if (MARKS[c.tone]) {
        var mark = p.el('span', MARKS[c.tone], 'bk-mark');
        mark.setAttribute('aria-hidden', 'true');
        line.appendChild(mark);
      }
      var words = p.el('span');
      headOf(c, text).forEach(function (x, i) {
        words.appendChild(p.el(i ? 'span' : 'b', x));
      });
      line.appendChild(words);
      return line;
    }
    // Another number in it: the same nodes.
    function reword(line, c, i, text) {
      if (i) {
        line.textContent = text;
        return;
      }
      var kids = line.childNodes;
      var words = kids[kids.length - 1];
      headOf(c, text).forEach(function (x, n) {
        words.childNodes[n].textContent = x;
      });
    }
    function lineOf(x) {
      if (typeof x === 'string') return p.el('p', x);
      var line = p.el('p', x[0] + ' ');
      line.appendChild(button(x[1], 'dv-link', x[2]));
      return line;
    }
    // The settings to keep, or which plug it is now.
    function choices(c) {
      var box = p.el('div', null, 'pills inline');
      if (c.pick !== 'settings') {
        c.pick.forEach(function (x) {
          var b = p.el('button', x.name, 'btn');
          b.addEventListener('click', function () {
            if (!busy) link(c.about, x.id);
          });
          box.appendChild(b);
        });
        return box;
      }
      box.setAttribute('role', 'radiogroup');
      box.setAttribute('aria-label', c.ask);
      ['backup', 'now'].forEach(function (x) {
        var on = keep === x;
        var label = p.el('label', null, 'pill' + (on ? ' on' : ''));
        var input = p.el('input');
        input.type = 'radio';
        input.name = 'bkKeep';
        input.value = x;
        input.checked = on;
        input.addEventListener('change', function () {
          keep = x;
        });
        label.appendChild(input);
        label.appendChild(p.el('span', w.t('ask_' + x)));
        box.appendChild(label);
      });
      return box;
    }
    function todos(c) {
      var all = p.el('ol', null, 'bk-todo');
      c.todo.forEach(function (x) {
        var li = p.el('li', null, 'bk-is-' + x[2]);
        li.appendChild(p.el('p', x[0]));
        if (x[1].length) li.appendChild(buttons(x[1], x[2]));
        all.appendChild(li);
      });
      return all;
    }
    // Who stands in a card with his keyboard stays there when another one
    // comes in its place.
    function empty(box) {
      if (box.contains(p.doc.activeElement)) moved = true;
      box.textContent = '';
    }
    // Draws card c in a box; true when it is another card. Is only a number
    // or a word different, then only that is changed: what he is about to
    // tap stays where it is.
    function fill(where, c) {
      var box = id(where);
      var was = drawn[where];
      var shape = JSON.stringify([
        c.tone,
        c.lines.map(function (x) {
          return typeof x === 'string' ? 0 : x;
        }),
        typeof c.bar,
        [c.key, c.how, c.ask, c.pick, c.todo, c.buttons],
      ]);
      if (was.shape === shape) {
        c.lines.forEach(function (x, i) {
          if (typeof x === 'string') reword(was.lines[i], c, i, x);
        });
        if (was.bar && c.bar !== null) level(was.bar, c.bar);
        return false;
      }
      empty(box);
      box.className = 'bk-card bk-' + c.tone;
      var is = (drawn[where] = { shape: shape, key: c.key });
      is.lines = c.lines.map(function (x, i) {
        var line = i ? lineOf(x) : headLine(c, x);
        box.appendChild(line);
        return line;
      });
      if (c.bar !== undefined) {
        is.bar = barOf(c);
        box.insertBefore(is.bar, is.lines[1]);
      }
      if (c.how) {
        var how = p.el('ul', null, 'bk-how');
        c.how.forEach(function (x) {
          how.appendChild(p.el('li', x));
        });
        box.appendChild(how);
      }
      if (c.ask) box.appendChild(p.el('p', c.ask, 'bk-ask-q'));
      if (c.pick) box.appendChild(choices(c));
      if (c.buttons.length) box.appendChild(buttons(c.buttons, c.about));
      if (c.todo && c.todo.length) {
        box.appendChild(p.el('h3', w.t('todo_title')));
        box.appendChild(todos(c));
      }
      return was.key !== c.key;
    }
    // A part under it, or nothing.
    function plain(where, x) {
      var box = id(where);
      var shape = x ? JSON.stringify([x.lines, x.buttons]) : '';
      if (drawn[where].shape === shape) return;
      drawn[where] = { shape: shape };
      empty(box);
      box.className = 'bk-part';
      if (!x) return;
      x.lines.forEach(function (s, i) {
        var tone = x.tones[i];
        var cls = /^(ok|none)$/.test(tone) ? 'bk-state bk-' + tone : tone;
        box.appendChild(p.el('p', s, cls));
      });
      if (x.buttons.length) box.appendChild(buttons(x.buttons));
    }
    function draw() {
      var m = me();
      var c = card(w, v, m);
      var all = {};
      parts(w, v, m).forEach(function (x) {
        all[x.id] = x;
      });
      // The question of a part stands where it was asked.
      var q = !all.back || top || !tap ? null : asked();
      if (note && (q || c)) (q || c).lines.push(note);
      var news = null; // the card that was not there yet
      if (!c) plain('bkNow', null);
      else if (fill('bkNow', c)) news = c;
      id('bkNow').hidden = !c;
      plain('bkSave', all.save);
      plain('bkLook', all.look);
      ['Save', 'Look', 'Back'].forEach(function (x) {
        id('bk' + x + 'Title').hidden = id('bk' + x).hidden =
          !all[x.toLowerCase()];
      });
      if (!q) plain('bkBack', all.back);
      else if (fill('bkBack', q)) news = q;
      if (news) tell(news.lines[0]);
      knows();
      waits();
      p.drawn();
      if (moved) toSight(q ? 'bkBack' : c ? 'bkNow' : null);
    }
    function asked() {
      return tap === 'forget' ? forget(w, v) : undo(w, v);
    }
    // Who does not see it hears which card came, not every percent. After
    // that it goes: it stands in the card already.
    function tell(text) {
      id('bkSay').textContent = text;
      win.clearTimeout(told);
      told = win.setTimeout(function () {
        id('bkSay').textContent = '';
      }, WAIT_MS);
    }
    function knows() {
      id('bkKnow').hidden = !v || v.can !== 'yes';
      var all = know(w, v, p.full());
      var shape = all.join();
      if (drawn.bkKnows === shape) return;
      drawn.bkKnows = shape;
      var box = id('bkKnows');
      box.textContent = '';
      all.forEach(function (s) {
        box.appendChild(p.el('li', s));
      });
    }
    // After a tap the keyboard goes along to what came in its place.
    function toSight(where) {
      moved = false;
      if (!p.open()) return;
      var x = where ? id(where).childNodes[0] : id('bkSaveTitle');
      x.setAttribute('tabindex', '-1');
      x.focus({ preventScroll: true });
      x.scrollIntoView({ block: 'nearest' });
    }

    return {
      // The sheet opens: what was read before stands there at once.
      show: function () {
        draw();
        look();
      },
      look: look,
      draw: draw,
      // The wide window had it meanwhile: what is gone since, went there.
      forget: function () {
        known = null;
      },
      // For the line "Terug naar hoe het was" in Eenvoudig: of when that
      // is, and whether a question of his stands in it.
      kept: function () {
        return v && v.previous ? w.day(v.previous.at) : '';
      },
      asks: function () {
        return !top && (tap === 'undo' || tap === 'forget');
      },
    };
  }

  root.HbmBackup = {
    FORM: FORM,
    SCHEMA: SCHEMA,
    PARTS: PARTS,
    row: row,
    day: day,
    card: card,
    parts: parts,
    know: know,
    head: head,
    create: create,
  };
})(globalThis);
