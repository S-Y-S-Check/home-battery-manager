/*
 * HbmChange (0.7.0): one tap saves, with a way back.
 *
 * Until 0.6.11 a sheet had a button Opslaan. Now every tap goes to the app
 * at once (POST /page/change, lib/view/page-change.ts), and the line at the
 * bottom of the page says for eight seconds what happened, with "Terug".
 * This file keeps the taps in order, asks again when no answer comes, and
 * knows what that line says; the page draws it and knows the words.
 *
 *   var c = HbmChange.create({ post, later, never, now, draw, over, also })
 *                  over()     true when no answer can ever come any more
 *                  also(list, maybe) the words for taps that waited behind a
 *                             tap that came to nothing (their names). maybe:
 *                             they went along in the message of hurry(), so
 *                             that is not sure either
 *   c.send(job)    one tap. The taps go out one by one: the second waits for
 *                  the answer to the first. job = { key, name, parts, ... }:
 *                  parts      the places, or a function that gives them when
 *                             their turn has come (null: nothing to do)
 *                  say, done  (answer): the words, and the screen after it
 *                  failed     (why, answer, error): puts the old value back
 *                             on the screen and gives the words. Of its own
 *                             two reasons 'not_sent' is sure, 'no_answer'
 *                             is not (see below)
 *                  undone, redo, stuck  the same three for "Terug"
 *                  sure       (how it is now, about "Terug"?): given up, and
 *                             it is sure now that nothing was stored
 *                  unsure     (the same): given up, and nobody knows
 *   c.back()       "Terug": the last tap, and only that
 *   c.tell(line)   the page did something by itself: { text, bad, back }, and
 *                  word: what stands on the button instead of "Terug"
 *   c.line()       what the line says now, or null
 *   c.typing(field, leave, half), c.left(field), c.leave(field, goes),
 *   c.done(field, f)
 *                  a field that is being typed in: leave() saves it. At a
 *                  change the page says so with c.done; it is called here as
 *                  leave(true) when the field is left without one (typed
 *                  back, maybe: then there is nothing to save), by c.save()
 *                  when the page goes out of sight, and by c.flush() when
 *                  the sheet does. half(): what stands there is nothing yet,
 *                  or only the beginning of the number that is stored ("240"
 *                  of 2400). When it is the page that goes, that is not
 *                  saved: the field stays open, for who comes back. goes: the
 *                  page as a whole lost the keyboard, and not this field
 *   c.typedIn(box), c.calm(draw, name)
 *                  is somebody typing in there? Then what draws it anew
 *                  waits: the browser takes the field away with half a
 *                  number in it (Edge and Chrome then save that half,
 *                  Firefox drops it)
 *   c.hurry(taps)  the page closes, or goes out of sight for who knows how
 *                  long: what is being typed and the taps that still wait go
 *                  now, all in one message. taps: only those (the user looks
 *                  elsewhere, maybe at the button that closes the page)
 *   c.wrong(field, name, undo)
 *                  what was typed is no number: the field stays open
 *
 * No answer is not the same as "not saved". The same request is sent again
 * (it has a name of its own: the app counts it once), and after half a
 * minute the page gives it up: the old value comes back on the screen, and
 * the line says that it is not sure. From then on the app may not store it
 * any more, should it still come in: after that time (by) it does not, and
 * the next request, of a tap or only for this, names what was given up
 * (gone). The answer tells whether it had been stored after all, and then
 * the line says that. Did the app start again meanwhile, then it does not
 * know (unsure), and the page shows what is stored now.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5, as the rest of the page.
 */
