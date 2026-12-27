/**
 * One answer of GET /backup for every state and every fault: the page is drawn
 * and tested with these, the core has to be able to give each of them. Becomes
 * test/backup/examples.ts. The names and numbers are made up.
 */
import type {
  BackupAsk,
  BackupFault,
  BackupFound,
  BackupGot,
  BackupJob,
  BackupLine,
  BackupOwn,
  BackupPart,
  BackupPrevious,
  BackupPut,
  BackupResult,
  BackupTodo,
  BackupView,
} from '../../lib/backup/types';

const id = '0123456789abcdef0123456789abcdef';
const back = { days: 40, from: '2027-02-01', to: '2027-03-12' };
const now = { days: 3, from: '2027-03-13', to: '2027-03-15' };
const all = { days: 43, from: '2027-02-01', to: '2027-03-15' };
const hole = { from: '2027-03-12 21:14', to: '2027-03-13 10:05' };
const sum = { days: 39, kwh: 452.3, eur: 131.27 };
const madeAt = '2027-03-12 21:14';
const MB = 1_000_000;
/** 15 March 2027, 14:02 in Amsterdam. */
const T = 1_805_115_720_000;
const MIN = 60_000;

const base: BackupView = {
  can: 'yes',
  now,
  last: null,
  steers: null,
  job: null,
  result: null,
  previous: null,
  cost: null,
};
const had: BackupView = { ...base, now: back };

// The devices of the app: all four were paired again, under the same name.
const battery: BackupOwn = {
  id: 'old-battery',
  name: 'Thuisaccu',
  kind: 'battery',
  state: 'linked',
};
const pv: BackupOwn = {
  id: 'old-pv',
  name: 'Panelen op de accu',
  kind: 'pv',
  state: 'linked',
};
const p1: BackupOwn = {
  id: 'old-p1',
  name: 'P1-meter',
  kind: 'p1meter',
  state: 'linked',
};
const plug: BackupOwn = {
  id: 'old-plug',
  name: 'Accustekker',
  kind: 'plug',
  state: 'linked',
  atBattery: true,
};
const found: BackupFound = {
  madeAt,
  version: '0.7.2',
  span: back,
  adds: true,
  hole,
  own: [battery, pv, p1, plug],
  waitMs: null,
  drops: null,
};
const same = (o: BackupOwn): BackupOwn => ({ ...o, state: 'same' });

const make = (
  step: BackupJob['step'],
  more: Partial<BackupJob>
): BackupView => ({
  ...had,
  job: { id, kind: 'make', step, pct: null, ...more },
});
const take = (
  step: BackupJob['step'],
  more: Partial<BackupJob>
): BackupView => ({
  ...base,
  job: { id, kind: 'take', step, pct: null, madeAt, ...more },
});
const good = (
  more: Partial<BackupFound>,
  view: Partial<BackupView> = {}
): BackupView => ({
  ...take('checked', { found: { ...found, ...more }, untilMs: T + 60 * MIN }),
  last: { madeAt, span: back, size: 28.7 * MB },
  ...view,
});
const wrong = (step: BackupJob['step'], fault: BackupFault): BackupView =>
  take(step, { fault });

