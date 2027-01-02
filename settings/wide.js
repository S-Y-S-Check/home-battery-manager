/*
 * HbmWide (0.6.4): the settings page in a wide browser tab of its own,
 * without a login, key or route for it.
 *
 * The page inside Homey (a frame that Homey logged in) opens the same page
 * in a new tab. That tab can do nothing by itself: what it asks and saves
 * goes by message to the frame, and the frame does it with its own Homey
 * object, as always. Is the page in Homey closed, then the tab stops.
 *
 *   HbmWide.role(win)     'frame' (in Homey), 'app' (phone) or 'tab'
 *   HbmWide.canOpen(win)  the frame: in my.homey.app, with room for it?
 *   HbmWide.atHome(win)   the same in the web app on the home network
 *   HbmWide.room(win)     is the screen large enough for one?
 *   HbmWide.host({...})   in the frame: open(), end()
 *   HbmWide.tab({...})    in the tab: connect() gives a Homey object
 *
 * Who may link:
 * - The frame makes a random number per opening and puts it in the address
 *   of the new tab, after the #. It is never sent: both sides prove that
 *   they know it (HMAC-SHA-256). After that only a private MessagePort is
 *   used. A number works once, for 60 seconds.
 * - In my.homey.app the frame answers only a page at its own address (that
 *   of your Homey, always https); the tab only a frame inside the window
 *   that opened it, and only when that is my.homey.app.
 * - In the web app of Homey on the home network (0.6.7, http://<number of
 *   your Homey>:4859/web) that same address is out of the question: the web
 *   app keeps the whole login there, and a tab opened by it would get a copy.
 *   So the tab opens at the https name of that same Homey: another origin,
 *   which the browser keeps away from that login. The name is worked out from
 *   the number in the address of the frame itself, never from a setting, an
 *   answer or a message, and the frame looks first whether this browser gets
 *   there (atHome). The frame opens, believes and answers only that origin;
 *   the tab believes only http with its own number, and never a window at
 *   its own origin.
 * - The tab lets go of the window of Homey at once (opener): another
 *   website that is opened in this tab later cannot reach Homey through it.
 * - After F5 the tab links again with a second number, which the frame
 *   takes from that same window only. The tab cannot find the frame any
 *   more, so the frame knocks at the tab, for half a minute, in a way only
 *   a page at the address of this app can hear.
 *
 * Speed: while the tab of Homey is out of sight, the browser lets a waiting
 * line of messages there go on once a second, and after five minutes once a
 * minute. So the frame passes on one question at a time, with a pause
 * (GAP), and settings that wait go as one question, whose answer is used
 * for two seconds, but never across a change (SNAP_MS). That question goes
 * to the app itself: what Homey gives for all settings at once is a copy
 * the web app keeps, and saving from an old copy would undo newer changes
 * (0.6.6, lib/view/page-settings.ts). One setting by its key is always
 * fresh. The browser may
 * also have put the page to sleep: a change that is too old is not done
 * any more (START_MS), so nothing happens long after it was asked.
 *
 * This file is the original; settings/index.html carries an exact copy
 * inside its script (Athom documents no other file next to a settings
 * page). After a change: Prettier, then "node scripts/copy-report.cjs".
 * Plain ES5 plus Promise, as the rest of the page.
 */
