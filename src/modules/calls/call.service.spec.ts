import { ForbiddenException } from '@nestjs/common';
import {
  CallService,
  RECONNECT_GRACE_MS,
  RING_TIMEOUT_MS,
} from './call.service';
import {
  CALL_EVENTS,
  CallEmitter,
  CallScopeResolver,
  CallUser,
} from './call.types';
import { iceServersFor } from './ice-servers';
import type { CallLog } from './call-log';

const customer: CallUser = { id: 'customer', role: 'CUSTOMER', name: 'Rahim' };
const provider: CallUser = { id: 'provider', role: 'PROVIDER', name: 'Karim' };
const technician: CallUser = {
  id: 'technician',
  role: 'TECHNICIAN',
  name: 'Tech',
};
const stranger: CallUser = { id: 'stranger', role: 'CUSTOMER', name: 'X' };
const member: CallUser = { id: 'member', role: 'PROVIDER', name: 'Provider P' };
const staffA: CallUser = { id: 'staff-a', role: 'SUPPORT', name: 'A' };
const staffB: CallUser = { id: 'staff-b', role: 'ADMIN', name: 'B' };

const ORDER = 'order-1';
const THREAD = 'thread-1';

const orderScope: CallScopeResolver = {
  scope: 'ORDER',
  mode: 'GROUP',
  canWatchAll: (user) => ['SUPPORT', 'ADMIN'].includes(user.role),
  resolve: (user) => {
    if (![customer.id, provider.id, technician.id].includes(user.id))
      return Promise.reject(new ForbiddenException('nope'));
    return Promise.resolve({
      ringUserIds: [customer.id, provider.id, technician.id],
      title: '#A1',
      maxParticipants: 6,
      displayName: user.name ?? '',
    });
  },
};

const supportScope: CallScopeResolver = {
  scope: 'SUPPORT',
  mode: 'DIRECT',
  resolve: (user) => {
    const isStaff = user.role !== 'PROVIDER';
    if (!isStaff && user.id !== member.id)
      return Promise.reject(new ForbiddenException('nope'));
    return Promise.resolve(
      isStaff
        ? {
            ringUserIds: [member.id],
            title: 'Support',
            maxParticipants: 2,
            displayName: 'Support',
          }
        : {
            ringUserIds: [staffA.id, staffB.id],
            title: 'Support call · P',
            maxParticipants: 2,
            displayName: 'Provider P',
          },
    );
  },
};

function fakeEmitter() {
  const sent: Array<{
    to: string;
    event: string;
    payload: { reason?: string } & Record<string, unknown>;
  }> = [];
  const joinRoom = jest.fn();
  const emitter: CallEmitter = {
    toUser: (userId, event, payload) =>
      sent.push({ to: `user:${userId}`, event, payload: payload as never }),
    toSocket: (socketId, event, payload) =>
      sent.push({ to: `socket:${socketId}`, event, payload: payload as never }),
    toCall: (callId, event, payload) =>
      sent.push({ to: `call:${callId}`, event, payload: payload as never }),
    joinCallRoom: jest.fn(),
    leaveCallRoom: jest.fn(),
    closeCallRoom: jest.fn(),
    toRoom: (room, event, payload) =>
      sent.push({ to: `room:${room}`, event, payload: payload as never }),
    joinRoom,
  };
  return {
    emitter,
    sent,
    joinRoom,
    events: (event: string) => sent.filter((s) => s.event === event),
  };
}

