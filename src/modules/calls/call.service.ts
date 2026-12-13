import { CALL_LOG_TYPE, CallLog } from './call-log';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CALL_EVENTS,
  CALL_SCOPE_RESOLVERS,
  CallEmitter,
  CallEndReason,
  CallKind,
  CallMode,
  CallParticipant,
  CallScope,
  CallScopeResolver,
  CallScopeUpdate,
  CallSignal,
  CallSummary,
  CallUser,
  RingStopReason,
  callWatchRoom,
} from './call.types';

/** How long a call rings before the people who did not answer stop ringing (and a call nobody took ends). */
export const RING_TIMEOUT_MS = 45_000;
/**
 * A tab whose socket dropped (mobile data switching, Wi-Fi blip) stays in the call this long, so the others do not
 * see the call end and the tab can come back into it.
 */
export const RECONNECT_GRACE_MS = 20_000;

interface ActiveCall {
  id: string;
  scope: CallScope;
  scopeId: string;
  mode: CallMode;
  kind: CallKind;
  title: string;
  caller: { userId: string; name: string; photo?: string | null };
  /** DIRECT: the side that was called, as the caller sees them (CallScopeAccess.peer). */
  peer?: { name: string; photo?: string | null } | null;
  createdAt: Date;
  startedAt: Date | null;
  maxParticipants: number;
  /** People still ringing (user ids: every tab of theirs rings). */
  ringing: Set<string>;
  /** People in the call, one entry per tab (socket). */
  participants: Map<string, CallParticipant>;
  /** GROUP: everyone told that this call runs (rang, called or joined), for the chat's "Join" bar. */
  audience: Set<string>;
  /** Everyone who was in the call at some point (user id → name, the caller first), for its history line. */
  joined: Map<string, string>;
  /** Everyone who rang at some point, so they hear that its history line was saved. */
  rang: Set<string>;
  ringTimer?: ReturnType<typeof setTimeout>;
}

/** What a tab gets back when it starts or joins: the call, and the tabs already in it (it sends each an offer). */
export interface JoinResult {
  call: CallSummary;
  peers: CallParticipant[];
}

/*
 * The one call engine for every scope (see docs/calls.md). It keeps running calls in memory: a call only lives as
 * long as the sockets in it, and the API runs as a single process (ecosystem.config.cjs: instances 1). Running more
 * than one API process needs this state moved to Redis (noted in the doc).
 *
 * Rules:
 * - one call per scope at a time (starting where a call runs joins it instead);
 * - one call per tab, and one tab per person in a call (joining again from another tab or after a reconnect moves
 *   the person there: the old tab is told "moved");
 * - ringing stops on answer (DIRECT: for everyone; GROUP: for that person's other tabs), decline or timeout;
 *   a decline ends a DIRECT call that nobody answered, and a GROUP call once everyone ringing has declined;
 *   in a GROUP call anyone allowed may still join later (the chat shows "Ongoing call · Join");
 * - a dropped socket keeps its place for RECONNECT_GRACE_MS;
 * - the call ends when nobody is left, when one person is left alone after it started, or when the caller hangs up
 *   before anyone answered.
 */
@Injectable()
export class CallService implements OnModuleDestroy {
  private readonly logger = new Logger(CallService.name);
  private readonly calls = new Map<string, ActiveCall>();
  private readonly callByScope = new Map<string, string>();
  private readonly callBySocket = new Map<string, string>();
  private readonly graceTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly resolvers = new Map<CallScope, CallScopeResolver>();
  private emitter?: CallEmitter;

  constructor(@Inject(CALL_SCOPE_RESOLVERS) resolvers: CallScopeResolver[]) {
    for (const resolver of resolvers)
      this.resolvers.set(resolver.scope, resolver);
  }

  /** The gateway plugs itself in once the socket server is up. */
  attach(emitter: CallEmitter) {
    this.emitter = emitter;
  }

  onModuleDestroy() {
    for (const call of this.calls.values())
      if (call.ringTimer) clearTimeout(call.ringTimer);
    for (const timer of this.graceTimers.values()) clearTimeout(timer);
  }

