/*
 * HbmSheet (0.7.0): what every sheet gets once it is drawn, whatever drew it.
 *
 *   1. The parts after the most important one fold to one line, with how
 *      they stand behind the name: "Pieken afvlakken · uit". Nothing goes: a
 *      tap opens the part. In Eenvoudig they begin closed, and one with a
 *      question, a fault or a value of the user's own stays open. In
 *      Uitgebreid they begin open, until the user folds the whole sheet up
 *      ("Alles inklappen"); then only a question or a fault opens one.
 *   2. A list or a field without a name gets the title it stands under, for
 *      who hears the page instead of seeing it; and so does a fold of which
 *      the sheet has more with the same words ("Meer uitleg").
 *   3. The keyboard goes on where it was: a tap saves at once and its card can
 *      be drawn anew, and then a second press did nothing and who hears the
 *      page lost the place.
 *
 * The functions that draw the cards know nothing of this. The page says which
 * parts there are now (partsOf in settings/index.html), and calls run() for a
 * sheet that opens, for the other level and after every drawing, before the
 * browser shows it.
 *
 *   HbmSheet.fold(parts, kept, el)  folds them, or only says anew how they
 *                                   stand; kept: what the user opened
 *   HbmSheet.unfold(node, but)      all parts as they were; but: not these
 *   HbmSheet.at(node, key)          what a folded part begins with, or null
 *   HbmSheet.name(node, nth)        names the fields that have none
 *   HbmSheet.calm(parts, sheet, kept, el)  0.7.2: all that explains in one
 *                                   fold per part, see there
 *   HbmSheet.create({...})          keeps it so: run() does the work, all(open)
 *                                   opens or closes every part of the sheet;
 *                                   hold(x), left(): where the keyboard is, or
 *                                   no longer
 *
 * A part: { key, at: what it begins with, until: what ends it besides the
 * next one, name: its name when that is no title, sum: how it stands, open:
 * must it stay open, own: only because of a value of the user's own, shut:
 * begins closed in Uitgebreid too }. A title goes along into the line that folds, with its
 * id: a jump to it still lands there. card: it begins with a card that has its
 * title in it, and the part is that card alone. title: its title stands deeper in
 * what it begins with (Vandaag). along: what folds in it opens with it. brief:
 * how it stands in fewer words, until it is open.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script. After a change: Prettier, then
 * "node scripts/copy-report.cjs". Plain ES5, as the rest of the page.
 */
