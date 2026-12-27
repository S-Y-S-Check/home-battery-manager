/* EmsSymbols 1 (0.5.0): the symbols of Home Battery Manager, one set
   for the settings page and the widgets. This file is the original; the
   settings page and every widget that draws a symbol carry an exact copy
   at the top of their script (indented; a copy can never go missing).
   test/settings/symbols-copies.test.ts keeps every copy the same: change
   this file, then copy it (no build step). Plain ES5 for old web views.
   Rules: 24 x 24, no emoji, no text inside a drawing (the word next to it
   is the text), colours by CSS class (CSS below, added once), so a dark
   theme follows. Which step fits the data: lib/view/symbols.ts. */
(function (root) {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var STYLE_ID = 'ems-sym-css';

  // The kinds and their values: weather (8), sun (4 steps), price
  // (5 steps) and what the battery does (6).
  var KINDS = {
    wx: [
      'clear',
      'partly',
      'cloudy',
      'fog',
      'rain',
      'snow',
      'storm',
      'night',
    ],
    sun: [1, 2, 3, 4],
    price: [1, 2, 3, 4, 5],
    act: ['self', 'charge', 'hold', 'res', 'dis', 'sell'],
  };

  // The colours of the parts; a dark theme changes some of them (DARK).
  var LIGHT = [
    '.ds-sym{width:1.3em;height:1.3em;flex:none;',
    'vertical-align:-0.28em;overflow:visible}',
    '.ds-sym *{fill:none;stroke:currentColor;stroke-width:1.6;',
    'stroke-linecap:round;stroke-linejoin:round}',
    '.ds-sym .ds-y{fill:#f6c445;stroke:#c98a00}',
    '.ds-sym .ds-pale{fill:#f9e3a6;stroke:#d6b25a}',
    '.ds-sym .ds-ys{stroke:#d99a00}',
    '.ds-sym .ds-pr{stroke:#dcbb6a}',
    '.ds-sym .ds-bold{stroke-width:2.2}',
    '.ds-sym .ds-cl{fill:#e9edf2}',
    '.ds-sym .ds-b{stroke:#2f6fdb}',
    '.ds-sym .ds-f{fill:currentColor;stroke:none}',
    '.ds-sym .ds-m{fill:#f3e7b8;stroke:#a8924a}',
    '.ds-sym .ds-g{fill:#2e9b5f;stroke:#2e9b5f}',
    '.ds-sym .ds-n{fill:#8c96a5;stroke:#8c96a5}',
    '.ds-sym .ds-o{fill:#d97706;stroke:#d97706}',
    '.ds-sym .ds-c1{fill:#17663e;stroke:#17663e}',
    '.ds-sym .ds-c2{fill:#38a169;stroke:#38a169}',
    '.ds-sym .ds-c3{fill:#8c96a5;stroke:#8c96a5}',
    '.ds-sym .ds-c4{fill:#e07b00;stroke:#e07b00}',
    '.ds-sym .ds-c5{fill:#c62828;stroke:#c62828}',
    '.ds-sym .ds-cr{stroke:#ffffff;stroke-width:1;opacity:0.5}',
    '.ds-sym .ds-ce{stroke:#ffffff;stroke-width:1.8}',
    '.ds-sym .ds-e{opacity:0.35;stroke-width:1.2}',
    '.ds-sym .ds-thin{stroke-width:1.2;opacity:0.6}',
    '.ds-sym .ds-seam{stroke-width:1.2}',
    '.ds-sym .ds-dash{stroke-dasharray:2.4 3.9;stroke-width:1.9}',
    '.ds-pair{display:inline-flex;align-items:center;gap:0.3em}',
  ];
  var DARK = [
    '.ds-cl{fill:#3a4049}',
    '.ds-b{stroke:#6fa3ff}',
    '.ds-m{fill:#d9cc95;stroke:#b9a35a}',
    '.ds-pale{fill:#8a7438;stroke:#c9a54a}',
    '.ds-pr{stroke:#a88a3c}',
    '.ds-g{fill:#3fb67a;stroke:#3fb67a}',
    '.ds-n{fill:#9aa4b2;stroke:#9aa4b2}',
    '.ds-o{fill:#f59e0b;stroke:#f59e0b}',
    '.ds-c1{fill:#2f9e63;stroke:#2f9e63}',
    '.ds-c2{fill:#5cc98a;stroke:#5cc98a}',
    '.ds-c3{fill:#9aa4b2;stroke:#9aa4b2}',
    '.ds-c4{fill:#f59e0b;stroke:#f59e0b}',
    '.ds-c5{fill:#ef5350;stroke:#ef5350}',
  ];
  function dark(scope) {
    return DARK.map(function (r) {
      return scope + ' .ds-sym ' + r;
    });
  }
  // Dark on the settings page when the phone asks for it (measured in the
  // Homey app); in a widget (body.homey-widget) only under the class
  // Homey's dashboard sets with its dark theme (Athom docs), as the
  // dashboard may be light while the phone is dark.
  var CSS = LIGHT.concat(
    ['@media (prefers-color-scheme: dark){'],
    dark('body:not(.homey-widget)'),
    ['}'],
    dark('.homey-dark-mode')
  ).join('\n');

  function r2(v) {
    return Math.round(v * 100) / 100;
  }
  function has(map, k) {
    return Object.prototype.hasOwnProperty.call(map, k);
  }
  // Rays around a centre: n lines from radius r1 to r2.
  function rays(cx, cy, r1, rb, n, cls) {
    var out = [];
    for (var i = 0; i < n; i++) {
      var a = (Math.PI * 2 * i) / n;
      out.push([
        'line',
        {
          x1: r2(cx + Math.cos(a) * r1),
          y1: r2(cy + Math.sin(a) * r1),
          x2: r2(cx + Math.cos(a) * rb),
          y2: r2(cy + Math.sin(a) * rb),
          class: cls,
        },
      ]);
    }
    return out;
  }
  var CLOUD =
    'M6.5 18.5H17.5A3.6 3.6 0 0 0 17.9 11.3A5.3 5.3 0 0 0 7.7 10.6' +
    'A4 4 0 0 0 6.5 18.5Z';
  var CLOUD_UP =
    'M6.5 14H17.5A3.4 3.4 0 0 0 17.8 7.2A5 5 0 0 0 8.1 6.7' +
    'A3.7 3.7 0 0 0 6.5 14Z';
  var CLOUD_LOW =
    'M9.5 20H18.6A3 3 0 0 0 18.8 14A4.4 4.4 0 0 0 10.7 13.4' +
    'A3.4 3.4 0 0 0 9.5 20Z';
  var CLOUD_BACK =
    'M13 9.6H19.2A2.4 2.4 0 0 0 19.3 4.8A3.4 3.4 0 0 0 12.8 4.6' +
    'A2.5 2.5 0 0 0 13 9.6Z';
  // 0.7.2 (owner, 26-12: the lying battery looked like an AA cell): the
  // battery upright, as settings/tower.js draws it: its head, a body, and
  // what it does beside it. They stand 17 to 20 px high in the text: one line
  // in the body (two read as a ladder), and what it does as large as it goes.
  var BATTERY = [
    ['rect', { x: 0.9, y: 2, width: 8.2, height: 20, rx: 1.2 }],
    [
      'rect',
      { x: 0.9, y: 2, width: 8.2, height: 5.4, rx: 0.8, class: 'ds-f' },
    ],
    ['path', { d: 'M0.9 14.6H9.1', class: 'ds-seam' }],
  ];

  // 0.5.0: a sale to the grid: a battery that discharges (as dis,
  // smaller) beside a pylon of the grid.
  var SELL = [
    ['rect', { x: 0.9, y: 6, width: 5.8, height: 15.6, rx: 1 }],
    [
      'rect',
      { x: 0.9, y: 6, width: 5.8, height: 4.2, rx: 0.6, class: 'ds-f' },
    ],
    ['path', { d: 'M0.9 15.8H6.7', class: 'ds-seam' }],
    ['path', { d: 'M9.3 9.8L13.1 13.6L9.3 17.4', class: 'ds-bold' }],
    [
      'path',
      {
        d: 'M16.4 21.5L19.2 3L22 21.5M15.2 7H23.2M16 11.5H22.4M17.6 15.5H20.8',
      },
    ],
  ];

  // Each kind: a value in, the parts of its drawing out (or null).
  var DRAW = {
    wx: function (k) {
      var up = [['path', { d: CLOUD_UP, class: 'ds-cl' }]];
      var map = {
        clear: [
          ['circle', { cx: 12, cy: 12, r: 4.2, class: 'ds-y' }],
        ].concat(rays(12, 12, 6.8, 9.6, 8, 'ds-ys')),
        partly: [['circle', { cx: 9, cy: 9, r: 3.3, class: 'ds-y' }]]
          .concat(rays(9, 9, 5.3, 7.4, 8, 'ds-ys'))
          .concat([['path', { d: CLOUD_LOW, class: 'ds-cl' }]]),
        cloudy: [
          ['path', { d: CLOUD_BACK, class: 'ds-cl ds-thin' }],
          ['path', { d: CLOUD, class: 'ds-cl' }],
        ],
        fog: up.concat([['path', { d: 'M4 17.5H20M6 20.8H18' }]]),
        rain: up.concat([
          [
            'path',
            {
              d: 'M8.5 16.5L7.3 20.5M12.5 16.5L11.3 20.5M16.5 16.5L15.3 20.5',
              class: 'ds-b',
            },
          ],
        ]),
        snow: up.concat([
          ['circle', { cx: 8, cy: 18, r: 1.1, class: 'ds-f' }],
          ['circle', { cx: 12, cy: 20.5, r: 1.1, class: 'ds-f' }],
          ['circle', { cx: 16, cy: 18, r: 1.1, class: 'ds-f' }],
        ]),
        storm: up.concat([
          [
            'path',
            {
              d: 'M12.6 12.5L9.4 18H12.2L10.8 22.4L15.6 16.2H12.8L14.4 12.5Z',
              class: 'ds-y',
            },
          ],
        ]),
        night: [
          [
            'path',
            {
              d: 'M15.8 4.2A8 8 0 1 0 19.8 17.6A6.4 6.4 0 0 1 15.8 4.2Z',
              class: 'ds-m',
            },
          ],
          ['circle', { cx: 19.6, cy: 6.4, r: 0.9, class: 'ds-f' }],
        ],
      };
      return has(map, k) ? map[k] : null;
    },
    // Four steps of sun: always a sun; more and longer rays with each
    // step (the first one pale, the last one bold).
    sun: function (s) {
      if (KINDS.sun.indexOf(s) < 0) return null;
      var k = s - 1;
      return [
        [
          'circle',
          {
            cx: 12,
            cy: 12,
            r: [3.6, 4, 4.2, 4.9][k],
            class: s === 1 ? 'ds-y ds-pale' : 'ds-y',
          },
        ],
      ].concat(
        rays(
          12,
          12,
          [5.8, 6.2, 6.5, 6.9][k],
          [7.4, 9, 9.3, 11.2][k],
          s <= 2 ? 4 : 8,
          ['ds-ys ds-pr', 'ds-ys', 'ds-ys', 'ds-ys ds-bold'][k]
        )
      );
    },
    // Five steps of price (owner, 18-12: the old rising bars looked like
    // a phone's signal): a euro coin whose colour follows the step, dark
    // green (very cheap), green, grey (average), orange, red (very dear).
    // The word next to it says the step as well.
    price: function (s) {
      if (KINDS.price.indexOf(s) < 0) return null;
      return [
        ['circle', { cx: 12, cy: 12, r: 9.6, class: 'ds-c' + s }],
        ['circle', { cx: 12, cy: 12, r: 7.6, class: 'ds-cr' }],
        [
          'path',
          { d: 'M15.2 8.7A4.4 4.4 0 1 0 15.2 15.3', class: 'ds-ce' },
        ],
        ['path', { d: 'M7.3 10.9H12.6M7.3 13.1H12.6', class: 'ds-ce' }],
      ];
    },
    // What the battery does: a battery with beside it an arrow out (supplies
    // the house), a flash (charges), a pause (holds) or two arrows
    // (discharges at a set power), a kept part in it (the backup reserve); a
    // smaller battery with an arrow to a pylon (sells to the grid).
    act: function (k) {
      if (k === 'sell') return SELL;
      var map = {
        self: [
          [
            'path',
            {
              d: 'M11.8 13H21.4M16.8 8.2L21.6 13L16.8 17.8',
              class: 'ds-bold',
            },
          ],
        ],
        charge: [
          [
            'path',
            {
              d: 'M18.8 3.8L11.2 13.8H15.8L13.8 21.8L22.8 10.8H17.8Z',
              class: 'ds-f',
            },
          ],
        ],
        hold: [['path', { d: 'M14 8V18M19.6 8V18', class: 'ds-bold' }]],
        res: [
          [
            'rect',
            {
              x: 0.9,
              y: 14.6,
              width: 8.2,
              height: 7.4,
              rx: 0.8,
              class: 'ds-f',
            },
          ],
          ['path', { d: 'M12.4 14.6H21.2', class: 'ds-dash' }],
        ],
        dis: [
          [
            'path',
            {
              d: 'M11.8 8.6L16.2 13L11.8 17.4M17.2 8.6L21.6 13L17.2 17.4',
              class: 'ds-bold',
            },
          ],
        ],
      };
      return has(map, k) ? BATTERY.concat(map[k]) : null;
    },
  };

  function docOf(doc) {
    return doc || root.document || null;
  }

  // The CSS of the drawings, once per page (only where the page has a
  // head; a test stand-in may have none).
  function install(doc) {
    var d = docOf(doc);
    if (!d || !d.head || !d.getElementById) return false;
    if (d.getElementById(STYLE_ID)) return true;
    var st = d.createElement('style');
    st.id = STYLE_ID;
    st.textContent = CSS;
    d.head.appendChild(st);
    return true;
  }

  // The drawing of a kind and value as an SVG element, or null for one
  // it does not know. Hidden from screen readers: the word is beside it.
  function draw(kind, value, doc) {
    var parts = has(DRAW, kind) ? DRAW[kind](value) : null;
    var d = docOf(doc);
    if (!parts || !d) return null;
    install(d);
    var make = function (tag, attrs) {
      var node = d.createElementNS(NS, tag);
      Object.keys(attrs).forEach(function (k) {
        node.setAttribute(k, String(attrs[k]));
      });
      return node;
    };
    var svg = make('svg', {
      viewBox: '0 0 24 24',
      class: 'ds-sym ds-' + kind,
      'aria-hidden': 'true',
      focusable: 'false',
    });
    parts.forEach(function (p) {
      svg.appendChild(make(p[0], p[1]));
    });
    return svg;
  }

  // A symbol with its word: a span "[drawing] word". Without a drawing
  // (unknown value) the word alone.
  function pair(kind, value, word, doc) {
    var d = docOf(doc);
    var span = d.createElement('span');
    span.className = 'ds-pair';
    var svg = draw(kind, value, d);
    if (svg) span.appendChild(svg);
    span.appendChild(d.createTextNode(String(word)));
    return span;
  }

  root.EmsSymbols = {
    version: 1,
    KINDS: KINDS,
    css: CSS,
    install: install,
    draw: draw,
    pair: pair,
  };
})(globalThis);
