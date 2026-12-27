import { localDateStart } from '../db/time';
import type { Storage } from '../db/types';
import { EVAL_KEY, EVAL_SOURCE, evaluationRows } from '../ems/evaluate-day';
import { localTime } from '../ems/planner';
import type { TextLang } from '../ems/text-lang';
import { addDays } from '../roles/battery-periods';
import { weekNo, type WeekStart } from '../week';
import { reportRange } from './keeper';
import type { ReportKind } from './period';
import { readReport } from './read';
import {
  dueReports,
  readReportSent,
  readReportSettings,
  REPORT_SENT_META,
} from './ready';
import { reportTokens, type ReportTokens } from './text';

/**
 * 0.6.2: the signal "a report is ready" after a day was worked out for the
 * report: looks what is due (`ready.ts`), keeps that first, and only then
 * reads the figures and sends.
 */

/** Event in the database, one per signal. */
export const REPORT_READY_EVENT = 'report_ready';

export type ReportReady = (
  kind: ReportKind,
  tokens: ReportTokens,
  timeline: boolean
) => void;

export interface SignalAsk {
  nowMs: number;
  timeZone: string;
  lang: TextLang;
  /** The app setting `reportSettings`, as stored. */
  settings: unknown;
  /** 0.6.3: where a week begins (app setting). */
  weekStart: WeekStart;
  reportHour: number;
  /**
   * What `fillReportDay` answered (0 = all days are done). Absent: no day
   * was worked out, so nothing goes out; periods without a signal (tick off,
   * too long ago) are still marked as handled.
   */
  filled?: 0 | 1 | null;
}

/** Never throws because of `send` or one report: `failed` gets the error. */
export async function reportSignals(
  storage: Storage,
  ask: SignalAsk,
  send: ReportReady,
  failed: (error: unknown) => void
): Promise<void> {
  const { nowMs, timeZone, lang, weekStart } = ask;
  const nowS = Math.floor(nowMs / 1000);
  const L = localTime(nowMs, timeZone);
  const settings = readReportSettings(ask.settings);
  const range = ask.filled === undefined ? null : reportRange(storage);
  const raw = storage.getMeta(REPORT_SENT_META);
  const due = dueReports(
    readReportSent(raw),
    // Without SQLite there is no year report (`reportAnswer`).
    { ...settings, year: settings.year && storage.kind !== 'files' },
    {
      today: L.date,
      hour: Number(L.hm.slice(0, 2)),
      weekStart,
      reportHour: ask.reportHour,
      keptTo: range?.to ?? null,
      keptFrom: ask.filled === 0 ? null : (range?.from ?? null),
      evalReady: date =>
        (
          evaluationRows(
            storage.readContextFor(
              [EVAL_SOURCE],
              localDateStart(addDays(date, 1), timeZone) ?? nowS,
              nowS + 60,
              EVAL_KEY
            )
          ) as Array<{ date: string }>
        ).some(d => d.date === date),
    }
  );
  const state = JSON.stringify(due.state);
  // Before anything is sent: a restart from here on never sends twice.
  if (state !== raw) storage.setMeta(REPORT_SENT_META, state);

  for (const period of due.fire) {
    try {
      // The capacity only counts for figures that are not in the text.
      const data = await readReport(storage, period, {
        nowMs,
        timeZone,
        app: '',
        weekStart,
        capKwh: 0,
        alone: true,
      });
      if (data === null) continue; // nothing was measured
      const tokens = reportTokens(data, lang);
      try {
        storage.writeEvent({
          ts: nowS,
          kind: REPORT_READY_EVENT,
          text: `${period.kind} ${weekNo(period.key)}: ${tokens.text}`,
        });
      } catch (error) {
        failed(error); // the signal itself still goes out
      }
      send(period.kind, tokens, settings.timeline);
    } catch (error) {
      failed(error);
    }
  }
}
