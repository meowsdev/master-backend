import { Logger } from '@nestjs/common';

/**
 * The guard every `@Cron` sweep needs, in one place.
 *
 * The 17 schedulers each wrote the same `try { const n = await service.doThing(); if (n > 0) log(...) }
 * catch { logger.error(...) }` by hand, and only one of them — `HoldFollowUpScheduler` — also kept an
 * `isRunning` flag. The rest could overlap themselves: `OrderDispatchScheduler` fires every 10 seconds,
 * so one slow database round trip is enough for a second run to start while the first still holds the
 * same orders, and offer them to two waves of providers at once.
 *
 * `createSweep` gives every scheduler that flag, and the same "never let a sweep take the process down"
 * handling. A skipped run is not an error: the next tick picks the work up.
 */
export interface Sweep {
  /** Runs `work` unless this sweep is already running. Returns its count, or 0 when skipped or failed. */
  (work: () => Promise<number>): Promise<number>;
  /** True while a run is in flight. For tests. */
  readonly isRunning: boolean;
}

/**
 * @param logger   the scheduler's own logger, so log lines keep naming it
 * @param label    what the numbers mean, e.g. 'Held quotation(s) past 72 hours'
 */
export function createSweep(logger: Logger, label: string): Sweep {
  let running = false;

  const sweep = (async (work: () => Promise<number>): Promise<number> => {
    if (running) {
      // Expected under load, not a fault: say it quietly and let the next tick do the work.
      logger.debug(`${label}: previous run still going, this tick skipped`);
      return 0;
    }
    running = true;
    try {
      const count = await work();
      if (count > 0) logger.log(`${label}: ${count}`);
      return count;
    } catch (error) {
      // A missed run is caught by the next one; it must never take anything else down.
      logger.error(
        `${label} failed`,
        error instanceof Error ? error.stack : String(error),
      );
      return 0;
    } finally {
      running = false;
    }
  }) as { (work: () => Promise<number>): Promise<number>; isRunning: boolean };

  Object.defineProperty(sweep, 'isRunning', { get: () => running });
  return sweep as Sweep;
}