describe('CallService', () => {
  let service: CallService;
  let out: ReturnType<typeof fakeEmitter>;

  beforeEach(() => {
    jest.useFakeTimers();
    service = new CallService([orderScope, supportScope]);
    out = fakeEmitter();
    service.attach(out.emitter);
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  describe('group call in an order', () => {
    it('rings every member but the caller', async () => {
      const { call, peers } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      expect(peers).toEqual([]);
      expect(
        out
          .events(CALL_EVENTS.incoming)
          .map((e) => e.to)
          .sort(),
      ).toEqual(['user:provider', 'user:technician']);
      expect(call.participants.map((p) => p.userId)).toEqual(['customer']);
    });

    it('refuses someone outside the order', async () => {
      await expect(
        service.start(stranger, 's-x', 'ORDER', ORDER),
      ).rejects.toThrow(ForbiddenException);
    });

    it('joining returns the tabs already in, and others keep ringing', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      const joined = await service.join(provider, 's-provider', call.id);
      expect(joined.peers.map((p) => p.socketId)).toEqual(['s-customer']);
      expect(joined.call.startedAt).not.toBeNull();
      // technician still rings: no ring-stop sent to them yet
      expect(
        out
          .events(CALL_EVENTS.ringStop)
          .some((e) => e.to === 'user:technician'),
      ).toBe(false);
      const third = await service.join(technician, 's-tech', call.id);
      expect(third.peers.map((p) => p.socketId).sort()).toEqual([
        's-customer',
        's-provider',
      ]);
    });

    it('starting where a call runs joins it instead of making a second one', async () => {
      const first = await service.start(customer, 's-customer', 'ORDER', ORDER);
      const second = await service.start(
        provider,
        's-provider',
        'ORDER',
        ORDER,
      );
      expect(second.call.id).toBe(first.call.id);
      expect(second.peers).toHaveLength(1);
    });

    it('ends when one person is left alone after it started', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      await service.join(provider, 's-provider', call.id);
      await service.join(technician, 's-tech', call.id);
      service.leave('s-tech');
      expect(out.events(CALL_EVENTS.ended)).toHaveLength(0);
      service.leave('s-provider');
      expect(out.events(CALL_EVENTS.ended)[0].payload).toEqual({
        callId: call.id,
        reason: 'ended',
      });
      expect(await service.activeIn(customer, 'ORDER', ORDER)).toBeNull();
    });

    it('nobody answers: ends as no-answer and ringing stops', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      jest.advanceTimersByTime(RING_TIMEOUT_MS);
      expect(out.events(CALL_EVENTS.ended)[0].payload).toEqual({
        callId: call.id,
        reason: 'no-answer',
      });
      expect(
        out
          .events(CALL_EVENTS.ringStop)
          .filter((e) => e.payload.reason === 'no-answer')
          .map((e) => e.to)
          .sort(),
      ).toEqual(['user:provider', 'user:technician']);
    });

    it('everyone declines: the call ends', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      service.decline(provider, call.id);
      expect(out.events(CALL_EVENTS.ended)).toHaveLength(0);
      service.decline(technician, call.id);
      expect(out.events(CALL_EVENTS.ended)[0].payload.reason).toBe('declined');
    });

    it('the caller hangs up before an answer: cancelled', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      service.leave('s-customer', call.id);
      expect(out.events(CALL_EVENTS.ended)[0].payload).toEqual({
        callId: call.id,
        reason: 'cancelled',
      });
    });

    it('relays a signal only between two tabs of the same call', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      await service.join(provider, 's-provider', call.id);
      service.relaySignal('s-provider', call.id, 's-customer', {
        type: 'offer',
        sdp: 'v=0',
      });
      expect(out.events(CALL_EVENTS.signal)[0]).toMatchObject({
        to: 'socket:s-customer',
        payload: { fromSocketId: 's-provider', signal: { type: 'offer' } },
      });
      expect(() =>
        service.relaySignal('s-intruder', call.id, 's-customer', {
          type: 'offer',
        }),
      ).toThrow(ForbiddenException);
    });

    it('one tab cannot be in two calls', async () => {
      await service.start(customer, 's-customer', 'ORDER', ORDER);
      await expect(
        service.start(member, 's-customer', 'SUPPORT', THREAD),
      ).rejects.toThrow();
    });
  });

  describe('1-to-1 support call', () => {
    it('member calls: all staff ring, the first who answers takes it, the rest stop', async () => {
      const { call } = await service.start(
        member,
        's-member',
        'SUPPORT',
        THREAD,
      );
      expect(
        out
          .events(CALL_EVENTS.incoming)
          .map((e) => e.to)
          .sort(),
      ).toEqual(['user:staff-a', 'user:staff-b']);
      await service.join(staffA, 's-a', call.id);
      expect(
        out.events(CALL_EVENTS.ringStop).find((e) => e.to === 'user:staff-b')
          ?.payload.reason,
      ).toBe('taken');
      await expect(service.join(staffB, 's-b', call.id)).rejects.toThrow();
    });

    it('one staff declines: the 1-to-1 call ends for the caller and stops ringing the others', async () => {
      const { call } = await service.start(
        member,
        's-member',
        'SUPPORT',
        THREAD,
      );
      service.decline(staffA, call.id);
      expect(out.events(CALL_EVENTS.ended)[0]?.payload.reason).toBe('declined');
      expect(
        out.events(CALL_EVENTS.ringStop).find((e) => e.to === 'user:staff-b')
          ?.payload.reason,
      ).toBe('declined');
      expect(await service.activeIn(member, 'SUPPORT', THREAD)).toBeNull();
    });

    it('answered, then the other side hangs up: the call ends for this side', async () => {
      const { call } = await service.start(staffA, 's-a', 'SUPPORT', THREAD);
      await service.join(member, 's-member', call.id);
      service.leave('s-member');
      expect(out.events(CALL_EVENTS.ended)[0]?.payload.reason).toBe('ended');
      expect(await service.activeIn(staffA, 'SUPPORT', THREAD)).toBeNull();
    });

    it('group: some decline, the one still ringing can answer; all decline ends it', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      service.decline(provider, call.id);
      expect(out.events(CALL_EVENTS.ended)).toHaveLength(0);
      const answered = await service.join(technician, 's-tech', call.id);
      expect(answered.call.participants).toHaveLength(2);
    });

    it('staff are shown as "Support"', async () => {
      const { call } = await service.start(staffA, 's-a', 'SUPPORT', THREAD);
      expect(call.caller.name).toBe('Support');
      expect(out.events(CALL_EVENTS.incoming).map((e) => e.to)).toEqual([
        'user:member',
      ]);
    });

    it('a running 1-to-1 call is hidden from staff not in it', async () => {
      const { call } = await service.start(
        member,
        's-member',
        'SUPPORT',
        THREAD,
      );
      await service.join(staffA, 's-a', call.id);
      expect(await service.activeIn(staffB, 'SUPPORT', THREAD)).toBeNull();
      expect((await service.activeIn(member, 'SUPPORT', THREAD))?.id).toBe(
        call.id,
      );
    });

    it('the member comes back after a dropped connection: same call, the staff member stays', async () => {
      const { call } = await service.start(
        member,
        's-member',
        'SUPPORT',
        THREAD,
      );
      await service.join(staffA, 's-a', call.id);
      service.handleDisconnect('s-member');
      const back = await service.join(member, 's-member-2', call.id);
      expect(back.peers.map((p) => p.socketId)).toEqual(['s-a']);
      jest.advanceTimersByTime(RECONNECT_GRACE_MS * 2);
      expect(
        out.events(CALL_EVENTS.ended).filter((e) => e.to === `call:${call.id}`),
      ).toHaveLength(0);
    });
  });

  describe('stability', () => {
    it('a dropped socket keeps its place during the grace, then leaves', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      await service.join(provider, 's-provider', call.id);
      service.handleDisconnect('s-provider');
      jest.advanceTimersByTime(RECONNECT_GRACE_MS - 1);
      expect(out.events(CALL_EVENTS.participantLeft)).toHaveLength(0);
      jest.advanceTimersByTime(1);
      expect(out.events(CALL_EVENTS.participantLeft)[0].payload).toMatchObject({
        socketId: 's-provider',
      });
    });

    it('coming back with a new socket replaces the old one; the old tab is told "moved"', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      await service.join(provider, 's-provider', call.id);
      service.handleDisconnect('s-provider');
      const back = await service.join(provider, 's-provider-2', call.id);
      expect(back.peers.map((p) => p.socketId)).toEqual(['s-customer']);
      expect(back.call.participants.map((p) => p.socketId).sort()).toEqual([
        's-customer',
        's-provider-2',
      ]);
      expect(
        out.sent.find(
          (e) => e.to === 'socket:s-provider' && e.event === CALL_EVENTS.ended,
        )?.payload.reason,
      ).toBe('moved');
      // The old socket's grace must not throw the person out later.
      jest.advanceTimersByTime(RECONNECT_GRACE_MS * 2);
      expect(
        out.events(CALL_EVENTS.ended).filter((e) => e.to === `call:${call.id}`),
      ).toHaveLength(0);
    });

    it('two people pressing call at once get one call', async () => {
      const [a, b] = await Promise.all([
        service.start(customer, 's-customer', 'ORDER', ORDER),
        service.start(provider, 's-provider', 'ORDER', ORDER),
      ]);
      expect(a.call.id).toBe(b.call.id);
    });

    it('a call that ended meanwhile cannot be joined', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      service.leave('s-customer', call.id);
      await expect(
        service.join(provider, 's-provider', call.id),
      ).rejects.toThrow();
    });
  });

  describe('ongoing call bar (scope updates)', () => {
    it('everyone of the order hears that a call runs, changes and ends', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      const toTech = () =>
        out.sent.filter(
          (e) =>
            e.to === 'user:technician' && e.event === CALL_EVENTS.scopeUpdate,
        );
      expect(toTech().at(-1)?.payload.call).toMatchObject({ id: call.id });
      await service.join(provider, 's-provider', call.id);
      expect(
        (toTech().at(-1)?.payload.call as { participants: unknown[] })
          .participants,
      ).toHaveLength(2);
      service.leave('s-provider');
      // The technician still rings, so the call goes on with the customer.
      expect(
        (toTech().at(-1)?.payload.call as { participants: unknown[] })
          .participants,
      ).toHaveLength(1);
      service.leave('s-customer');
      expect(toTech().at(-1)?.payload.call).toBeNull();
    });

    it('missed the ring: the technician can still join the running call later', async () => {
      const { call } = await service.start(
        provider,
        's-provider',
        'ORDER',
        ORDER,
      );
      await service.join(customer, 's-customer', call.id);
      jest.advanceTimersByTime(RING_TIMEOUT_MS);
      expect(
        out.sent.find(
          (e) => e.to === 'user:technician' && e.event === CALL_EVENTS.ringStop,
        )?.payload.reason,
      ).toBe('timeout');
      expect((await service.activeIn(technician, 'ORDER', ORDER))?.id).toBe(
        call.id,
      );
      const late = await service.join(technician, 's-tech', call.id);
      expect(late.peers.map((p) => p.socketId).sort()).toEqual([
        's-customer',
        's-provider',
      ]);
    });

    it('1-to-1 support calls are not announced to anyone', async () => {
      await service.start(member, 's-member', 'SUPPORT', THREAD);
      expect(out.events(CALL_EVENTS.scopeUpdate)).toHaveLength(0);
    });

    it('staff never ring but watch every order call ("In call" badge)', async () => {
      expect(service.activeList(staffB, 's-admin', 'ORDER')).toEqual([]);
      expect(out.joinRoom).toHaveBeenCalledWith('s-admin', 'calls:watch:ORDER');
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      expect(
        out.events(CALL_EVENTS.incoming).some((e) => e.to === 'user:staff-b'),
      ).toBe(false);
      const toWatchers = () =>
        out.sent.filter(
          (e) =>
            e.to === 'room:calls:watch:ORDER' &&
            e.event === CALL_EVENTS.scopeUpdate,
        );
      expect(toWatchers().at(-1)?.payload.call).toMatchObject({ id: call.id });
      expect(
        service.activeList(staffB, 's-admin', 'ORDER').map((c) => c.id),
      ).toEqual([call.id]);
      service.leave('s-customer');
      expect(toWatchers().at(-1)?.payload.call).toBeNull();
      expect(service.activeList(staffB, 's-admin', 'ORDER')).toEqual([]);
    });

    it('others only list the order calls they were told about', async () => {
      const { call } = await service.start(
        customer,
        's-customer',
        'ORDER',
        ORDER,
      );
      expect(
        service.activeList(technician, 's-tech', 'ORDER').map((c) => c.id),
      ).toEqual([call.id]);
      expect(service.activeList(stranger, 's-x', 'ORDER')).toEqual([]);
      expect(out.joinRoom).not.toHaveBeenCalled();
      expect(service.activeList(staffA, 's-staff', 'SUPPORT')).toEqual([]);
    });
  });
});