const before: BackupPrevious = {
  kind: 'before',
  at: '2027-03-15 14:02',
  span: now,
  size: 6 * MB,
};
const after: BackupPrevious = {
  kind: 'after',
  at: '2027-03-16 09:30',
  span: all,
  size: 112 * MB,
};
const whole: BackupTodo[] = [
  { k: 'battery', mode: 'fixed', watts: 1500 },
  {
    k: 'limits',
    name: 'Thuisaccu',
    was: { chargeW: 2400, dischargeW: 1100 },
    is: { chargeW: 800, dischargeW: 800 },
  },
  {
    k: 'sets',
    name: 'Thuisaccu',
    was: [
      ['poll_interval', '20'],
      ['verify_interval', '0'],
      ['order_base', '6'],
      ['order_again', 'false'],
    ],
  },
  {
    k: 'sets',
    name: 'P1-meter',
    was: [
      ['read_interval', '30'],
      ['phase_capacity', '35'],
    ],
  },
  { k: 'missing', names: ['Droger'] },
  { k: 'hidden', names: ['Lamp hal'] },
  { k: 'gone', names: ['Slimme meter'] },
  { k: 'unrecorded', names: ['Vaatwasser', 'Koelkast'], more: 0 },
  { k: 'intervene' },
  { k: 'planned', names: ['Wasmachine'], night: true, away: false },
  { k: 'counting', days: 3 },
  { k: 'live', fromMs: T + 10 * MIN },
];
const changed: BackupResult = {
  did: 'changed',
  of: 'take',
  atMs: T,
  trial: { step: 'busy', untilMs: T + 10 * MIN },
  settings: 'backup',
  facts: { span: back, hole, sum, file: null },
  todo: whole,
};
const last = { madeAt, span: back, size: 28.7 * MB };
const put = (more: Partial<BackupResult>): BackupView => ({
  ...base,
  now: all,
  last,
  previous: before,
  result: { ...changed, ...more },
});
const sure = { step: 'done', untilMs: T + 10 * MIN } as const;
const not = (
  did: BackupResult['did'],
  of: BackupResult['of'] = 'take'
): BackupResult => ({ did, of, atMs: T, todo: [] });

