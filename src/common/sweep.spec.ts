import { Logger } from '@nestjs/common';
import { createSweep } from './sweep';

const quietLogger = () =>
  ({
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }) as unknown as Logger & {
    log: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  };

describe('createSweep', () => {
  it('returns the count and logs it when there was work', async () => {
    const logger = quietLogger();
    const sweep = createSweep(logger, 'Held order(s)');
    await expect(sweep(async () => 3)).resolves.toBe(3);
    expect(logger.log).toHaveBeenCalledWith('Held order(s): 3');
  });

  it('stays quiet when there was nothing to do', async () => {
    const logger = quietLogger();
    const sweep = createSweep(logger, 'Held order(s)');
    await expect(sweep(async () => 0)).resolves.toBe(0);
    expect(logger.log).not.toHaveBeenCalled();
  });

  /* The reason this helper exists: a 10-second cron must not run twice over the same rows. */
  it('skips a tick while the previous run is still going', async () => {
    const logger = quietLogger();
    const sweep = createSweep(logger, 'Offers');
    let release!: () => void;
    const first = sweep(
      () =>
        new Promise<number>((resolve) => {
          release = () => resolve(5);
        }),
    );

    expect(sweep.isRunning).toBe(true);
    const work = jest.fn(async () => 9);
    await expect(sweep(work)).resolves.toBe(0);
    expect(work).not.toHaveBeenCalled();

    release();
    await expect(first).resolves.toBe(5);
    expect(sweep.isRunning).toBe(false);
  });

  it('runs again after the previous run finished', async () => {
    const sweep = createSweep(quietLogger(), 'Offers');
    await sweep(async () => 1);
    await expect(sweep(async () => 2)).resolves.toBe(2);
  });

  it('swallows a failure, logs it, and frees the next tick', async () => {
    const logger = quietLogger();
    const sweep = createSweep(logger, 'Offers');
    await expect(
      sweep(async () => {
        throw new Error('db down');
      }),
    ).resolves.toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      'Offers failed',
      expect.stringContaining('db down'),
    );
    expect(sweep.isRunning).toBe(false);
    await expect(sweep(async () => 4)).resolves.toBe(4);
  });

  it('frees the next tick even when the failure is not an Error', async () => {
    const sweep = createSweep(quietLogger(), 'Offers');
    await expect(
      sweep(async () => {
        throw 'plain string';
      }),
    ).resolves.toBe(0);
    expect(sweep.isRunning).toBe(false);
  });
});