  /**
   * Start a call in a scope, or join the one already running there. The caller's tab is in the call when this
   * returns; everyone else the scope names starts ringing.
   */
  async start(
    user: CallUser,
    socketId: string,
    scope: CallScope,
    scopeId: string,
    kind: CallKind = 'AUDIO',
  ): Promise<JoinResult> {
    const resolver = this.resolverFor(scope);
    const access = await resolver.resolve(user, scopeId);
    this.assertSocketFree(socketId);

    // Checked and set with no await in between, so two people pressing call at once get one call.
    const runningId = this.callByScope.get(scopeKey(scope, scopeId));
    if (runningId && this.calls.has(runningId))
      return this.join(user, socketId, runningId);

    const ringing = new Set(access.ringUserIds.filter((id) => id !== user.id));
    if (ringing.size === 0)
      throw new BadRequestException('There is nobody to call');

    const call: ActiveCall = {
      id: randomUUID(),
      scope,
      scopeId,
      mode: resolver.mode,
      kind,
      title: access.title,
      caller: {
        userId: user.id,
        name: access.displayName,
        photo: access.displayPhoto ?? null,
      },
      peer: access.peer ?? null,
      createdAt: new Date(),
      startedAt: null,
      maxParticipants: access.maxParticipants,
      ringing,
      participants: new Map(),
      audience:
        resolver.mode === 'GROUP' ? new Set([user.id, ...ringing]) : new Set(),
      joined: new Map(),
      rang: new Set(ringing),
    };

    this.calls.set(call.id, call);
    this.callByScope.set(scopeKey(scope, scopeId), call.id);
    this.addParticipant(
      call,
      socketId,
      user.id,
      access.displayName,
      access.displayPhoto ?? null,
    );

    const summary = this.summary(call);
    for (const userId of call.ringing)
      this.emitter?.toUser(userId, CALL_EVENTS.incoming, summary);
    // The caller's other tabs must not ring for their own call.
    this.emitter?.toUser(user.id, CALL_EVENTS.ringStop, {
      callId: call.id,
      reason: 'answered-elsewhere',
    });
    this.publishScope(call);
    call.ringTimer = setTimeout(
      () => this.ringTimeout(call.id),
      RING_TIMEOUT_MS,
    );
    this.logger.log(
      `Call ${call.id} started in ${scope}:${scopeId} by ${user.id}, ringing ${call.ringing.size}`,
    );
    return { call: summary, peers: [] };
  }

  /** Answer a ringing call, join a group call that is running, or come back into one after a reconnect. */
  async join(
    user: CallUser,
    socketId: string,
    callId: string,
  ): Promise<JoinResult> {
    const known = this.getCall(callId);
    if (known.participants.has(socketId)) {
      return {
        call: this.summary(known),
        peers: this.peersOf(known, socketId),
      };
    }

    // Asked again every time: someone removed from the order or thread meanwhile cannot get in.
    const access = await this.resolverFor(known.scope).resolve(
      user,
      known.scopeId,
    );
    const call = this.getCall(callId); // it may have ended while access was checked
    this.assertSocketFree(socketId);

    // One tab per person: the newest wins (another tab, or this tab back with a new socket after a drop).
    for (const participant of [...call.participants.values()]) {
      if (participant.userId === user.id)
        this.removeParticipant(call, participant.socketId, true);
    }
    if (call.participants.size >= call.maxParticipants) {
      throw new ConflictException(
        call.mode === 'DIRECT'
          ? 'Someone else answered this call'
          : 'There is no more room in the call',
      );
    }

    const peers = this.peersOf(call, socketId);
    const participant = this.addParticipant(
      call,
      socketId,
      user.id,
      access.displayName,
      access.displayPhoto ?? null,
    );
    if (!call.startedAt && this.distinctPeople(call) > 1)
      call.startedAt = new Date();
    if (call.mode === 'GROUP') call.audience.add(user.id);

    call.ringing.delete(user.id);
    this.emitter?.toUser(user.id, CALL_EVENTS.ringStop, {
      callId,
      reason: 'answered-elsewhere',
    });
    if (call.mode === 'DIRECT') this.stopRinging(call, 'taken');

    const summary = this.summary(call);
    this.emitter?.toCall(
      callId,
      CALL_EVENTS.participantJoined,
      { callId, participant, call: summary },
      socketId,
    );
    this.publishScope(call);
    return { call: summary, peers };
  }