(function (root) {
  'use strict';

  var PART = 'sh-part';
  var ASKS = '.ask-box, .es-error, .bad-in, .read-failed';

  function has(o, k) {
    return Object.prototype.hasOwnProperty.call(o, k);
  }
  function isTitle(x) {
    return (
      /^H[2-5]$/.test(x.tagName || '') ||
      (!!x.classList &&
        x.classList.contains('head') &&
        x.tagName === 'DIV')
    );
  }
  // A part ends at the next title of its own size or larger.
  function size(x) {
    return x.tagName === 'DIV' ? 5 : Number(x.tagName.slice(1));
  }
  function holds(box, x) {
    for (var y = x; y; y = y.parentNode) if (y === box) return true;
    return false;
  }
  // To the end of a box. As insertBefore: appendChild of what stands
  // somewhere else already is a move too, but says less clearly so.
  function put(box, x) {
    box.insertBefore(x, null);
  }
  // The fold a part stands in already, or null.
  function foldOf(at) {
    var x = at.parentNode;
    if (x && x.tagName === 'SUMMARY') x = x.parentNode;
    return x && x.classList && x.classList.contains(PART) ? x : null;
  }

  // What a part that is folded now begins with; null when it is not.
  function at(node, key) {
    var box = node.querySelector('[data-part="' + key + '"]');
    if (!box) return null;
    var line = box.childNodes[0];
    return !box.getAttribute('data-card') && isTitle(line.childNodes[0])
      ? line.childNodes[0]
      : box.childNodes[1] || null;
  }

  // Is something typed in there now? Then it is left where it is: a field
  // that is moved is no longer the one of the keyboard.
  function busy(doc, nodes) {
    var at = doc ? doc.activeElement : null;
    if (!at || !/^(INPUT|SELECT|TEXTAREA)$/.test(at.tagName || ''))
      return false;
    return nodes.some(function (x) {
      return holds(x, at);
    });
  }

  function titleIn(card) {
    var kids = card.childNodes || [];
    for (var i = 0; i < kids.length; i++)
      if (kids[i].tagName) return isTitle(kids[i]) ? kids[i] : null;
    return null;
  }

  // Does it ask something, or say that something is wrong? Folded up by the
  // user, a value of his own is no reason: the line has it.
  function calls(x, kept) {
    return !!x.open && !(x.own && kept.how === 'shut');
  }
  // Uitgebreid: open to begin with, but for a part that says something twice.
  function begins(x, kept) {
    return kept.how === 'open' && !x.shut;
  }
  function wrap(x, starts, kept, el, doc) {
    var nodes = [x.at];
    var ends = function (node) {
      return (
        node === x.until ||
        (isTitle(node) && isTitle(x.at) && size(node) <= size(x.at)) ||
        starts.some(function (s) {
          return s !== x.at && holds(node, s);
        })
      );
    };
    for (
      var n = x.card ? null : x.at.nextSibling;
      n && !ends(n);
      n = n.nextSibling
    )
      nodes.push(n);
    if (busy(doc, nodes)) return null;
    var title = x.card
      ? titleIn(x.at)
      : x.title
        ? x.title
        : isTitle(x.at)
          ? nodes.shift()
          : null;
    var fold = el('details', null, PART);
    fold.setAttribute('data-part', x.key);
    if (x.card || x.title) fold.setAttribute('data-card', '1');
    x.at.parentNode.insertBefore(fold, x.at);
    var line = el('summary');
    put(fold, line);
    put(line, title || el('span', x.name, 'sh-name'));
    put(line, el('span', '', 'sh-sum'));
    nodes.forEach(function (node) {
      put(fold, node);
    });
    fold.setAttribute('data-how', kept.how || '');
    fold.open = has(kept.open, x.key)
      ? kept.open[x.key]
      : begins(x, kept) || calls(x, kept);
    // 0.7.2: tapped open: then it says all (calm).
    line.addEventListener('click', function () {
      fold.shMine = !fold.open;
    });
    fold.addEventListener('toggle', function () {
      kept.open[x.key] = fold.open;
      sumOf(fold);
      // 0.7.2: one tap shows all of it: what folds in there opens along.
      if (fold.open && x.along)
        many(fold.querySelectorAll(x.along)).forEach(function (d) {
          d.open = true;
        });
    });
    return fold;
  }

  // 0.7.2: the outcome in its line, in fewer words (brief) until it is open.
  function sumOf(box) {
    var says = box.querySelector('.sh-sum');
    var text = (box.shSum || ['', ''])[box.open ? 1 : 0];
    if (says.textContent !== text) says.textContent = text;
  }
  function fold(parts, kept, el, doc) {
    var starts = parts.map(function (x) {
      return x.at;
    });
    parts.forEach(function (x) {
      var box = foldOf(x.at) || wrap(x, starts, kept, el, doc);
      if (!box) return;
      // A question, a fault, a field that is not right: whatever the part.
      var asks = calls(x, kept) || !!box.querySelector(ASKS);
      var open = asks || begins(x, kept);
      // The other level since it was folded.
      if (box.getAttribute('data-how') !== (kept.how || '')) {
        box.setAttribute('data-how', kept.how || '');
        box.open = has(kept.open, x.key) ? kept.open[x.key] : open;
      }
      // Something to look at since the last time: it opens, once. What the
      // user closes after that stays closed.
      if (asks && !kept.asks[x.key]) box.open = true;
      kept.asks[x.key] = asks;
      // Leaving the sheet folds it up; one that must be open opens again.
      if (open) box.setAttribute('data-open-default', '1');
      else if (box.getAttribute('data-open-default') !== null)
        box.removeAttribute('data-open-default');
      box.shSum = [x.brief || x.sum || '', x.sum || ''];
      sumOf(box);
    });
  }

  function unfoldOne(box, doc) {
    var rest = Array.prototype.slice.call(box.childNodes);
    if (busy(doc, rest)) return;
    var line = rest.shift();
    var title = line.childNodes[0];
    var card = box.getAttribute('data-card') ? rest[0] : null;
    if (card && isTitle(title))
      card.insertBefore(title, card.childNodes[0] || null);
    else if (isTitle(title)) rest.unshift(title);
    rest.forEach(function (x) {
      box.parentNode.insertBefore(x, box);
    });
    box.parentNode.removeChild(box);
  }
  function unfold(node, but, doc) {
    Array.prototype.slice
      .call(node.querySelectorAll('.' + PART))
      .forEach(function (box) {
        if (!but || but.indexOf(box.getAttribute('data-part')) < 0)
          unfoldOne(box, doc);
      });
  }

  // ---- one fold for all that explains -------------------------------
  // 0.7.2: in Eenvoudig a part shows its name, its answer in one short
  // sentence, its chart with the legend, and its buttons. Every other text of
  // it stands in ONE fold, right under them. That line begins with the same
  // words on every sheet and says what is in it: "Meer uitleg · waarom
  // anders?". Lines with a name of their own come after it.
  //
  // A part: { key, name, about, box, before, rules, heads }. name: the words
  // that are the same everywhere; about: what is in it; box: the element it is
  // about; before(box): what the fold stands above (none: at the end of the
  // box); heads(x): titles in what is long, [[node, words, at]]: above that
  // node, or in its text at that letter.
  // A rule: { pick, say, to, lead, only, into, minor }, or { add, to, last }.
  //   pick       a selector in the box, or f(box): the nodes that explain
  //   say(x, at) what stands in the place of x from now on: a text or a node;
  //              '' for nothing; null leaves x where it is (it asks something,
  //              or is wrong, or there is no short sentence for how it stands
  //              now). at: what x stands in, or stood in
  //   to(box)    those words stand above this one instead
  //   lead(x, at) the words before x in the fold, for what says little alone
  //   only       the short words say all of it: x does not go in the fold. In a
  //              line that folds x is back when it is open; stay: not there
  //   into(box)  x goes above this one: in a line that has it all (null: x
  //              stays)
  //   line       x is a line of its own (a list, a table, a drawing): it stands
  //              right under the fold
  //   head       a title above it in the fold: what comes from here on is about
  //              something else
  //   bare       a fold without its name as a title: the line says it in other
  //              words
  //   minor      too little for a fold by itself: only along with more
  //   add(box)   words that stand in the place of nothing, above to(box), or at
  //              the end of last(box): the answer of a chart that had none.
  //              null: none
  // Nothing is drawn anew: the node itself moves, and a mark keeps its place
  // for Uitgebreid. A fold that goes in there loses its line: one tap shows
  // all, and its name is a title then.
  var WHY = 'sh-why';

  function many(x) {
    return Array.prototype.slice.call(x || []);
  }
  function drop(x) {
    if (x && x.parentNode) x.parentNode.removeChild(x);
  }
  function picks(rule, box) {
    if (!rule.pick || (rule.into && !rule.into(box))) return [];
    var got =
      typeof rule.pick === 'string'
        ? box.querySelectorAll(rule.pick)
        : rule.pick(box) || [];
    // One node, or a list of them.
    return many(got.tagName ? [got] : got).filter(function (x) {
      return (
        !!x &&
        !!x.parentNode &&
        !x.hidden &&
        !x.classList.contains('sh-short') &&
        !x.classList.contains(WHY) &&
        (!!textOf(x) || !!x.querySelector('svg, input'))
      );
    });
  }
  // What stands in its place: null (x stays), '' or a node.
  function shortOf(rule, x, at) {
    var s = rule.say ? rule.say(x, at || x.parentNode) : '';
    if (s === null || s === undefined) return null;
    if (!s) return '';
    var n = s;
    if (typeof s === 'string') {
      n = x.cloneNode(false);
      n.removeAttribute('id');
      n.removeAttribute('data-i18n');
      n.textContent = s;
    }
    n.classList.remove('sh-long');
    n.classList.add('sh-short');
    return n;
  }
  // Drawn anew while it stood in here: the new one.
  function heldIn(r) {
    if (!r.hold || holds(r.hold, r.x)) return r.x;
    var x = r.hold.childNodes[r.hold.childNodes.length - 1] || null;
    return x && /\bsh-(lead|flat-t)\b/.test(x.className) ? null : x;
  }
  // Everything of a part at its own place again, and its fold gone.
  function putBack(root) {
    (root.shHas || []).forEach(function (r) {
      var x = heldIn(r);
      (r.heads || []).forEach(function (h) {
        if (h.shRaw === undefined) drop(h);
        else if (h.querySelector('.sh-in')) h.textContent = h.shRaw;
      });
      if (x && r.hold && x.tagName === 'DETAILS') {
        x.classList.remove('sh-flat');
        x.removeAttribute('data-open-default');
        x.open = r.was;
      }
      if (x && r.rule.only) x.classList.remove('sh-long', 'sh-stay');
      if (r.mark && r.mark.parentNode) {
        if (x) r.mark.parentNode.insertBefore(x, r.mark);
        drop(r.mark);
      }
      drop(r.short);
    });
    (root.shAdds || []).forEach(drop);
    root.shHas = null;
    root.shAdds = null;
  }
  // Said shorter, but not in the fold. Also after the page gave it its classes
  // anew: then both would stand there.
  function outOfSight(r) {
    if (!r.rule.only || r.x.classList.contains('sh-long')) return;
    r.x.classList.add('sh-long');
    if (r.rule.stay) r.x.classList.add('sh-stay');
  }
  // A part is known by its fold, or without one by its box.
  function foldFor(p) {
    return p.box.querySelector('[data-why="' + p.key + '"]');
  }
  function calmBack(node, but) {
    many(node.querySelectorAll('.' + WHY)).forEach(function (fold) {
      if (but && but.indexOf(fold.getAttribute('data-why')) >= 0) return;
      putBack(fold);
      drop(fold);
    });
  }
  // The words of its own, each above its place; as they stand when they say the
  // same.
  function addWords(p, fold, el) {
    var had = fold.shAdds || [];
    fold.shAdds = p.rules
      .filter(function (rule) {
        return !!rule.add;
      })
      .map(function (rule, i) {
        var was = had[i] || null;
        var says = rule.add(p.box);
        var at = says && rule.to ? rule.to(p.box) : null;
        if (was && at === was) at = was.nextSibling; // it stands there already
        var home = !says
          ? null
          : rule.last
            ? rule.last(p.box)
            : at && at.parentNode;
        if (
          was &&
          home &&
          was.parentNode === home &&
          was.nextSibling === at &&
          textOf(was) === (typeof says === 'string' ? says : textOf(says))
        )
          return was;
        drop(was);
        if (!home) return null;
        var n = typeof says === 'string' ? el('p', says) : says;
        n.classList.add('sh-short');
        home.insertBefore(n, at);
        return n;
      });
  }
  // What the line says is in it, and the titles in what is long: also in what
  // was drawn anew in there.
  function dress(p, fold, el) {
    var says = fold.childNodes[0].querySelector('.sh-sum');
    var about = p.about || '';
    if (says.textContent !== about) says.textContent = about;
    if (!p.heads) return;
    fold.shHas.forEach(function (r) {
      var x = r.hold && heldIn(r);
      if (!x) return;
      // The titles that still stand where they were put.
      r.heads = (r.heads || []).filter(function (h) {
        if (h.shRaw !== undefined)
          return holds(x, h) && !!h.querySelector('.sh-in');
        if (holds(r.hold, h.shAt) && h.shAt.parentNode === h.parentNode)
          return true;
        drop(h);
        return false;
      });
      var parts = [];
      p.heads(x).forEach(function (h) {
        var n = h[0];
        if (h[2]) {
          var old = parts.filter(function (y) {
            return y[0] === n;
          })[0];
          if (old) old[1].push(h);
          else if (!n.querySelector('.sh-in')) parts.push([n, [h]]);
          return;
        }
        var there = r.heads.some(function (y) {
          return y.shAt === n;
        });
        if (there) return;
        var t = el('h5', h[1], 'sh-flat-t');
        t.shAt = n;
        n.parentNode.insertBefore(t, n);
        r.heads.push(t);
      });
      // In a text: the same words, in pieces.
      parts.forEach(function (y) {
        var n = y[0];
        var raw = n.textContent;
        var from = 0;
        n.shRaw = raw;
        n.textContent = '';
        y[1]
          .sort(function (a, b) {
            return a[2] - b[2];
          })
          .forEach(function (h) {
            put(n, el('span', raw.slice(from, h[2])));
            put(n, el('b', h[1], 'sh-in'));
            from = h[2];
          });
        put(n, el('span', raw.slice(from)));
        r.heads.push(n);
      });
    });
  }
  function calmOne(p, kept, el) {
    var fold = foldFor(p);
    var has = (fold && fold.shHas) || [];
    // The one it holds, with its words still there, and where it should be.
    var known = function (x) {
      return has.some(function (r) {
        return heldIn(r) === x && (!r.short || !!r.short.parentNode);
      });
    };
    // Each node by the first rule that has it.
    var look = function () {
      var out = [];
      p.rules.forEach(function (rule) {
        picks(rule, p.box).forEach(function (x) {
          var had = out.some(function (f) {
            return f[1] === x;
          });
          if (!had) out.push([rule, x]);
        });
      });
      return out;
    };
    var found = look();
    // What it holds, with the words for it now. Not as it should be: there are
    // no short words for how it stands now, it is no longer one of a rule, or
    // the line it was put in is gone.
    var news = [];
    var astray = has.some(function (r) {
      var x = (r.x = heldIn(r));
      if (!x) return false;
      if (r.rule.into) {
        var to = r.rule.into(p.box);
        return !to || !holds(to.parentNode, x);
      }
      var one = found.filter(function (f) {
        return f[1] === x;
      })[0];
      if (r.rule.only && !(one && one[0].only)) return !!x.parentNode;
      if (one && !!one[0].only !== !!r.rule.only) return true;
      var now = shortOf(r.rule, x, r.mark && r.mark.parentNode);
      news.push([r, now]);
      return now === null || !now !== !r.short;
    });
    // As it stood: only what it says short may be another number by now.
    if (
      fold &&
      !astray &&
      found.every(function (f) {
        return known(f[1]) || shortOf(f[0], f[1]) === null || f[0].minor;
      })
    ) {
      has.forEach(outOfSight);
      news.forEach(function (n) {
        var r = n[0];
        if (!r.short || textOf(n[1]) === textOf(r.short)) return;
        if (r.rule.stay) n[1].classList.add('sh-stay');
        r.short.parentNode.replaceChild(n[1], r.short);
        r.short = n[1];
      });
      addWords(p, fold, el);
      dress(p, fold, el);
      return;
    }
    if (fold) {
      putBack(fold);
      drop(fold);
      found = look();
    }
    found = found
      .map(function (f) {
        return [f[0], f[1], shortOf(f[0], f[1])];
      })
      .filter(function (f) {
        return f[2] !== null;
      });
    var more = found.some(function (f) {
      return !f[0].minor;
    });
    var adds = p.rules.some(function (rule) {
      return !!rule.add && !!rule.add(p.box);
    });
    if (!more && !adds) return;
    if (!more) found = [];
    // Only shorter words: nothing to open, and no line for it.
    var opens = found.some(function (f) {
      return !f[0].only && !f[0].into && !f[0].line;
    });
    fold = el('details', null, WHY);
    fold.setAttribute('data-why', p.key);
    var line = el('summary');
    put(line, el('span', p.name, 'sh-name'));
    put(line, el('span', '', 'sh-sum'));
    put(fold, line);
    fold.shHas = [];
    var last = opens && p.before ? p.before(p.box) : null;
    if (last) last.parentNode.insertBefore(fold, last);
    else put(p.box, fold);
    var full = 0;
    var heads = {};
    found.forEach(function (f) {
      var rule = f[0];
      var x = f[1];
      var r = { rule: rule, x: x, short: f[2] || null, was: false };
      var to = r.short && rule.to ? rule.to(p.box) : null;
      fold.shHas.push(r);
      if (r.short) {
        to = to || x;
        to.parentNode.insertBefore(r.short, to);
      }
      if (rule.only) {
        if (rule.stay && r.short) r.short.classList.add('sh-stay');
        outOfSight(r);
        return;
      }
      var at = x.parentNode;
      r.mark = el('span', null, 'sh-mark');
      r.mark.hidden = true;
      at.insertBefore(r.mark, x);
      if (rule.into || rule.line) {
        to = rule.into ? rule.into(p.box) : fold.nextSibling;
        (to || fold).parentNode.insertBefore(x, to);
        return;
      }
      if (rule.head && !heads[rule.head])
        put(fold, (heads[rule.head] = el('h5', rule.head, 'sh-flat-t')));
      full++;
      r.hold = el('div', null, 'sh-why-1');
      var lead = rule.lead ? rule.lead(x, at) : '';
      if (lead) put(r.hold, el('b', lead + ' ', 'sh-lead'));
      if (x.tagName === 'DETAILS') {
        r.was = x.open;
        x.classList.add('sh-flat');
        // Its line is a title now; not when the line above it says it already.
        var own = x.querySelector('summary');
        var says = own ? textOf(own) : '';
        if (
          says &&
          !rule.bare &&
          says !== p.name &&
          (full > 1 || says.toLowerCase() !== p.about)
        )
          put(r.hold, el('h5', says, 'sh-flat-t'));
        x.setAttribute('data-open-default', '1');
        x.open = true;
      }
      put(r.hold, x);
      put(fold, r.hold);
    });
    fold.hidden = !opens;
    fold.open = kept.why[p.key] === true;
    fold.addEventListener('toggle', function () {
      kept.why[p.key] = fold.open;
    });
    addWords(p, fold, el);
    dress(p, fold, el);
  }
  // The keys of the parts there are now; what is no part any more goes back. Nor
  // is one in a line that the user tapped open himself: he asked for all of it.
  function calm(all, sheet, kept, el) {
    var parts = all.filter(function (p) {
      var line = p.box.closest ? p.box.closest('.' + PART) : null;
      return !line || !line.shMine;
    });
    var keys = parts.map(function (p) {
      return p.key;
    });
    sheet.forEach(function (x) {
      calmBack(x, keys);
    });
    parts.forEach(function (p) {
      calmOne(p, kept, el);
    });
  }

  // ---- names for fields ---------------------------------------------
  function textOf(node) {
    var out = '';
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (typeof c === 'string') out += c;
      else if (c.nodeType === 3) out += c.data;
      else if (!/^(SELECT|INPUT|TEXTAREA)$/.test(c.tagName || ''))
        out += textOf(c);
    }
    return out.replace(/\s+/g, ' ').replace(/^ | $/g, '');
  }
  function isField(x) {
    return (
      /^(SELECT|TEXTAREA)$/.test(x.tagName) ||
      (x.tagName === 'INPUT' && x.type !== 'hidden')
    );
  }
  function firstField(node) {
    var kids = node.childNodes || [];
    for (var i = 0; i < kids.length; i++) {
      if (!kids[i].tagName) continue;
      var x = isField(kids[i]) ? kids[i] : firstField(kids[i]);
      if (x) return x;
    }
    return null;
  }
  // The name a field has, or null. A label with two fields in it names the
  // first; a slider says only which setting it is ("ps-solarPct").
  function nameOf(x, label) {
    var own = x.getAttribute('aria-label');
    if (own && !/^ps-/.test(own)) return own;
    if (x.getAttribute('aria-labelledby') || x.getAttribute('title'))
      return '';
    return label && firstField(label) === x
      ? textOf(label) || null
      : null;
  }
  // nth(name, n, m): the words for one of several lists under one title.
  // top: the name of the sheet, for what stands above its first title.
  function name(node, nth, top) {
    var labels = {};
    var often = {}; // how many lists have this label ("Meter 1")
    var folds = {}; // how many folds have these words ("Meer uitleg")
    var walk = function (box, f) {
      var kids = box.childNodes || [];
      for (var i = 0; i < kids.length; i++)
        if (kids[i].tagName && !/^svg$/i.test(kids[i].tagName))
          f(kids[i]);
    };
    walk(node, function look(x) {
      if (x.tagName === 'SUMMARY') {
        var words = textOf(x);
        folds[words] = (has(folds, words) ? folds[words] : 0) + 1;
      }
      if (x.tagName === 'LABEL') {
        var says = textOf(x);
        var field = firstField(x);
        if (x.getAttribute('for')) labels[x.getAttribute('for')] = says;
        if (says && field && field.tagName === 'SELECT')
          often[says] = (has(often, says) ? often[says] : 0) + 1;
      }
      walk(x, look);
    });
    var title = null;
    var lists = []; // under the title of now
    var done = function () {
      lists.forEach(function (x, i) {
        x[0].setAttribute(
          'aria-label',
          lists.length > 1 ? nth(x[1], i + 1, lists.length) : x[1]
        );
      });
      lists = [];
    };
    var see = function (x, label) {
      if (isTitle(x) || x.tagName === 'SUMMARY') {
        done();
        title = textOf(x);
      }
      // The line of a fold is the title of what is in it, and not of what
      // comes after ("Meer uitleg").
      if (x.tagName === 'DETAILS') {
        var was = [title, lists];
        lists = [];
        var line = x.querySelector('summary');
        var own = line ? textOf(line) : '';
        var of = title || top;
        if (
          own &&
          of &&
          of !== own &&
          folds[own] > 1 &&
          !line.getAttribute('aria-label')
        )
          line.setAttribute('aria-label', own + ': ' + of);
        walk(x, function (y) {
          see(y, null);
        });
        done();
        title = was[0];
        lists = was[1];
        return;
      }
      if (isField(x)) {
        var words = label && textOf(label);
        if (nameOf(x, label) !== null || (x.id && labels[x.id])) {
          // The same label in more than one card says not which card.
          var more = !!words && often[words] > 1 && !!title;
          if (
            more &&
            x.tagName === 'SELECT' &&
            !x.getAttribute('aria-label')
          )
            x.setAttribute('aria-label', title + ', ' + words);
          return;
        }
        words = words || title;
        if (!words) return;
        if (x.tagName === 'SELECT' && !label) lists.push([x, words]);
        else x.setAttribute('aria-label', words);
        return;
      }
      walk(x, function (y) {
        see(y, x.tagName === 'LABEL' ? x : label);
      });
    };
    walk(node, function (x) {
      see(x, null);
    });
    done();
  }

  // ---- the keyboard -------------------------------------------------
  // Not in a field that is typed in: that would bring up the keyboard of a
  // phone.
  var KEYS = 'button, summary, select, input, a, h2, h3, h4';
  function takes(x) {
    return (
      /^(BUTTON|SUMMARY|SELECT|A|H[2-4])$/.test(x.tagName || '') ||
      (x.tagName === 'INPUT' && /^(checkbox|radio)$/.test(x.type))
    );
  }
  // Saving a choice locks its card for a moment.
  function locked(x) {
    for (var y = x; y; y = y.parentNode)
      if (y.inert === true || y.disabled === true) return true;
    return false;
  }
  // Which one it is, to know the one that comes in its place: by its name,
  // not by how it stands or what it measures now ("Boiler · nu 12 W").
  function keyOf(x) {
    var label = x.closest ? x.closest('label') : null;
    var line = x.tagName === 'SUMMARY' ? x.childNodes[0] : null;
    var words = '';
    if (!/^(INPUT|SELECT)$/.test(x.tagName))
      words = textOf(line && line.tagName ? line : x);
    else if (label) words = textOf(label);
    return [
      x.tagName,
      x.type || '',
      x.id || '',
      x.name || '',
      x.type === 'radio' ? x.value : '',
      x.getAttribute('aria-label') || '',
      words.split(/ [·—] /)[0].replace(/[0-9]+/g, '#'),
    ].join('|');
  }
  function alike(sheet, key) {
    var out = [];
    sheet.forEach(function (box) {
      Array.prototype.forEach.call(
        box.querySelectorAll(KEYS),
        function (x) {
          if (takes(x) && keyOf(x) === key) out.push(x);
        }
      );
    });
    return out;
  }
  // The one in the place of what had it, or null. With one of them less it is
  // not told which one went: the second "Verbergen" is of another device then.
  function anew(held, sheet) {
    var all = alike(sheet, held.key);
    if (all.length !== held.of) return null;
    var x = all[held.n];
    // A title that a jump went to.
    var tab = held.x.getAttribute('tabindex');
    if (tab !== null && x.getAttribute('tabindex') === null)
      x.setAttribute('tabindex', tab);
    return x;
  }

  // p is what the page gives: doc, el(tag, text, class), sections() the
  // elements of the sheet that is open, parts() its parts now, nth (see name),
  // how() how they begin there: 'line' (Eenvoudig), 'open', or 'shut' by the
  // user; drawn(n), when given, hears how many parts there are
  function create(p) {
    // What was opened and closed, for each way by itself. One object that is
    // filled anew: the lines on the page write in it.
    var each = {};
    var kept = {};
    function take(how) {
      if (!each[how]) each[how] = { open: {}, asks: {}, why: {} };
      kept.how = how;
      kept.open = each[how].open;
      kept.asks = each[how].asks;
      kept.why = each[how].why;
    }
    var held = null; // what has the keyboard: { x, key, n, of }
    function run() {
      var at = p.doc.activeElement;
      var sheet = p.sections();
      take(p.how());
      // 0.7.2: Uitgebreid: every sentence at its own place.
      if (p.calm && !p.calm())
        sheet.forEach(function (x) {
          calmBack(x);
        });
      var parts = p.parts();
      var keys = parts.map(function (x) {
        return x.key;
      });
      sheet.forEach(function (x) {
        unfold(x, keys, p.doc);
      });
      fold(parts, kept, p.el, p.doc);
      var easy = p.calm ? p.calm() : null;
      if (easy) calm(easy, sheet, kept, p.el);
      sheet.forEach(function (x) {
        name(x, p.nth, p.top ? p.top() : '');
      });
      if (p.drawn) p.drawn(parts.length);
      // A button that was moved along lost the keyboard: back to it. One that
      // is gone: to the one in its place.
      var now = p.doc.activeElement;
      var to = null;
      if (at && at !== now && at.isConnected) to = at;
      else if (held && (!now || now === p.doc.body))
        to = held.x.isConnected ? held.x : anew(held, sheet);
      if (to) to.focus({ preventScroll: true });
    }
    // Everything on the sheet open or closed, also what was tapped before.
    function all(open) {
      run();
      p.parts().forEach(function (x) {
        kept.open[x.key] = open;
        var box = foldOf(x.at);
        if (box) box.open = open;
      });
    }
    return {
      run: run,
      all: all,
      hold: function (x) {
        held = null;
        if (!x || !takes(x)) return;
        var key = keyOf(x);
        var same = alike(p.sections(), key);
        var n = same.indexOf(x);
        if (n >= 0) held = { x: x, key: key, n: n, of: same.length };
      },
      left: function () {
        var x = held && held.x;
        if (x && x.isConnected && x !== p.doc.activeElement && !locked(x))
          held = null;
      },
    };
  }

  root.HbmSheet = {
    fold: fold,
    unfold: unfold,
    at: at,
    name: name,
    calm: calm,
    create: create,
  };
})(globalThis);
