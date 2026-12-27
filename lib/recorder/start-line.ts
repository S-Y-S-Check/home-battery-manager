import type { StartReport } from './service';

/**
 * The database part of the one timeline line at app start, in Dutch or
 * English: which storage layer was chosen, and whether the Web API (other
 * devices) can be read. The timeline is the one place a failing start
 * shows without the app log.
 */
export function formatDatabasePart(
  report: StartReport | null,
  language: string,
  failure: string | null = null
): string {
  const nl = language === 'nl';
  const short = (text: string): string =>
    text.length > 80 ? `${text.slice(0, 77)}...` : text;
  if (report === null || report.layer === null) {
    const why = failure ?? report?.error ?? '?';
    return `${nl ? 'database mislukt' : 'database failed'}: ${short(why)}`;
  }
  const db =
    report.layer === 1
      ? `database SQLite (${nl ? 'laag' : 'layer'} 1)`
      : `database ${nl ? 'bestanden (laag 3, terugval)' : 'files (layer 3, fallback)'}`;
  const api = report.webApi.ok
    ? `Web API ok (${report.webApi.devices ?? '?'} ${nl ? 'apparaten' : 'devices'})`
    : `Web API ${nl ? 'mislukt' : 'failed'}: ${short(report.webApi.error ?? '?')}`;
  return `${db} · ${api}`;
}