  /**
   * "Not now" from a ringing person: all their tabs stop. A 1-to-1 call ends at once (the caller sees it was declined);
   * a group call ends only when nobody is left ringing.
   */
  decline(user: CallUser, callId: string) {
    const call = this.calls.get(callId);
    if (!call || !call.ringing.has(user.id)) return {};
    call.ringing.delete(user.id);
    this.emitter?.toUser(user.id, CALL_EVENTS.ringStop, {
      callId,
      reason: 'declined',
    });
    this.emitter?.toCall(callId, CALL_EVENTS.declined, {
      callId,
      userId: user.id,
    });
    // 1-to-1: the other side said no, so the call is over for the caller too (even when several support staff were
    // ringing). Group: it goes on while anyone still rings; it ends once everyone has declined.
    if (!call.startedAt && (call.mode === 'DIRECT' || call.ringing.size === 0))
      this.end(call, 'declined');
    return {};
  }

  /** A tab hangs up (or its grace after a dropped socket ran out). */
  leave(socketId: string, callId?: string) {
    const id = callId ?? this.callBySocket.get(socketId);
    const call = id ? this.calls.get(id) : undefined;
    if (!call || !call.participants.has(socketId)) return {};

    this.removeParticipant(call, socketId, false);
    if (call.participants.size === 0)
      this.end(call, call.startedAt ? 'ended' : 'cancelled');
    else if (
      call.participants.size === 1 &&
      call.startedAt &&
      call.ringing.size === 0
    )
      this.end(call, 'ended');
    else this.publishScope(call);
    return {};
  }

  /** Pass one WebRTC message (offer, answer, ICE candidate) to another tab in the same call. */
  relaySignal(
    socketId: string,
    callId: string,
    toSocketId: string,
    signal: CallSignal,
  ) {
    const call = this.getCall(callId);
    const from = call.participants.get(socketId);
    if (!from || !call.participants.has(toSocketId))
      throw new ForbiddenException('Not in this call');
    this.emitter?.toSocket(toSocketId, CALL_EVENTS.signal, {
      callId,
      fromSocketId: socketId,
      fromUserId: from.userId,
      signal,
    });
    return {};
  }

  /** Mute / camera state of one tab, shown to the others. */
  setMedia(
    socketId: string,
    callId: string,
    media: { muted?: boolean; cameraOff?: boolean },
  ) {
    const call = this.getCall(callId);
    const participant = call.participants.get(socketId);
    if (!participant) throw new ForbiddenException('Not in this call');
    if (typeof media.muted === 'boolean') participant.muted = media.muted;
    if (typeof media.cameraOff === 'boolean')
      participant.cameraOff = media.cameraOff;
    this.emitter?.toCall(
      callId,
      CALL_EVENTS.media,
      {
        callId,
        socketId,
        muted: participant.muted,
        cameraOff: participant.cameraOff,
      },
      socketId,
    );
    return {};
  }

  /** The call running in a scope, for the "Ongoing call · Join" bar; null when there is none. Checks access first. */
  async activeIn(
    user: CallUser,
    scope: CallScope,
    scopeId: string,
  ): Promise<CallSummary | null> {
    await this.resolverFor(scope).resolve(user, scopeId);
    const id = this.callByScope.get(scopeKey(scope, scopeId));
    const call = id ? this.calls.get(id) : undefined;
    if (!call) return null;
    // A 1-to-1 call is nobody else's business.
    if (
      call.mode === 'DIRECT' &&
      !call.ringing.has(user.id) &&
      !this.isIn(call, user.id)
    )
      return null;
    if (call.mode === 'GROUP') call.audience.add(user.id);
    return this.summary(call);
  }