export const VOORBEELDEN: Record<string, BackupView> = {
  // Nothing going on.
  oude_homey: { ...base, can: 'old_homey', now: null },
  app_start_nog_op: { ...base, can: 'starting', now: null },
  geen_database: { ...base, can: 'no_data', now: null },
  rust_leeg: { ...base, now: null },
  rust_nog_niets: had,
  rust_met_laatste: {
    ...had,
    last: { madeAt, span: back, size: 28.7 * MB },
    cost: {
      kind: 'check',
      tookS: 74,
      cpuS: 9,
      topMb: 111,
      stillMs: 38,
      warned: 0,
    },
  },

  // Making.
  maken_kopie: make('copy', {}),
  maken_inpakken: make('pack', { pct: 45 }),
  maken_langzamer: make('pack', { pct: 52, slow: true }),
  gemaakt: make('made', {
    pct: 100,
    file: { name: 'HBM-back-up-2027-03-12.hbm', size: 28.7 * MB, span: back },
    untilMs: T + 60 * MIN,
  }),
  maken_geen_ruimte: make('copy', {
    fault: { code: 'no_room', needMb: 640, freeMb: 420 },
  }),
  maken_mislukt: make('pack', { fault: { code: 'make_failed' } }),
  maken_homey_druk: make('pack', { fault: { code: 'homey_busy' } }),

  // Checking.
  binnenhalen: take('receive', { pct: 44, got: 12.6 * MB, size: 28.7 * MB }),
  nakijken: take('check', { pct: 60 }),
  goed: good({}),
  goed_alles_al: good(
    { adds: false, hole: null, own: found.own.map(same) },
    { now: all }
  ),
  goed_nieuwere_app: good({ version: '0.7.4', later: true }),

  // Before it can begin, in the order of the sheet.
  goed_accu_mist: good({
    own: [{ ...battery, state: 'missing', must: true }, pv, p1, plug],
  }),
  goed_vraag_stekker: good({
    own: [
      battery,
      pv,
      p1,
      { ...plug, state: 'ask', choices: [{ id: 'new-1', name: 'Wasmachine' }] },
    ],
  }),
  goed_vraag_zelfde_naam: good({
    own: [
      battery,
      pv,
      p1,
      {
        ...plug,
        state: 'ask',
        choices: [{ id: 'new-3', name: 'Accustekker' }],
      },
    ],
  }),
  goed_vraag_stekkers: good({
    own: [
      battery,
      pv,
      p1,
      {
        id: 'old-kettle',
        name: 'Waterkoker',
        kind: 'plug',
        state: 'ask',
        choices: [
          { id: 'new-1', name: 'Wasmachine' },
          { id: 'new-2', name: 'Droger' },
        ],
      },
    ],
  }),
  goed_stekker_gezegd: good({
    own: [battery, pv, p1, { ...plug, now: 'Stekker schuur', said: true }],
  }),
  goed_eigen_mist: good({
    own: [battery, pv, p1, { ...plug, state: 'missing' }],
  }),
  goed_eigen_misten: good({
    own: [
      battery,
      { ...pv, state: 'missing' },
      p1,
      { ...plug, state: 'missing' },
    ],
  }),
  goed_app_stuurt: good({}, { steers: 'live' }),
  goed_accu_zegt_niets: good({}, { steers: 'owed' }),
  goed_wachten: good({ waitMs: 7 * MIN }),
  goed_wachten_even: good({ waitMs: 40_000 }),
  goed_vorige_gaat_weg: good(
    { drops: '2027-03-03 20:10' },
    { previous: { ...before, at: '2027-03-03 20:10' } }
  ),
  goed_andere_gaat_weg: good(
    { drops: after.at },
    { previous: { ...after, at: after.at } }
  ),

  // The file is not good, or the job stopped.
  fout_geen_back_up: wrong('receive', { code: 'not_ours' }),
  fout_export: wrong('receive', { code: 'export' }),
  fout_nieuwer: wrong('receive', { code: 'newer', v: '0.9.0' }),
  fout_nieuwere_vorm: wrong('receive', { code: 'newer', v: null }),
  fout_half: wrong('receive', { code: 'half', missingMb: 12 }),
  fout_andere_homey: wrong('receive', { code: 'other_homey' }),
  fout_andere_tijdzone: wrong('receive', {
    code: 'other_zone',
    zone: 'Europe/London',
  }),
  fout_toekomst: wrong('receive', { code: 'future' }),
  fout_beschadigd: wrong('check', { code: 'damaged' }),
  fout_geen_ruimte: wrong('check', {
    code: 'no_room',
    needMb: 640,
    freeMb: 420,
  }),
  fout_homey_druk: wrong('merge', { code: 'homey_busy' }),
  fout_samenvoegen: wrong('merge', { code: 'merge_failed' }),

  // Putting back.
  samenvoegen: take('merge', { pct: 45, found }),
  klaar_voor_herstart: take('ready', {
    pct: 100,
    found,
    untilMs: T + 60 * MIN,
  }),
  terug_proef: put({}),
  terug_geen_plan: put({
    trial: { step: 'late', untilMs: T + 30 * MIN },
    todo: [{ k: 'counting', days: 3 }],
  }),
  terug_zeker: put({ trial: sure, todo: [{ k: 'live', fromMs: null }] }),
  terug_accu_onbekend: put({
    trial: sure,
    todo: [
      { k: 'battery', mode: 'unknown' },
      { k: 'live', fromMs: null },
    ],
  }),
  terug_accu_stil: put({
    trial: sure,
    todo: [
      { k: 'battery', mode: 'fixed', watts: 0 },
      { k: 'live', fromMs: null },
    ],
  }),
  terug_andere_lijst: put({
    todo: [
      { k: 'battery', mode: 'fixed', watts: -800 },
      { k: 'missing', names: ['Droger', 'Accustekker'] },
      { k: 'gone', names: ['Slimme meter', 'Vriezer'] },
      {
        k: 'unrecorded',
        names: ['Vaatwasser', 'Koelkast', 'Lamp hal'],
        more: 4,
      },
      { k: 'planned', names: [], night: false, away: true },
      { k: 'counting', days: 1 },
      { k: 'live', fromMs: T + 10 * MIN },
    ],
  }),
  terug_telt_anders: put({
    facts: {
      span: back,
      hole,
      sum,
      file: { days: 39, kwh: 455.1, eur: 131.27 },
    },
  }),
  terug_die_van_nu: put({
    settings: 'now',
    trial: sure,
    facts: { span: back, hole: null, sum: { ...sum, eur: null }, file: null },
    todo: [{ k: 'live', fromMs: null }],
  }),
  terug_alles_gedaan: put({ trial: sure, todo: [] }),
  terug_lijst_leeg: { ...base, now: all, last, previous: before },
  vanzelf_terug: { ...base, result: not('failed') },
  niet_op_tijd: { ...base, result: not('expired') },
  geweigerd_live: { ...base, steers: 'live', result: not('refused') },
  schijf_vol: { ...base, result: not('no_room') },

  // "Zet die terug".
  vorige_app_stuurt: {
    ...base,
    now: all,
    last,
    previous: before,
    steers: 'live',
  },
  vorige_accu_zegt_niets: {
    ...base,
    now: all,
    last,
    previous: before,
    steers: 'owed',
  },
  vorige_klaar_voor_herstart: {
    ...base,
    now: all,
    last,
    previous: before,
    job: { id, kind: 'undo', step: 'ready', pct: 100, untilMs: T + 60 * MIN },
  },
  vorige_terug: {
    ...base,
    last,
    previous: after,
    result: {
      ...not('undone', 'undo'),
      to: { at: before.at, kind: 'before' },
      todo: [{ k: 'live', fromMs: null }],
    },
  },
  vorige_weer_vooruit: {
    ...base,
    now: all,
    previous: before,
    result: {
      ...not('undone', 'undo'),
      to: { at: after.at, kind: 'after' },
      todo: [{ k: 'live', fromMs: null }],
    },
  },
  vorige_niet_op_tijd: {
    ...base,
    now: all,
    previous: before,
    result: not('expired', 'undo'),
  },
  vorige_geweigerd: {
    ...base,
    now: all,
    previous: before,
    steers: 'live',
    result: not('refused', 'undo'),
  },
  vorige_schijf_vol: {
    ...base,
    now: all,
    previous: before,
    result: not('no_room', 'undo'),
  },

  // Somebody else is at work: the answer to a POST.
  ander_scherm_bezig: { ...make('pack', { pct: 45 }), no: 'busy' },
};

