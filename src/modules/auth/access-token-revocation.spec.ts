import { Logger } from '@nestjs/common';
import {
  accessBlacklistKey,
  isAccessTokenRevoked,
} from './access-token-revocation';

describe('isAccessTokenRevoked', () => {
  const silent = { warn: jest.fn() } as unknown as Logger;

  it('reports a blacklisted token as revoked', async () => {
    const store = { exists: jest.fn().mockResolvedValue(1) };
    await expect(isAccessTokenRevoked(store, 'tok', silent)).resolves.toBe(
      true,
    );
    expect(store.exists).toHaveBeenCalledWith(accessBlacklistKey('tok'));
  });

  it('reports a token Redis does not know as live', async () => {
    const store = { exists: jest.fn().mockResolvedValue(0) };
    await expect(isAccessTokenRevoked(store, 'tok', silent)).resolves.toBe(
      false,
    );
  });

  /*
   * The whole point of this helper. Before it, the HTTP guard let a Redis outage throw, which
   * turned "the cache is down" into "nobody is logged in any more" across the live app.
   */
  it('treats an unreachable Redis as "not revoked" instead of throwing', async () => {
    const store = {
      exists: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    };
    await expect(isAccessTokenRevoked(store, 'tok', silent)).resolves.toBe(
      false,
    );
  });

  it('survives a Redis command timeout', async () => {
    const store = {
      exists: jest.fn().mockRejectedValue(new Error('Command timed out')),
    };
    await expect(isAccessTokenRevoked(store, 'tok', silent)).resolves.toBe(
      false,
    );
  });
});
