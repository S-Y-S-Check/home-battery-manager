/**
 * 0.4.29: at most one heavy calculation on past days per plan run,
 * and none in the first run after the start of the app.
 *
 * The strategy comparison (a past day under every strategy) and the solar
 * advice (a past day planned again) both make many plans in a row. In one
 * run their memory came on top of each other, and the start raises the peak
 * the most already (16-12: 103 to 130 MB). Both can wait five minutes.
 *
 * Pure: no Homey, no clock.
 */
export class HeavyTurn {
  private runs = 0;
  private taken = false;

  /** A plan run got to its heavy part. */
  begin(): void {
    this.runs++;
    this.taken = false;
  }

  /** A heavy calculation may still start in this run. */
  free(): boolean {
    return this.runs >= 2 && !this.taken;
  }

  /** It starts: nothing else in this run. */
  take(): void {
    this.taken = true;
  }
}