/** One of every question the page can ask. */
export const VRAGEN: { [K in BackupAsk['do']]: Extract<BackupAsk, { do: K }> } =
  {
    make: { do: 'make' },
    take: { do: 'take', head: 'SEJNLUJBQ0stVVAgMQo=', size: 28.7 * MB },
    look: { do: 'look' },
    link: { do: 'link', old: 'old-plug', to: 'new-1' },
    ask: { do: 'ask', old: 'old-plug' },
    merge: { do: 'merge', settings: 'backup' },
    undo: { do: 'undo' },
    stop: { do: 'stop' },
    forget: { do: 'forget' },
    self: { do: 'self' },
    limits: { do: 'limits' },
    done: { do: 'done', k: 'intervene' },
    seen: { do: 'seen' },
  };

/** The parts, and what comes back when that job is not there any more. */
export const STUKKEN: {
  part: BackupPart[];
  put: BackupPut;
  got: BackupGot[];
} = {
  part: [
    { id, at: 0, size: 28.7 * MB, b64: 'SEJNLUJBQ0stVVAgMQo=' },
    { id, gone: true },
  ],
  put: { id, at: 262_144, b64: 'AAAA' },
  got: [
    { id, got: 524_288 },
    { id, got: null },
  ],
};

/** The line on Vandaag. */
export const VANDAAG: Record<string, BackupLine> = {
  start_opnieuw: { k: 'restart', of: 'take', untilMs: T + 60 * MIN },
  start_opnieuw_vorige: { k: 'restart', of: 'undo', untilMs: T + 60 * MIN },
  nog_te_doen: { k: 'todo', n: 4 },
  nog_een_te_doen: { k: 'todo', n: 1 },
  alleen_live: { k: 'todo', n: 1, live: null },
  alleen_live_straks: { k: 'todo', n: 1, live: T + 6 * MIN },
  geen_plan: { k: 'late' },
  vanzelf_terug: { k: 'failed' },
  niet_op_tijd: { k: 'expired', of: 'take' },
  niet_op_tijd_vorige: { k: 'expired', of: 'undo' },
  geweigerd: { k: 'refused', of: 'take' },
  geweigerd_vorige: { k: 'refused', of: 'undo' },
  schijf_vol: { k: 'no_room', of: 'take' },
  schijf_vol_vorige: { k: 'no_room', of: 'undo' },
};