(function (root) {
  'use strict';

  var ANSWER_MS = 8000; // no answer by then: asked again
  var RETRY_MS = [1500, 3000, 5000]; // an error: once more after this
  var GIVE_MS = 24000; // given up at the latest
  var ASK_MS = [5000, 15000]; // what was given up: asked after so long
  var ASKS = 40;
  var BUSY_MS = 700; // under way for longer than this: say so
  var BACK_MS = 8000; // how long "Terug" stands there
  var READ_MS = 90; // a long line stays longer: this much per letter
  var LONG_MS = 15000; // but not longer than this

  // The same value; the order of the fields does not count, and what is
  // left out is the same as nothing.
  function same(a, b) {
    if (a === b) return true;
    var no = function (x) {
      return x === null || x === undefined;
    };
    if (no(a) || no(b)) return no(a) && no(b);
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a) && a.length !== b.length) return false;
    return Object.keys(a)
      .concat(Object.keys(b))
      .every(function (k) {
        return same(a[k], b[k]);
      });
  }

  function staysMs(text) {
    return Math.max(
      BACK_MS,
      Math.min(LONG_MS, String(text || '').length * READ_MS)
    );
  }

  // o.post(body, done(err, answer)); o.later(f, ms) gives a handle for
  // o.never(handle); o.now() in ms; o.draw() when the line is another one.
  function create(o) {
    // A name for each request that no other page has.
    var page = '';
    while (page.length < 12)
      page += Math.floor(Math.random() * 36).toString(36);
    var count = 0;
    function name() {
      count += 1;
      return page + '-' + count;
    }
    var queue = [];
    var flying = null;
    var skew = null; // the clock of the app minus the one here
    var gone = []; // given up, and the app has not heard of it
    var asks = 0;
    var asking = null;
    var line = null;
    var lineTimer = null;
    var last = null; // what "Terug" takes back
    var open = []; // fields that are being typed in, or that are wrong
    var calm = []; // what waits until nobody types

    function show(next, ms) {
      if (lineTimer !== null) o.never(lineTimer);
      lineTimer = null;
      doubtful = null;
      line = next;
      if (next && ms)
        lineTimer = o.later(function () {
          lineTimer = null;
          line = null;
          last = null;
          o.draw();
        }, ms);
      o.draw();
    }
    function dead() {
      return !!o.over && o.over();
    }
    // What happened, with the way back when there is one.
    function told(text, back, word) {
      last = back || null;
      var next = { text: text, bad: false, back: !!back };
      if (word) next.word = word;
      show(next, staysMs(text));
    }
    // about: the tap it is about, while that is not sure yet.
    var doubtful = null;
    function failedLine(text, about) {
      last = null;
      // It stays until the next tap: a thing that is not saved.
      if (text) show({ text: text, bad: true, back: false });
      else show(null);
      doubtful = about || null;
    }

    // A fault in what the page says or draws comes out by itself; it does
    // not hold up the taps behind it.
    function safe(f) {
      try {
        return f();
      } catch (e) {
        o.later(function () {
          throw e;
        }, 0);
        return null;
      }
    }

    function send(job) {
      job.id = name();
      job.tries = 0;
      job.over = false;
      // Another tap: from now on that is the last thing that was done.
      if (!job.undo) last = null;
      if (line && line.back) {
        line = { text: line.text, bad: line.bad, back: false };
        o.draw();
      }
      queue.push(job);
      next();
    }
    var closing = false;
    function next() {
      if (closing || flying || !queue.length) return;
      var mine = queue.shift();
      // What stands there now, after the taps before it.
      if (typeof mine.parts === 'function') mine.parts = mine.parts();
      if (!mine.undo && !mine.parts) return next();
      flying = mine;
      mine.give = o.now() + GIVE_MS;
      mine.busy = o.later(function () {
        if (!mine.over) busyLine(false);
      }, BUSY_MS);
      fire(mine);
    }
    function busyLine(slow) {
      show({ busy: true, slow: slow, text: '', bad: false, back: false });
    }
    function fire(job) {
      if (job.over) return;
      job.tries += 1;
      job.fired = o.now();
      if (job.first === undefined) job.first = job.fired;
      var turn = job.tries;
      var body = bodyOf(job, job.parts, job.give);
      // What was given up before comes first: an older tap that is still on
      // its way may not go over this one.
      if (gone.length) giveUp(body);
      if (turn > 1) busyLine(true);
      job.timer = o.later(
        function () {
          again(job, turn, null);
        },
        Math.min(ANSWER_MS, Math.max(1000, job.give - o.now()))
      );
      o.post(body, function (err, answer) {
        heard(job, turn, err, answer);
      });
    }
    // give: not after this moment (by the clock here).
    function bodyOf(job, parts, give) {
      var body = { id: job.id, key: job.key };
      if (job.undo) body.undo = job.undo;
      else body.changes = parts;
      if (skew !== null) {
        body.by = give + skew;
        // It may have been done already: not once more by an app that
        // started again since.
        if (job.maybe !== undefined) body.sent = job.maybe + skew;
      }
      return body;
    }
    function ids(list) {
      return list.map(function (x) {
        return x.id;
      });
    }
    function giveUp(body) {
      body.gone = ids(gone);
      body.look = gone.map(function (x) {
        return x.key;
      });
      return body;
    }
    // Homey said itself that the app was not there, or the wide tab that it
    // did not send it: surely nothing was done.
    function never(err) {
      if (!err) return false;
      if (/^(gone|too_late|not_allowed)$/.test(err.code || ''))
        return true;
      return /not ready|not running|starting/i.test(String(err));
    }
    // No answer, or an error on the way there.
    function again(job, turn, err) {
      if (job.over || turn !== job.tries) return;
      o.never(job.timer);
      if (err) job.err = err;
      if (job.maybe === undefined && !never(err)) job.maybe = job.fired;
      // Waited long enough already, or a moment first after an error.
      var wait = err ? RETRY_MS[job.tries - 1] : 0;
      if (dead() || wait === undefined || o.now() + wait >= job.give)
        lose(job);
      else if (wait)
        job.timer = o.later(function () {
          fire(job);
        }, wait);
      else fire(job);
    }
    function end(job) {
      job.over = true;
      o.never(job.timer);
      o.never(job.busy);
      if (flying === job) flying = null;
    }
    function heard(job, turn, err, answer) {
      var good = !err && answer && typeof answer.ok === 'boolean';
      if (good) contact(answer);
      if (job.over) {
        // Given up, and the answer comes in all the same. "Too late" is about
        // this try and not about one before it: that is asked (askSoon).
        if (
          !good ||
          answer.error === 'late' ||
          ids(gone).indexOf(job.id) < 0
        )
          return;
        if (answer.error === 'lost') doubt(job, answer);
        else resolve(job, answer);
        return;
      }
      if (!good || answer.error === 'starting') {
        again(job, turn, err || (answer && answer.error) || 'no answer');
        return;
      }
      end(job);
      var text = safe(function () {
        if (!answer.ok) return job.failed(answer.error, answer);
        job.done(answer, queue.length > 0);
        return job.say(answer, false);
      });
      if (!answer.ok) failedLine(text);
      // With more taps under way their line comes in a moment.
      else
        told(
          text || job.name || '',
          answer.undo && !queue.length ? job : null
        );
      next();
      settle();
    }
    // Homey does not answer: neither will it to the taps that wait.
    function lose(job) {
      end(job);
      var maybe = job.maybe !== undefined;
      if (maybe) gone.push(job);
      asks = 0;
      var rest = queue;
      var names = [];
      var doubt = []; // the names of those that hurry() sent along
      queue = [];
      rest.forEach(function (x) {
        if (x.maybe !== undefined) gone.push(x);
      });
      // The last one first: each puts back what stood there before it.
      rest.reverse().forEach(function (x) {
        x.over = true;
        var sent = x.maybe !== undefined;
        safe(function () {
          x.failed(
            sent ? 'no_answer' : 'not_sent',
            null,
            job.err || null
          );
        });
        var list = sent ? doubt : names;
        if (x.name && x.name !== job.name && list.indexOf(x.name) < 0)
          list.unshift(x.name);
      });
      var text = safe(function () {
        return job.failed(
          maybe ? 'no_answer' : 'not_sent',
          null,
          job.err || null
        );
      });
      if (text && doubt.length && o.also)
        text += ' ' + o.also(doubt, true);
      if (text && names.length && o.also)
        text += ' ' + o.also(names, false);
      failedLine(text, maybe ? job : null);
      askSoon();
      settle();
    }
    // Was it stored after all? Asked until the app answers.
    function askSoon() {
      if (asking !== null) o.never(asking);
      asking = null;
      if (!gone.length || asks >= ASKS || dead()) return;
      asking = o.later(
        function () {
          asking = null;
          asks += 1;
          askSoon();
          if (flying) return; // a tap asks it along
          o.post(giveUp({ id: name() }), function (err, answer) {
            if (!err && answer && typeof answer.ok === 'boolean')
              contact(answer);
          });
        },
        asks === 0 ? ASK_MS[0] : ASK_MS[1]
      );
    }
    function contact(answer) {
      if (typeof answer.at === 'number') skew = answer.at - o.now();
      var known = answer.known || {};
      gone.slice().forEach(function (job) {
        if (!Object.prototype.hasOwnProperty.call(known, job.id)) return;
        // Asked before the app began to remember: null says nothing then.
        if (!known[job.id] && !(job.first + skew >= answer.since))
          doubt(job, answer);
        else resolve(job, known[job.id], asIs(job, answer));
      });
    }
    // What is stored under the setting of this tap now.
    function asIs(job, answer) {
      var value = answer.now ? answer.now[job.key] : answer.value;
      return { value: value, at: answer.at };
    }
    function drop(job) {
      gone.splice(gone.indexOf(job), 1);
      if (!gone.length) askSoon();
    }
    function doubt(job, answer) {
      drop(job);
      var text = job.unsure ? job.unsure(asIs(job, answer)) : null;
      if (text && !flying && !queue.length) failedLine(text);
    }
    // Sure now. answer: what the app had said, null when it never got it.
    function resolve(job, answer, now) {
      drop(job);
      if (!answer || !answer.ok) {
        var text = job.sure ? job.sure(answer || now || null) : null;
        // Only in the place of the line that said that it was not sure.
        if (text && doubtful === job) failedLine(text);
        return;
      }
      job.done(answer, true);
      // Not over the line of a tap that was made since.
      if (!flying && !queue.length)
        told(job.say(answer, true), answer.undo ? job : null);
    }

    function back() {
      if (!last || !line || !line.back) return;
      var was = last;
      last = null;
      if (typeof was === 'function') {
        show(null);
        was();
        return;
      }
      send({
        undo: was.id,
        key: was.key,
        name: was.name,
        say: was.undone,
        done: function (answer, more) {
          was.redo(answer, more);
        },
        failed: function (why, answer, err) {
          return was.stuck(why, answer, err);
        },
        sure: function (now) {
          return was.sure ? was.sure(now, true) : null;
        },
        unsure: function (now) {
          return was.unsure ? was.unsure(now, true) : null;
        },
      });
    }

    // --- fields that are saved when they are left ---

    // One that is no longer in the page (drawn anew all the same) is nobody's
    // any more: left later, it would go over what was chosen since.
    function look() {
      open = open.filter(function (x) {
        return x.field.isConnected !== false;
      });
      return open;
    }
    function find(field) {
      for (var i = 0; i < open.length; i++)
        if (open[i].field === field) return i;
      return -1;
    }
    function out(field) {
      var i = find(field);
      return i < 0 ? null : open.splice(i, 1)[0];
    }
    function typing(field, leave, half) {
      out(field);
      look().push({
        field: field,
        leave: leave,
        half: half || null,
        wrong: null,
      });
    }
    // On the way to another number, while the page goes.
    function halfway(x) {
      return !!x.half && x.half();
    }
    function left(field) {
      if (!out(field)) return false;
      settle();
      return true;
    }
    // What was typed goes first, then what waited to be drawn anew.
    function done(field, f, quiet) {
      out(field);
      f(!!quiet);
      settle();
    }
    // Left without a word of the browser.
    function leave(field, goes) {
      var i = find(field);
      var f = i < 0 ? null : open[i].leave;
      if (!f || dead() || (goes && halfway(open[i]))) return;
      done(field, f, true);
    }
    // Typed, and not to be read: it stays as it is, with why.
    function wrong(field, name, undo) {
      out(field);
      open.push({ field: field, leave: null, wrong: name, undo: undo });
    }
    // Nobody types, and nothing is on its way that a drawing from before
    // would hide.
    function settle() {
      if (!calm.length || look().length || flying || queue.length) return;
      var all = calm;
      calm = [];
      all.forEach(function (x) {
        safe(x.draw);
      });
    }
    // Every field that is being typed in is left now. Not when nothing can be
    // saved any more: what was typed stays there, to copy. goes: the page does.
    function save(goes) {
      if (dead()) return;
      look()
        .filter(function (x) {
          return x.leave && !(goes && halfway(x));
        })
        .forEach(function (x) {
          done(x.field, x.leave, true);
        });
    }
    // The page closes, and the answer to the tap before will not be heard.
    // Homey's own script sends one message, and the next one only a moment
    // later: so all taps go in one, in their order. Each has its own name: what
    // the app had already counts once, and when the page goes on after all,
    // each is asked again in its turn.
    function hurry(taps) {
      if (dead()) return;
      closing = true;
      if (!taps)
        safe(function () {
          save(true);
        });
      closing = false;
      var all = [];
      (flying ? [flying] : []).concat(queue).forEach(function (job) {
        // true: as if the taps before it are done.
        var parts =
          typeof job.parts === 'function' ? job.parts(true) : job.parts;
        if (!job.undo && !parts) return;
        all.push(bodyOf(job, parts, job.give || o.now() + GIVE_MS));
        // From now on nobody knows, until the app says it.
        if (job.first === undefined) job.first = o.now();
        if (job.maybe === undefined) job.maybe = job.first;
      });
      if (all.length) {
        all[0].and = all.slice(1);
        o.post(all[0], function () {});
      }
      next();
    }
    // The sheet goes: what can be saved is saved. Gives the names of what
    // could not be, with what was there back in the field.
    function flush() {
      save();
      var bad = look().filter(function (x) {
        return x.wrong !== null;
      });
      open = [];
      bad.forEach(function (x) {
        if (x.undo) x.undo();
      });
      settle();
      return bad.map(function (x) {
        return x.wrong;
      });
    }

    return {
      send: send,
      back: back,
      save: function () {
        save();
      },
      flush: flush,
      typing: typing,
      left: left,
      leave: leave,
      done: done,
      wrong: wrong,
      hurry: hurry,
      // Draw something anew, but not under the hands of who is typing. name:
      // what it draws, so that waits once.
      calm: function (f, name) {
        if (!look().length) return f();
        calm = calm.filter(function (x) {
          return !name || x.name !== name;
        });
        calm.push({ name: name || null, draw: f });
      },
      // Not a field with something wrong in it: that was left already.
      typedIn: function (box) {
        return look().some(function (x) {
          return !!x.leave && !!box && box.contains(x.field);
        });
      },
      tell: function (x) {
        if (x.bad) failedLine(x.text);
        else told(x.text, x.back, x.word);
      },
      hush: function () {
        if (line && !line.busy) show(null);
      },
      line: function () {
        return line;
      },
      // Under way to the app, or waiting for it.
      busy: function () {
        return flying !== null || queue.length > 0;
      },
      over: dead,
      // Given up, and not sure yet.
      unsure: function () {
        return gone.length > 0;
      },
      // A tap on this setting is still under way.
      waits: function (key) {
        return (flying ? [flying] : []).concat(queue).some(function (x) {
          return x.key === key;
        });
      },
      // Something typed is not saved (yet).
      typed: function () {
        return look().length > 0;
      },
      holds: function (field) {
        return find(field) >= 0;
      },
      wrongs: function () {
        return look().filter(function (x) {
          return x.wrong !== null;
        });
      },
    };
  }

  root.HbmChange = {
    create: create,
    same: same,
    staysMs: staysMs,
    BACK_MS: BACK_MS,
    ANSWER_MS: ANSWER_MS,
    GIVE_MS: GIVE_MS,
    ASK_MS: ASK_MS,
  };
})(globalThis);