(function (root) {
  'use strict';
  var TAG = 'hbm-wide-1';
  // Where Homey shows this page. Any other site that opens it gets nothing,
  // but for the web app on the home network (secureOf).
  var OPENERS = ['https://my.homey.app'];
  // Homey on the home network: the port of its web app over http, and the
  // port of its https name that goes with it. Another port: no wide window.
  var HOME_PORTS = { '': '', 4859: ':4860' };
  var HOME_NAME = '.homey.homeylocal.com';
  var LOOK_MS = 3000; // that name has to answer within this time
  var GAP = 60; // just over the 50 ms Homey waits after every message
  var ALL = '/page/settings'; // the settings of the page, from the app
  var TAP = '/page/change'; // one tap on the page
  var SNAP_MS = 2000; // all settings, read once, answer what comes next
  var OWN_MS = 5000; // a setting just saved is read by its own key
  var SLOW_MS = 1500; // a slow answer does not hold up the next question
  var START_MS = { read: 60000, write: 15000 }; // still to begin
  var ANSWER_MS = { read: 120000, write: 30000 }; // then the tab gives up
  var OPEN_MS = 60000; // how long a number can be used
  var AGAIN_MS = 12 * 3600000; // the same for the number after F5
  var KNOCK_MS = 500; // after F5: how often the frame knocks at the tab,
  var KNOCK_FOR_MS = 30000; // and for how long
  // A smaller screen has no room for a wide window. The short side as well:
  // a large phone on its side is over 900, a laptop with all things drawn
  // twice as large is 960 x 540.
  var MIN_SCREEN = 900;
  var MIN_SHORT = 500;

  // Before the tab is linked there is no text of the app: these lines are
  // in the page itself. The words of the button are those of
  // settings.wide.open (test/settings/wide-page.test.ts).
  var SAY = {
    nl: {
      title: 'Breed venster',
      busy: 'Verbinden met de pagina in Homey…',
      no_number:
        'Dit venster werkt alleen als je het vanuit Homey opent. Ga in je browser naar Homey (my.homey.app, of het adres van Homey in je eigen netwerk), open daar de instellingen van deze app en klik op “Open in een breed venster”.',
      no_opener:
        'Dit venster heeft geen verbinding met Homey: de browser heeft de band met het tabblad van Homey niet bewaard. Sluit dit tabblad en gebruik de gewone pagina in Homey; die werkt zoals altijd.',
      wrong_opener:
        'Dit venster is niet door Homey geopend. Daarom blijft het leeg. Sluit dit tabblad en open de instellingen van deze app in Homey.',
      no_answer:
        'De pagina in Homey geeft geen antwoord. Sluit dit tabblad, ga terug naar Homey en klik daar nog een keer op “Open in een breed venster”. Lukt het weer niet, gebruik dan de gewone pagina in Homey; die werkt zoals altijd.',
      other_page:
        'De app is bijgewerkt terwijl Homey openstond. Sluit dit tabblad, ververs Homey in je browser (F5), open daar de instellingen van deze app en klik weer op “Open in een breed venster”.',
      framed:
        'Dit venster werkt alleen als eigen tabblad van je browser. Gebruik de gewone pagina in Homey.',
      no_crypto:
        'Deze browser kan de verbinding met Homey niet beveiligen. Gebruik de gewone pagina in Homey; die werkt zoals altijd.',
    },
    en: {
      title: 'Wide window',
      busy: 'Connecting to the page in Homey…',
      no_number:
        'This window only works when you open it from Homey. Go to Homey in your browser (my.homey.app, or the address of Homey on your own network), open the settings of this app there and click “Open in a wide window”.',
      no_opener:
        'This window has no connection with Homey: the browser did not keep the link with the Homey tab. Close this tab and use the normal page in Homey; that works as always.',
      wrong_opener:
        'This window was not opened by Homey. That is why it stays empty. Close this tab and open the settings of this app in Homey.',
      no_answer:
        'The page in Homey does not answer. Close this tab, go back to Homey and click “Open in a wide window” there once more. If it fails again, use the normal page in Homey; that works as always.',
      other_page:
        'The app was updated while Homey was open. Close this tab, refresh Homey in your browser (F5), open the settings of this app there and click “Open in a wide window” again.',
      framed:
        'This window only works as a browser tab of its own. Use the normal page in Homey.',
      no_crypto:
        'This browser cannot secure the connection with Homey. Use the normal page in Homey; that works as always.',
    },
  };

  function b64(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++)
      s += String.fromCharCode(bytes[i]);
    return root
      .btoa(s)
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  }
  function random() {
    var b = new Uint8Array(16);
    root.crypto.getRandomValues(b);
    return b64(b);
  }

  // SHA-256 (FIPS 180-4) and HMAC (RFC 2104) in plain script. On a page over
  // http the browser leaves out crypto.subtle, and the web app on the home
  // network is http. Only for the proof below; random numbers always come
  // from the browser.
  var START = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f,
    0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];
  var ROUND = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b,
    0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7,
    0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152,
    0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
    0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];
  function turn(x, n) {
    return (x >>> n) | (x << (32 - n));
  }
  function sha256(bytes) {
    var n = bytes.length;
    var size = ((n + 72) >> 6) << 6; // a 1, zeros and the length behind it
    var padded = new Uint8Array(size);
    padded.set(bytes);
    padded[n] = 0x80;
    var view = new DataView(padded.buffer);
    view.setUint32(size - 8, Math.floor(n / 0x20000000));
    view.setUint32(size - 4, n << 3);
    var h = START.slice();
    var w = [];
    for (var at = 0; at < size; at += 64) {
      var s = h.slice();
      for (var i = 0; i < 64; i++) {
        if (i < 16) w[i] = view.getInt32(at + 4 * i);
        else {
          var x = w[i - 15];
          var y = w[i - 2];
          w[i] =
            (w[i - 16] +
              w[i - 7] +
              (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) +
              (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10))) |
            0;
        }
        var a = s[0];
        var e = s[4];
        var one =
          s[7] +
          (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) +
          ((e & s[5]) ^ (~e & s[6])) +
          ROUND[i] +
          w[i];
        var two =
          (turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) +
          ((a & s[1]) ^ (a & s[2]) ^ (s[1] & s[2]));
        s.pop();
        s[3] = (s[3] + one) | 0;
        s.unshift((one + two) | 0);
      }
      for (var j = 0; j < 8; j++) h[j] = (h[j] + s[j]) | 0;
    }
    var out = new DataView(new ArrayBuffer(32));
    for (var k = 0; k < 8; k++) out.setInt32(4 * k, h[k]);
    return new Uint8Array(out.buffer);
  }
  function hmac(key, bytes) {
    var k = new Uint8Array(64);
    k.set(key.length > 64 ? sha256(key) : key);
    var round = function (pad, rest) {
      var b = new Uint8Array(64 + rest.length);
      for (var i = 0; i < 64; i++) b[i] = k[i] ^ pad;
      b.set(rest, 64);
      return sha256(b);
    };
    return round(0x5c, round(0x36, bytes));
  }

  function isNumber(x) {
    return typeof x === 'string' && /^[A-Za-z0-9_-]{22}$/.test(x);
  }
  function proof(win, key, parts) {
    var enc = new root.TextEncoder();
    var secret = enc.encode(key);
    var said = enc.encode(parts.join('|'));
    var subtle = win.crypto.subtle;
    if (!subtle) return Promise.resolve(b64(hmac(secret, said)));
    var how = { name: 'HMAC', hash: 'SHA-256' };
    return subtle
      .importKey('raw', secret, how, false, ['sign'])
      .then(function (k) {
        return subtle.sign('HMAC', k, said);
      })
      .then(function (s) {
        return b64(new Uint8Array(s));
      });
  }
  function originOf(url) {
    try {
      return new root.URL(url).origin;
    } catch (e) {
      void e; // not an address
      return '';
    }
  }
  function canLink(win) {
    return !!(
      win.crypto &&
      win.crypto.getRandomValues &&
      win.MessageChannel &&
      win.TextEncoder
    );
  }
  function canSecure(win) {
    return canLink(win) && !!win.crypto.subtle;
  }

  // --- Homey on the home network ------------------------------------
  // The number of a device at home: 10.x.x.x, 172.16-31.x.x or 192.168.x.x.
  function isHomeNumber(name) {
    var m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name);
    if (!m) return false;
    var n = m.slice(1).map(Number);
    if (Math.max.apply(null, n) > 255) return false;
    return (
      n[0] === 10 ||
      (n[0] === 172 && n[1] >= 16 && n[1] <= 31) ||
      (n[0] === 192 && n[1] === 168)
    );
  }
  function byItself(win) {
    var at = originOf(win.location.href);
    return at !== '' && originOf(win.document.referrer) === at;
  }
  // The https origin that goes with the web app at http://<number>, or ''.
  // Only from that address, and only for the ports of Homey itself: another
  // service at the same number is not Homey.
  function secureOf(address) {
    var at = new root.URL(address);
    if (at.protocol !== 'http:' || !isHomeNumber(at.hostname)) return '';
    if (!Object.prototype.hasOwnProperty.call(HOME_PORTS, at.port))
      return '';
    return (
      'https://' +
      at.hostname.split('.').join('-') +
      HOME_NAME +
      HOME_PORTS[at.port]
    );
  }
  // Where the tab opens for a frame in the web app on the home network, or
  // '' when it cannot. From the address of the frame, nothing else.
  function secureName(win) {
    return byItself(win) ? secureOf(win.location.href) : '';
  }
  // Did Homey open this tab? Never a window at the address of the tab
  // itself: that is where another app, or the web app over https, stands.
  function openedByHomey(win, home) {
    var own = originOf(win.location.href);
    var from = originOf(win.document.referrer);
    if (!own || !from || from === own || isNear(home)) return false;
    return OPENERS.indexOf(from) >= 0 || secureOf(from) === own;
  }
  // Only a window at the same origin lets this page look inside.
  function isNear(w) {
    try {
      return !!(w && w.document);
    } catch (e) {
      void e; // another origin, as it should be
      return false;
    }
  }
  // Does this browser get at the https name? Some routers do not pass on a
  // name for an address at home. One fixed file, without login.
  function looks(win, origin) {
    return new Promise(function (resolve) {
      var stop = win.AbortController ? new win.AbortController() : null;
      var end = function (yes) {
        win.clearTimeout(late);
        resolve(yes);
        if (stop) stop.abort(); // the rest of the file is of no use
      };
      var late = win.setTimeout(function () {
        end(false);
      }, LOOK_MS);
      if (!win.fetch) return end(false);
      var icon = new root.URL(
        '../assets/icon.svg',
        origin + win.location.pathname
      );
      win
        .fetch(icon.href, {
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          signal: stop ? stop.signal : undefined,
        })
        .then(
          function (r) {
            var type = String(r.headers.get('content-type') || '');
            end(r.status === 200 && /^image\/svg\+xml/i.test(type));
          },
          function () {
            end(false);
          }
        );
    });
  }
  // One place of a setting (0.7.0, settings/change.js).
  function isTap(m) {
    return m.op === 'api' && m.args[1] === TAP;
  }
  function isWrite(m) {
    return (
      m.op === 'set' ||
      m.op === 'unset' ||
      (m.op === 'api' && m.args[0] !== 'GET')
    );
  }

  // Where this page stands. In the Homey app on a phone the address has
  // webview=1; there the page may well be the top window.
  function role(win) {
    var at = win && win.location;
    if (!at || /[?&]webview=1(&|#|$)/.test(String(at.href || '')))
      return at ? 'app' : 'frame';
    return win.parent === win ? 'tab' : 'frame';
  }
  function inHomey(win) {
    return OPENERS.indexOf(originOf(win.document.referrer)) >= 0;
  }
  // Is the button of use here? In the frame at my.homey.app, on a screen
  // with room, in a browser that can do what is needed.
  function canOpen(win) {
    if (role(win) !== 'frame' || !win.document || !canSecure(win))
      return false;
    return inHomey(win) && hasRoom(win);
  }
  // The same question in the web app on the home network, where the answer
  // takes a moment: 'yes', or why not ('address': no https name goes with
  // this address, 'reach': this browser does not get there), or null when
  // this is not that web app, or a wide window is of no use here at all.
  function atHome(win) {
    var here =
      role(win) === 'frame' &&
      !!win.document &&
      !!win.location &&
      canLink(win) &&
      byItself(win) &&
      hasRoom(win);
    if (!here) return Promise.resolve(null);
    var name = secureName(win);
    if (!name) return Promise.resolve('address');
    return looks(win, name).then(function (yes) {
      return yes ? 'yes' : 'reach';
    });
  }
  // Where the button always is, for the line that says why it is not here.
  function toHomey(Homey) {
    Homey.openURL(OPENERS[0] + '/');
  }
  function hasRoom(win) {
    var s = win.screen || {};
    var a = s.width || 0;
    var b = s.height || 0;
    if (Math.max(a, b) === 0) return true; // not told
    return Math.max(a, b) >= MIN_SCREEN && Math.min(a, b) >= MIN_SHORT;
  }

  // A task without a timer: the next setTimeout starts a new line, so a
  // page out of sight never gets into the "once a minute" class.
  function hopper() {
    var ch = new root.MessageChannel();
    var jobs = [];
    ch.port1.onmessage = function () {
      var f = jobs.shift();
      if (f) f();
    };
    return function (f) {
      jobs.push(f);
      ch.port2.postMessage(0);
    };
  }

  // --- The frame in Homey -------------------------------------------
  //   o.win, o.Homey   the window and the Homey object of the frame
  //   o.state(s, why)  'opening', 'connected', 'closed' (why: 'ended'
  //                    here; without a reason the tab went away, which
  //                    may be F5)
  //   o.about()        what the tab gets with the welcome (language,
  //                    strings, tab)
  //   o.log(text)      why something was refused (tests)
  function host(o) {
    var win = o.win;
    var at = new root.URL(win.location.href); // may be read by the page
    // Where the tab stands: the only origin that is opened, believed and
    // answered. Without one nothing is.
    var there = inHomey(win) ? at.origin : secureName(win);
    var log = o.log || function () {};
    var opening = null;
    var link = null;
    var watching = null;
    var hop = hopper();

    function myIndex() {
      for (var i = 0; i < win.parent.length; i++)
        if (win.parent[i] === win) return i;
      return -1;
    }
    function begin(only) {
      opening = {
        key: random(),
        until: Date.now() + (only ? AGAIN_MS : OPEN_MS),
        only: only,
        asked: [],
      };
      return opening.key;
    }
    // Straight from the click: nothing may be waited for before this, or
    // the browser takes the new tab for a pop-up.
    // In the web app on the home network the browser gives the new tab a
    // copy of what the web app keeps for this session, the login too. Only
    // a page at that same address can throw it away, so the tab begins
    // there: the first lines of settings/index.html empty the copy and go
    // on to the https name. Without that, another website opened in the tab
    // later could get into the web app as this user (tried in Edge).
    function open() {
      if (!there) return log('no address');
      if (link) end('replaced');
      var key = begin(null);
      o.state('opening');
      var lang = String((o.about() || {}).language || '');
      o.Homey.openURL(
        at.origin +
          at.pathname +
          at.search +
          '#wide=' +
          key +
          (/^[a-z]{2}$/.test(lang) ? '&l=' + lang : '')
      );
    }

    function onMessage(e) {
      var m = e.data;
      if (!m || typeof m !== 'object' || m.tag !== TAG) return;
      if (!there || e.origin !== there) return log('origin');
      if (!e.source || e.source === win || e.source === win.parent)
        return log('source');
      var now = opening;
      if (!now || Date.now() > now.until) return log('no opening');
      if (now.only && now.only !== e.source) return log('other window');
      if (m.step === 'hello' && isNumber(m.a))
        return answerHello(now, m, e.source);
      if (m.step === 'open' && e.ports && e.ports[0])
        return answerOpen(now, m, e.source, e.ports[0]);
    }
    function answerHello(now, m, source) {
      var q = now.asked.filter(function (x) {
        return x.source === source && x.a === m.a;
      })[0];
      if (!q) {
        if (now.asked.length >= 4) return log('too many');
        q = { source: source, a: m.a, b: random(), i: myIndex() };
        now.asked.push(q);
      }
      proof(win, now.key, ['frame', q.a, q.b, q.i]).then(function (p) {
        source.postMessage(
          { tag: TAG, step: 'here', a: q.a, b: q.b, i: q.i, p: p },
          there
        );
      });
    }
    function answerOpen(now, m, source, port) {
      var q = now.asked.filter(function (x) {
        return x.source === source && x.b === m.b;
      })[0];
      if (!q) return log('not asked');
      opening = null; // used up, right or wrong
      proof(win, now.key, ['tab', q.a, q.b, q.i]).then(function (p) {
        if (p !== m.p) return log('wrong proof');
        connect(port, source);
      });
    }

    function connect(port, source) {
      if (link) end('replaced');
      var L = (link = {
        port: port,
        source: source,
        queue: [],
        busy: false,
        gap: false,
        batch: 0, // the messages with questions, counted
        app: false, // the last question was one to the app
        snap: null, // all settings as they were at snapAt
        snapAt: 0,
        writing: 0, // changes that wait or are under way
        turn: 0, // goes up with every change
        saved: {}, // when this tab last changed a setting, by key
      });
      port.onmessage = function (e) {
        if (link === L) onPort(L, e.data);
        else if (L.left) lastTaps(L, e.data);
      };
      // Not every browser tells this; then check() finds it out.
      if (port.addEventListener)
        port.addEventListener('close', function () {
          if (link === L) drop();
        });
      var hello = o.about() || {};
      hello.t = 'welcome';
      hello.next = begin(source); // for F5 in this same tab only
      port.postMessage(hello);
      watch();
      o.state('connected');
    }
    function drop(why) {
      var L = link;
      link = null;
      watch();
      o.state('closed', why);
      if (why) return;
      // 0.7.0: one tap is one change, and the tab may close right after it.
      // Such a change that still waits here is done all the same, in its
      // order, unless it is too old by then. Nothing else is: not a button
      // that makes the battery do something, not the mode.
      L.left = true;
      L.queue = L.queue.filter(isTap);
      next(L);
      knock(L.source, Date.now() + KNOCK_FOR_MS);
    }
    // What the tab still said while it closed, after its goodbye: the taps
    // that waited there (hurry in settings/change.js), and nothing else.
    function lastTaps(L, m) {
      if (!m || m.t !== 'calls' || !Array.isArray(m.list)) return;
      m.list.forEach(function (x) {
        if (x && allowed(x) && isTap(x)) L.queue.push(x);
      });
      next(L);
    }
    // The tab went away by itself, maybe for F5. Another website in that tab
    // does not get this message (there); what follows is as the first
    // time, with the number for F5.
    function knock(source, until) {
      if (link || !opening || opening.only !== source) return;
      if (source.closed || Date.now() > until) return;
      source.postMessage({ tag: TAG, step: 'again' }, there);
      win.setTimeout(function () {
        hop(function () {
          knock(source, until);
        });
      }, KNOCK_MS);
    }
    function end(why) {
      if (!link) return;
      try {
        link.port.postMessage({ t: 'bye', why: why });
        link.port.close();
      } catch (e) {
        log(String(e));
      }
      opening = null;
      drop(why);
    }

    function onPort(L, m) {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'ping') return void L.port.postMessage({ t: 'pong' });
      if (m.t === 'bye') return drop(); // F5, or the tab was closed
      if (m.t !== 'calls' || !Array.isArray(m.list)) return;
      if (L.queue.length === 0) L.app = false;
      L.batch++;
      m.list.forEach(function (x) {
        if (x) x.batch = L.batch;
        line(L, x);
      });
      next(L);
    }
    function line(L, m) {
      if (!m || !allowed(m)) return answer(L, m || {}, 'not_allowed');
      if (isWrite(m)) {
        m.counted = true;
        touched(L, m);
        L.writing++;
        L.turn++;
        L.snap = null;
      } else if (fromSnap(L, m)) return;
      L.queue.push(m);
    }
    // Which one now: a change before what only reads, changes in their
    // order. Then a question to the app and the settings that wait (one
    // question together) in turns, the app first, and what was asked last
    // before what waits longer: that is what the user looks at now.
    function nextOf(L) {
      var at = L.queue.findIndex(isWrite);
      if (at < 0) at = newest(L, L.app ? oneKey : isApi);
      if (at < 0) at = newest(L);
      var m = L.queue.splice(at, 1)[0];
      L.app = isApi(m);
      return m;
    }
    function newest(L, test) {
      var at = -1;
      L.queue.forEach(function (m, i) {
        if (test && !test(m)) return;
        if (at < 0 || m.batch > L.queue[at].batch) at = i;
      });
      return at;
    }
    function isApi(m) {
      return m.op === 'api';
    }
    function allowed(m) {
      var a = m.args;
      if (!Array.isArray(a)) return false;
      if (m.op === 'api')
        return (
          /^(GET|POST|PUT|DELETE)$/.test(a[0]) &&
          typeof a[1] === 'string' &&
          a[1].charAt(0) === '/'
        );
      // Never all settings at once: see Speed above.
      return (
        (m.op === 'get' || m.op === 'set' || m.op === 'unset') &&
        typeof a[0] === 'string'
      );
    }
    // code is ours (the tab makes a sentence of it), error what Homey
    // or the app said.
    function answer(L, m, code, error, value) {
      if (link !== L) return;
      if (m.counted) {
        touched(L, m);
        L.writing--;
        L.turn++;
        L.snap = null;
      }
      L.port.postMessage({
        t: 'answer',
        id: m.id,
        code: code || null,
        error: error
          ? String((error && error.message) || error) || 'error'
          : null,
        value: value === undefined ? null : value,
      });
    }

    // One question to Homey, as the page asks it: with a callback.
    function ask(m) {
      return new Promise(function (resolve, reject) {
        var a = m.args;
        var done = function (err, v) {
          if (err) reject(err);
          else resolve(v);
        };
        if (m.op === 'api') o.Homey.api(a[0], a[1], a[2], done);
        else if (m.op === 'set') o.Homey.set(a[0], a[1], done);
        else if (m.op === 'unset') o.Homey.unset(a[0], done);
        else o.Homey.get(a[0], done);
      });
    }
    function run(L, list) {
      return ask(list[0]).then(
        function (v) {
          list.forEach(function (m) {
            answer(L, m, null, null, v);
          });
        },
        function (e) {
          list.forEach(function (m) {
            answer(L, m, null, e || 'error');
          });
        }
      );
    }

    function next(L) {
      if (link !== L && !L.left) return;
      if (L.busy || L.gap || L.queue.length === 0) return;
      var m = nextOf(L);
      // The browser may have put this page to sleep: too old is never
      // done.
      if (!(Date.now() <= m.until)) {
        answer(L, m, 'too_late');
        return next(L);
      }
      L.busy = true;
      var free = false;
      var go = function () {
        if (free) return;
        free = true;
        L.busy = false;
        L.gap = true;
        win.setTimeout(function () {
          hop(function () {
            L.gap = false;
            next(L);
          });
        }, GAP);
      };
      win.setTimeout(go, SLOW_MS);
      job(L, m).then(go, go);
    }
    // Homey has a saved setting at once, the app a moment later: for a
    // short while that one is asked of Homey, by its key.
    function touched(L, m) {
      if (m.op !== 'api') L.saved[m.args[0]] = Date.now();
    }
    function oneKey(m) {
      if (m.op !== 'get' || m.alone) return false;
      var at = link && link.saved[m.args[0]];
      return !at || Date.now() - at > OWN_MS;
    }
    function has(all, m) {
      return (
        !!all &&
        typeof all === 'object' &&
        Object.prototype.hasOwnProperty.call(all, m.args[0])
      );
    }
    function fromSnap(L, m) {
      if (
        !oneKey(m) ||
        Date.now() - L.snapAt > SNAP_MS ||
        !has(L.snap, m)
      )
        return false;
      answer(L, m, null, null, L.snap[m.args[0]]);
      return true;
    }
    function sameRead(m) {
      return function (x) {
        return x.op === 'api' && !isWrite(x) && x.args[1] === m.args[1];
      };
    }
    // Takes what test() picks out of the line, m first.
    function take(L, m, test) {
      var list = [m];
      L.queue = L.queue.filter(function (x) {
        if (!test(x)) return true;
        list.push(x);
        return false;
      });
      return list;
    }
    function job(L, m) {
      if (isWrite(m)) return run(L, [m]);
      // The same page asked twice while it waited: one question.
      if (m.op === 'api') return run(L, take(L, m, sameRead(m)));
      if (!oneKey(m)) return run(L, [m]);
      // Several settings wait: ask the app once for all of them and hand
      // out only what was asked for. Out of sight also for one: the page
      // often asks for the next after it, and every answer takes up to a
      // second there. What is not in the answer is asked by its key.
      var list = take(L, m, oneKey);
      if (list.length === 1 && !win.document.hidden) return run(L, list);
      var turn = L.turn;
      var asked = Date.now();
      return ask({ op: 'api', args: ['GET', ALL, null] }).then(
        function (all) {
          var rest = list.filter(function (x) {
            if (!has(all, x)) return true;
            answer(L, x, null, null, all[x.args[0]]);
            return false;
          });
          alone(L, rest);
          // Kept only when nothing was changed meanwhile.
          if (L.writing > 0 || L.turn !== turn) return;
          L.snap = all;
          L.snapAt = asked;
        },
        function () {
          // Not all at once then: one by one, as the page itself does.
          alone(L, list);
        }
      );
    }
    function alone(L, list) {
      if (link !== L) return; // the tab went away meanwhile
      list.forEach(function (x) {
        x.alone = true;
      });
      L.queue = list.concat(L.queue);
      next(L); // after a slow answer nobody else sets the line going
    }

    // In sight again, and every 3 s while in sight: is the tab still
    // there? Out of sight no timer runs here (see Speed above).
    function watch() {
      if (watching !== null) win.clearInterval(watching);
      watching = null;
      if (!link) return;
      if (link.source.closed) return drop();
      if (!win.document.hidden)
        watching = win.setInterval(function () {
          if (link && link.source.closed) drop();
        }, 3000);
    }
    win.addEventListener('message', onMessage);
    win.document.addEventListener('visibilitychange', watch);
    win.addEventListener('pagehide', function () {
      end('page_closed');
    });
    return {
      open: open,
      // Also while the tab is away for a moment (F5): its number is of no
      // use any more then.
      end: function () {
        opening = null;
        if (link) end('ended');
        else o.state('closed', 'ended');
      },
      linked: function () {
        return link !== null;
      },
    };
  }

  // --- The tab ------------------------------------------------------
  //   o.win         the window
  //   o.state(s, why)   'connected', 'asleep' (no answer for some
  //                 seconds), 'gone' (for good; why: ended, replaced,
  //                 page_closed, homey_closed)
  //   o.words(code) the sentence for an error of the link (gone, unsure,
  //                 too_late, no_answer, not_allowed)
  //   o.needs()     the texts this page is drawn with (0.7.0)
  // connect() fails with one of the codes of SAY.
  function tab(o) {
    var win = o.win;
    var state = 'start';
    var port = null;
    var home = null; // the window of Homey; after F5 not known any more
    var frame = null;
    var again = null;
    var calls = {};
    var lastId = 0;
    var asked = 0; // the first ping without an answer yet
    var beat = null;
    var beatAt = 0;

    function set(s, why) {
      if (state === s) return;
      state = s;
      if (s !== 'failed') o.state(s, why);
    }
    // The copy of homey.js in this tab has no Homey around it: it asks
    // itself for the language and answers with nothing. Stop it before it
    // begins; the page ignores that Homey object in any case.
    function quiet() {
      var H = win.Homey;
      if (H && H.prototype)
        H.prototype._getOrigin = function () {
          return new Promise(function () {});
        };
    }
    // The number for F5 stays with this page of the browser's history, also
    // after a jump within the page (#help-…). It is of use to this window
    // only.
    function keepNumber() {
      if (again) win.history.replaceState({ wide: again }, '');
    }
    function connect() {
      var hash = String(win.location.hash || '');
      var m = /[#&]wide=([A-Za-z0-9_-]{22})(&|$)/.exec(hash);
      var kept = win.history.state && win.history.state.wide;
      var key = m ? m[1] : isNumber(kept) ? kept : null;
      // Out of the address bar and the history at once, used or not.
      // But a number for F5 stays until it is used: F5 may be pressed again
      // before there is a link.
      win.history.replaceState(
        !m && key ? { wide: key } : null,
        '',
        win.location.pathname + win.location.search
      );
      quiet();
      win.name = ''; // no other page finds this window by its name
      // Kept here only. In the window it would stay for every website that is
      // opened in this tab after this page.
      home = win.opener;
      win.opener = null;
      var no =
        win.top !== win
          ? 'framed'
          : !canSecure(win)
            ? 'no_crypto'
            : !key
              ? 'no_number'
              : m && (!home || home.closed)
                ? 'no_opener'
                : !openedByHomey(win, home)
                  ? 'wrong_opener'
                  : null;
      if (no) {
        set('failed');
        return Promise.reject(new Error(no));
      }
      // Did the web app run at this same https address in the tab that
      // opened this one? Then its login came along here as well.
      try {
        win.sessionStorage.clear();
      } catch (e) {
        void e; // nothing is kept here then
      }
      return meet(m ? home : null, key);
    }

    // up: the window with the frame. Without it (after F5) the frame has to
    // come here first.
    function meet(up, key) {
      return new Promise(function (resolve, reject) {
        var a = random();
        var done = false;
        var used = false;
        var hello = function (to) {
          to.postMessage({ tag: TAG, step: 'hello', a: a }, '*');
        };
        var ask = function () {
          for (var i = 0; up && i < up.length; i++) hello(up[i]);
        };
        var finish = function (err, H) {
          if (done) return;
          done = true;
          win.clearTimeout(stop);
          win.clearInterval(knock);
          win.removeEventListener('message', onHere);
          if (!err) return resolve(H);
          set('failed');
          reject(err);
        };
        var onHere = function (e) {
          var d = e.data;
          if (!d || typeof d !== 'object' || d.tag !== TAG) return;
          if (d.step === 'again' && !up && e.source)
            return hello(e.source);
          if (d.step !== 'here' || d.a !== a || used) return;
          if (!isNumber(d.b) || typeof d.i !== 'number') return;
          if (up && e.source !== up[d.i]) return;
          proof(win, key, ['frame', a, d.b, d.i])
            .then(function (p) {
              if (used || done || p !== d.p) return null;
              used = true;
              return proof(win, key, ['tab', a, d.b, d.i]);
            })
            .then(function (mine) {
              if (!mine) return;
              frame = e.source;
              var ch = new win.MessageChannel();
              port = ch.port1;
              port.onmessage = function (ev) {
                if (done || !ev.data || ev.data.t !== 'welcome') return;
                if (fits(ev.data)) return finish(null, welcome(ev.data));
                port.postMessage({ t: 'bye' }); // Homey has its page back
                finish(new Error('other_page'));
              };
              frame.postMessage(
                { tag: TAG, step: 'open', b: d.b, p: mine },
                '*',
                [ch.port2]
              );
            });
        };
        var stop = win.setTimeout(function () {
          finish(new Error('no_answer'));
        }, o.waitMs || 10000);
        var knock = win.setInterval(ask, 500);
        win.addEventListener('message', onHere);
        ask();
      });
    }

    // The texts come from the page in Homey. Was the app updated while that
    // page stood open, then this one is newer and misses some of them: it
    // would show their names (settings.shell.tab_today).
    function fits(w) {
      return (o.needs ? o.needs() : []).every(function (key) {
        return text(w.strings || {}, w.language, key) !== key;
      });
    }
    function welcome(w) {
      again = w.next;
      keepNumber();
      win.addEventListener('popstate', keepNumber);
      win.addEventListener('pagehide', function () {
        if (state !== 'gone') port.postMessage({ t: 'bye' });
      });
      // Back again from the memory of the browser: the link is gone, but a
      // fresh start with the kept number makes a new one.
      win.addEventListener('pageshow', function (e) {
        if (e.persisted) win.location.reload();
      });
      beatAt = Date.now();
      port.onmessage = onPort;
      if (port.addEventListener)
        port.addEventListener('close', function () {
          gone('page_closed');
        });
      beat = win.setInterval(ping, 2000);
      var H = facade(w.strings || {}, w.language);
      H.wideTab = w.tab;
      H.wideSaves = w.saves === true;
      H.wideExport = w.exp || null; // 0.7.7: checked by the page
      set('connected');
      return H;
    }

    function onPort(e) {
      var m = e.data || {};
      asked = 0;
      if (state === 'asleep') set('connected');
      if (m.t === 'bye') return gone(m.why);
      if (m.t !== 'answer') return;
      var c = calls[m.id];
      if (!c) return;
      delete calls[m.id];
      win.clearTimeout(c.timer);
      if (m.code) c.reject(fault(m.code));
      else if (m.error) c.reject(new Error(m.error));
      else c.resolve(m.value);
    }
    function ping() {
      if (home && home.closed) return gone('homey_closed');
      if (frame.closed) return gone('page_closed');
      // This page stood still itself (a print window): count from now.
      var now = Date.now();
      if (now - beatAt > 5000) asked = 0;
      beatAt = now;
      if (asked && now - asked > 4000) set('asleep');
      if (!asked) asked = now;
      port.postMessage({ t: 'ping' });
    }
    function gone(why) {
      if (state === 'gone') return;
      win.clearInterval(beat);
      set('gone', why);
      Object.keys(calls).forEach(function (id) {
        var c = calls[id];
        win.clearTimeout(c.timer);
        // A change that was on its way may or may not have arrived.
        c.reject(fault(c.write ? 'unsure' : 'gone'));
      });
      calls = {};
    }

    // Our own sentences come without the word "Error" in front.
    function fault(code) {
      var e = new Error(o.words(code));
      e.name = '';
      e.code = code;
      return e;
    }
    // What the page asks in one go travels as one message, so the frame can
    // put the settings together. A copy: the page may go on with its own.
    var bag = [];
    function send(m) {
      bag.push(JSON.parse(JSON.stringify(m)));
      if (bag.length > 1) return;
      Promise.resolve().then(function () {
        var list = bag;
        bag = [];
        port.postMessage({ t: 'calls', list: list });
      });
    }
    function call(op, args) {
      if (state === 'gone') return Promise.reject(fault('gone'));
      var m = { op: op, args: args };
      var write = isWrite(m);
      var kind = write ? 'write' : 'read';
      m.id = ++lastId;
      m.until = Date.now() + START_MS[kind];
      return new Promise(function (resolve, reject) {
        var c = { resolve: resolve, reject: reject, write: write };
        c.timer = win.setTimeout(function () {
          delete calls[m.id];
          reject(fault(write ? 'unsure' : 'no_answer'));
        }, ANSWER_MS[kind]);
        calls[m.id] = c;
        send(m);
      });
    }

    // The same shape as the Homey object in the frame (homey.js and
    // homey.settings.js): a promise, or a callback (error, value).
    function facade(strings, language) {
      var out = function (promise, callback) {
        if (typeof callback !== 'function') return promise;
        promise
          .then(function (v) {
            callback(null, v);
          })
          .catch(function (e) {
            callback(e);
          });
      };
      var plain = function (v) {
        return v === undefined ? null : v;
      };
      return {
        // 0.7.0: all of them, for the search on Hulp (settings/find.js).
        texts: strings,
        __: function (key, tokens) {
          return text(strings, language, key, tokens);
        },
        api: function (method, path, body, callback) {
          if (typeof body === 'function') {
            callback = body;
            body = null;
          }
          var m = String(method).toUpperCase();
          return out(call('api', [m, path, plain(body)]), callback);
        },
        get: function (key, callback) {
          if (typeof key === 'function') {
            callback = key;
            key = null;
          }
          return out(call('get', [plain(key)]), callback);
        },
        set: function (key, value, callback) {
          return out(call('set', [key, plain(value)]), callback);
        },
        unset: function (key, callback) {
          return out(call('unset', [key]), callback);
        },
        // In a tab of its own the browser may show its own box.
        confirm: function (question, icon, callback) {
          var cb = typeof icon === 'function' ? icon : callback;
          return out(Promise.resolve(win.confirm(question)), cb);
        },
        alert: function (message, icon, callback) {
          var cb = typeof icon === 'function' ? icon : callback;
          win.alert(message);
          return out(Promise.resolve(null), cb);
        },
        getLanguage: function (callback) {
          return out(Promise.resolve(language), callback);
        },
        ready: function () {},
      };
    }
    return { connect: connect };
  }

  // A text by its key, as homey.js finds it: an unknown key comes back.
  function text(strings, language, key, tokens) {
    var v = key;
    if (key && typeof key === 'object') v = key[language] || key.en;
    else {
      v = strings;
      String(key)
        .split('.')
        .forEach(function (k) {
          v =
            v !== null &&
            typeof v === 'object' &&
            Object.prototype.hasOwnProperty.call(v, k)
              ? v[k]
              : undefined;
        });
    }
    if (typeof v !== 'string') return key;
    Object.keys(tokens || {}).forEach(function (k) {
      v = v.split('__' + k + '__').join(tokens[k]);
    });
    return v;
  }

  // The sentence for a tab that is not linked (yet): in the language the
  // frame put in the address, else in that of the browser.
  function say(win, code, hash) {
    var m = /[#&]l=([a-z]{2})(&|$)/.exec(String(hash || ''));
    var lang = m ? m[1] : String((win.navigator || {}).language || '');
    var list = /^nl/.test(lang) ? SAY.nl : SAY.en;
    return list[code] || list.no_answer;
  }

  var api = {
    role: role,
    canOpen: canOpen,
    atHome: atHome,
    room: hasRoom,
    toHomey: toHomey,
    hmac: hmac, // for the tests
    host: host,
    tab: tab,
    say: say,
    SAY: SAY,
    OPENERS: OPENERS,
  };
  root.HbmWide = api;
})(globalThis);