describe('iceServersFor', () => {
  it('gives public STUN by default and no TURN', () => {
    const servers = iceServersFor('u1', {});
    expect(servers).toHaveLength(1);
    expect(servers[0].urls[0]).toMatch(/^stun:/);
  });

  it('makes a short-lived TURN login from the shared secret', () => {
    const servers = iceServersFor(
      'u1',
      { CALL_TURN_URLS: 'turn:t.example:3478', CALL_TURN_SECRET: 's3cret' },
      1_000_000,
    );
    const turn = servers.find((s) => s.urls[0].startsWith('turn:'));
    expect(turn?.username).toBe(`${1000 + 12 * 3600}:u1`);
    expect(turn?.credential).toBeTruthy();
  });
});

describe('call history (call-log.ts)', () => {
  const recorded: Array<{ scopeId: string; log: CallLog }> = [];
  const withHistory = (resolver: CallScopeResolver): CallScopeResolver => ({
    ...resolver,
    resolve: (user, scopeId) => resolver.resolve(user, scopeId),
    recordCall: (scopeId, log) => {
      recorded.push({ scopeId, log });
      return Promise.resolve();
    },
  });
  let service: CallService;
  let out: ReturnType<typeof fakeEmitter>;
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  beforeEach(() => {
    jest.useFakeTimers();
    recorded.length = 0;
    service = new CallService([
      withHistory(orderScope),
      withHistory(supportScope),
    ]);
    out = fakeEmitter();
    service.attach(out.emitter);
  });
  afterEach(() => {
    service.onModuleDestroy();
    jest.useRealTimers();
  });

  it('a talked call: COMPLETED, its length, who joined; everyone who rang hears it was saved', async () => {
    const { call } = await service.start(
      customer,
      's-customer',
      'ORDER',
      ORDER,
    );
    jest.advanceTimersByTime(2_000);
    await service.join(provider, 's-provider', call.id);
    jest.advanceTimersByTime(95_000);
    service.leave('s-provider');
    await flush();

    expect(recorded).toHaveLength(1);
    const { scopeId, log } = recorded[0];
    expect(scopeId).toBe(ORDER);
    expect(log.outcome).toBe('COMPLETED');
    expect(log.durationSec).toBe(95);
    expect(log.caller.userId).toBe(customer.id);
    expect(log.joined.map((p) => p.userId)).toEqual([customer.id, provider.id]);
    // The technician never answered but is told too (their chat shows the missed call).
    expect(
      out
        .events(CALL_EVENTS.logged)
        .map((e) => e.to)
        .sort(),
    ).toEqual(
      [
        `user:${customer.id}`,
        `user:${provider.id}`,
        `user:${technician.id}`,
      ].sort(),
    );
  });

  it('nobody answered: NO_ANSWER, no length', async () => {
    await service.start(member, 's-member', 'SUPPORT', THREAD);
    jest.advanceTimersByTime(RING_TIMEOUT_MS);
    await flush();
    expect(recorded[0].log.outcome).toBe('NO_ANSWER');
    expect(recorded[0].log.durationSec).toBe(0);
    expect(recorded[0].log.startedAt).toBeNull();
  });

  it('declined by everyone: DECLINED; caller hung up first: CANCELLED', async () => {
    const first = await service.start(staffA, 's-a', 'SUPPORT', THREAD);
    service.decline(member, first.call.id);
    await flush();
    expect(recorded[0].log.outcome).toBe('DECLINED');

    await service.start(member, 's-member', 'SUPPORT', THREAD);
    service.leave('s-member');
    await flush();
    expect(recorded[1].log.outcome).toBe('CANCELLED');
  });

  it('a failing save never breaks the call system', async () => {
    const failing = new CallService([
      { ...orderScope, recordCall: () => Promise.reject(new Error('db down')) },
    ]);
    failing.attach(out.emitter);
    await failing.start(customer, 's-x', 'ORDER', ORDER);
    failing.leave('s-x');
    await flush();
    expect(out.events(CALL_EVENTS.logged)).toHaveLength(0);
    await expect(
      failing.start(customer, 's-y', 'ORDER', ORDER),
    ).resolves.toBeTruthy();
    failing.onModuleDestroy();
  });
});