  /**
   * Every GROUP call running in a scope that this person may see, for the "In call" badges on the order cards:
   * a watcher (canWatchAll, e.g. order staff) sees them all and their socket joins the scope's watch room, so it
   * hears every later change; anyone else sees the calls they were told about (rang, called or joined).
   * No ringing is involved.
   */
  activeList(
    user: CallUser,
    socketId: string,
    scope: CallScope,
  ): CallSummary[] {
    const resolver = this.resolverFor(scope);
    if (resolver.mode !== 'GROUP') return [];
    const watchesAll = resolver.canWatchAll?.(user) ?? false;
    if (watchesAll) this.emitter?.joinRoom?.(socketId, callWatchRoom(scope));
    const list: CallSummary[] = [];
    for (const call of this.calls.values()) {
      if (call.scope !== scope) continue;
      if (watchesAll || call.audience.has(user.id))
        list.push(this.summary(call));
    }
    return list;
  }

  /** A socket closed: its place is kept for a short while, then it leaves. Never throws (it runs on disconnect). */
  handleDisconnect(socketId: string) {
    if (!this.callBySocket.has(socketId) || this.graceTimers.has(socketId))
      return;
    this.graceTimers.set(
      socketId,
      setTimeout(() => {
        this.graceTimers.delete(socketId);
        try {
          this.leave(socketId);
        } catch (err) {
          this.logger.warn(
            `Call cleanup failed for ${socketId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }, RECONNECT_GRACE_MS),
    );
  }

  private ringTimeout(callId: string) {
    const call = this.calls.get(callId);
    if (!call) return;
    call.ringTimer = undefined;
    if (!call.startedAt) {
      this.end(call, 'no-answer');
      return;
    }
    // Missed it: their chat still shows "Ongoing call · Join" (GROUP).
    this.stopRinging(call, 'timeout');
    // Everyone else already left while others were still ringing: nobody is coming any more.
    if (call.participants.size <= 1) this.end(call, 'ended');
  }

  private end(call: ActiveCall, reason: CallEndReason) {
    if (!this.calls.has(call.id)) return;
    if (call.ringTimer) clearTimeout(call.ringTimer);
    this.stopRinging(call, reason);
    this.emitter?.toCall(call.id, CALL_EVENTS.ended, {
      callId: call.id,
      reason,
    });
    for (const socketId of call.participants.keys()) {
      this.callBySocket.delete(socketId);
      this.clearGrace(socketId);
    }
    this.emitter?.closeCallRoom(call.id);
    this.calls.delete(call.id);
    const key = scopeKey(call.scope, call.scopeId);
    if (this.callByScope.get(key) === call.id) this.callByScope.delete(key);
    this.publishScope(call, true);
    this.logger.log(`Call ${call.id} ended (${reason})`);
    void this.recordHistory(call, reason);
  }

  /**
   * The call's line in its chat's history (call-log.ts): saved by the scope's resolver after the call is over, then
   * everyone who rang or joined is told to refresh that chat. Never affects the call: a failure is only logged.
   */
  private async recordHistory(call: ActiveCall, reason: CallEndReason) {
    const resolver = this.resolvers.get(call.scope);
    if (!resolver?.recordCall || reason === 'moved') return;
    const endedAt = new Date();
    const log: CallLog = {
      type: CALL_LOG_TYPE,
      v: 1,
      callId: call.id,
      mode: call.mode,
      media: call.kind,
      caller: { userId: call.caller.userId, name: call.caller.name },
      outcome: call.startedAt
        ? 'COMPLETED'
        : reason === 'declined'
          ? 'DECLINED'
          : reason === 'cancelled'
            ? 'CANCELLED'
            : 'NO_ANSWER',
      startedAt: call.startedAt?.toISOString() ?? null,
      endedAt: endedAt.toISOString(),
      durationSec: call.startedAt
        ? Math.max(
            0,
            Math.round((endedAt.getTime() - call.startedAt.getTime()) / 1000),
          )
        : 0,
      joined: [...call.joined].map(([userId, name]) => ({ userId, name })),
    };
    try {
      await resolver.recordCall(call.scopeId, log);
      const told = new Set([
        ...call.joined.keys(),
        ...call.rang,
        ...call.audience,
      ]);
      for (const userId of told)
        this.emitter?.toUser(userId, CALL_EVENTS.logged, {
          scope: call.scope,
          scopeId: call.scopeId,
        });
    } catch (err: unknown) {
      this.logger.warn(
        `Call ${call.id}: history not saved: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private stopRinging(call: ActiveCall, reason: RingStopReason) {
    for (const userId of call.ringing) {
      this.emitter?.toUser(userId, CALL_EVENTS.ringStop, {
        callId: call.id,
        reason,
      });
    }
    call.ringing.clear();
  }

  /** GROUP calls: tell everyone in the audience what the call looks like now (or that it is over). */
  private publishScope(call: ActiveCall, ended = false) {
    if (call.mode !== 'GROUP') return;
    const update: CallScopeUpdate = {
      scope: call.scope,
      scopeId: call.scopeId,
      call: ended ? null : this.summary(call),
    };
    for (const userId of call.audience)
      this.emitter?.toUser(userId, CALL_EVENTS.scopeUpdate, update);
    // The watchers (order staff) hear it too, without ringing. Someone in both gets it twice: the update is the same.
    this.emitter?.toRoom?.(
      callWatchRoom(call.scope),
      CALL_EVENTS.scopeUpdate,
      update,
    );
  }

  private addParticipant(
    call: ActiveCall,
    socketId: string,
    userId: string,
    name: string,
    photo: string | null,
  ) {
    if (!call.joined.has(userId)) call.joined.set(userId, name);
    const participant: CallParticipant = {
      socketId,
      userId,
      name,
      photo,
      joinedAt: new Date().toISOString(),
      muted: false,
      cameraOff: call.kind !== 'VIDEO',
    };
    call.participants.set(socketId, participant);
    this.callBySocket.set(socketId, call.id);
    this.emitter?.joinCallRoom(socketId, call.id);
    return participant;
  }

  /** Takes one tab out (no end checks). `moved`: the same person is now in on another tab, so tell the old one. */
  private removeParticipant(
    call: ActiveCall,
    socketId: string,
    moved: boolean,
  ) {
    const participant = call.participants.get(socketId);
    if (!participant) return;
    call.participants.delete(socketId);
    this.callBySocket.delete(socketId);
    this.clearGrace(socketId);
    this.emitter?.leaveCallRoom(socketId, call.id);
    if (moved)
      this.emitter?.toSocket(socketId, CALL_EVENTS.ended, {
        callId: call.id,
        reason: 'moved',
      });
    this.emitter?.toCall(call.id, CALL_EVENTS.participantLeft, {
      callId: call.id,
      socketId,
      userId: participant.userId,
      call: this.summary(call),
    });
  }

  private clearGrace(socketId: string) {
    const timer = this.graceTimers.get(socketId);
    if (timer) clearTimeout(timer);
    this.graceTimers.delete(socketId);
  }

  private distinctPeople(call: ActiveCall) {
    return new Set([...call.participants.values()].map((p) => p.userId)).size;
  }

  private isIn(call: ActiveCall, userId: string) {
    return [...call.participants.values()].some((p) => p.userId === userId);
  }

  private peersOf(call: ActiveCall, socketId: string) {
    return [...call.participants.values()].filter(
      (p) => p.socketId !== socketId,
    );
  }

  private assertSocketFree(socketId: string) {
    if (this.callBySocket.has(socketId))
      throw new ConflictException('You are already on another call');
  }

  private getCall(callId: string) {
    const call = this.calls.get(callId);
    if (!call) throw new NotFoundException('That call is no longer running');
    return call;
  }

  private resolverFor(scope: CallScope) {
    const resolver = this.resolvers.get(scope);
    if (!resolver)
      throw new BadRequestException(`Calls are not available in ${scope}`);
    return resolver;
  }

  private summary(call: ActiveCall): CallSummary {
    return {
      id: call.id,
      scope: call.scope,
      scopeId: call.scopeId,
      mode: call.mode,
      kind: call.kind,
      title: call.title,
      caller: call.caller,
      peer: call.peer ?? null,
      createdAt: call.createdAt.toISOString(),
      startedAt: call.startedAt?.toISOString() ?? null,
      maxParticipants: call.maxParticipants,
      participants: [...call.participants.values()],
      serverNow: new Date().toISOString(),
    };
  }
}

const scopeKey = (scope: CallScope, scopeId: string) => `${scope}:${scopeId}`;
