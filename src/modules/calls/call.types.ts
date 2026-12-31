/*
 * Voice / video calls (WebRTC, signalled over the /chat socket). Read docs/calls.md before changing anything here.
 *
 * A call always belongs to a "scope": the place in the app it was started from (an order's chat, a support thread).
 * Each scope has one resolver (CallScopeResolver) that decides who may call there, who rings, and how people are
 * named. Everything else (ringing, joining, leaving, relaying WebRTC signals) is shared, in CallService.
 */
import type { CallLog } from './call-log';

/** Where a call was started from. Add a value here and a resolver in ./scopes to put calls somewhere new. */
export const CALL_SCOPES = ['ORDER', 'SUPPORT', 'CHAT'] as const;
export type CallScope = (typeof CALL_SCOPES)[number];

export const CALL_KINDS = ['AUDIO', 'VIDEO'] as const;
export type CallKind = (typeof CALL_KINDS)[number];

/**
 * GROUP: everyone in the scope rings, anyone allowed may join while the call runs (an order's chat).
 * DIRECT: 1-to-1. The first person who answers takes it, the others stop ringing (a support thread).
 */
export type CallMode = 'GROUP' | 'DIRECT';

/** The person making a request, as the socket handshake knows them. */
export interface CallUser {
  id: string;
  role: string;
  name?: string | null;
}

/** What a resolver says about one user in one scope. */
export interface CallScopeAccess {
  /** Who rings when this user starts a call (the caller is left out by CallService). */
  ringUserIds: string[];
  /** The line shown on the ringing screen and in the call, to the people who ring. */
  title: string;
  /** Upper limit of people in the call at once. WebRTC mesh: keep it small (every person sends to every other). */
  maxParticipants: number;
  /** How this user is shown to the others in the call (e.g. staff in a support call are just "Support"). */
  displayName: string;
  /** This user's picture in the call (profile photo; staff in a support call show the company logo). null = initial. */
  displayPhoto?: string | null;
  /**
   * DIRECT calls: the other side, as the caller should see them while it rings (the member's name and photo when
   * staff call out; "Support" and the company logo when a member calls in). Left out for GROUP calls.
   */
  peer?: { name: string; photo?: string | null };
}

/**
 * One kind of place calls can be made from. A resolver only answers questions; it never sends anything.
 * Throw a Nest HTTP exception (Forbidden / NotFound / BadRequest) to refuse: its message reaches the caller.
 */
export interface CallScopeResolver {
  readonly scope: CallScope;
  readonly mode: CallMode;
  resolve(user: CallUser, scopeId: string): Promise<CallScopeAccess>;
  /**
   * Saves the call's history line in the scope's chat once the call is over (call-log.ts), and alerts the people who
   * missed it. Optional: a scope without it keeps no history. Called after the call ended; a failure is only logged.
   */
  recordCall?(scopeId: string, log: CallLog): Promise<void>;
  /**
   * GROUP scopes: may this person see every call running in the scope without ringing (order staff watching all
   * orders' "In call" badges)? Optional: without it a person only sees the calls they were told about.
   */
  canWatchAll?(user: CallUser): boolean;
}

export const CALL_SCOPE_RESOLVERS = Symbol('CALL_SCOPE_RESOLVERS');

/** One open tab of one person, in the call. */
export interface CallParticipant {
  socketId: string;
  userId: string;
  name: string;
  /** Picture URL as stored (profile photo or company logo); null = show the initial. */
  photo: string | null;
  joinedAt: string;
  muted: boolean;
  cameraOff: boolean;
}

/** A call as clients see it (socket payloads and REST answers). */
export interface CallSummary {
  id: string;
  scope: CallScope;
  scopeId: string;
  mode: CallMode;
  kind: CallKind;
  title: string;
  caller: { userId: string; name: string; photo?: string | null };
  /** DIRECT calls: who the caller called, for the caller's own card while it rings. */
  peer?: { name: string; photo?: string | null } | null;
  createdAt: string;
  /** When a second person joined; null while it is still only ringing. */
  startedAt: string | null;
  maxParticipants: number;
  participants: CallParticipant[];
  /** The server's clock when this was sent, so every device shows the same call time whatever its own clock says. */
  serverNow: string;
}

/** moved: the same person joined again from another tab or after a reconnect; this tab's copy of the call is over. */
export type CallEndReason =
  'ended' | 'cancelled' | 'no-answer' | 'declined' | 'moved';
export type RingStopReason =
  'answered-elsewhere' | 'taken' | 'declined' | 'timeout' | CallEndReason;

/** A WebRTC message passed from one tab to another. The server only checks both are in the call. */
export interface CallSignal {
  type: 'offer' | 'answer' | 'candidate';
  sdp?: string;
  candidate?: unknown;
  /** An offer from a brand-new connection (the old one could not be repaired): drop the old one first. */
  fresh?: boolean;
}

/** "A call is running here / it changed / it ended", for the chat's "Ongoing call · Join" bar (GROUP calls only). */
export interface CallScopeUpdate {
  scope: CallScope;
  scopeId: string;
  call: CallSummary | null;
}

/** Socket events sent to clients. The web keeps the same list in master-web/lib/call/call-types.ts. */
export const CALL_EVENTS = {
  incoming: 'call:incoming',
  ringStop: 'call:ring-stop',
  participantJoined: 'call:participant-joined',
  participantLeft: 'call:participant-left',
  declined: 'call:declined',
  media: 'call:media',
  signal: 'call:signal',
  ended: 'call:ended',
  scopeUpdate: 'call:scope-update',
  /** A call's history line was saved in its chat: the people in it refresh that chat. { scope, scopeId } */
  logged: 'call:logged',
} as const;

/** How CallService reaches sockets. The gateway implements it; tests use a fake. */
export interface CallEmitter {
  toUser(userId: string, event: string, payload: unknown): void;
  toSocket(socketId: string, event: string, payload: unknown): void;
  toCall(
    callId: string,
    event: string,
    payload: unknown,
    exceptSocketId?: string,
  ): void;
  joinCallRoom(socketId: string, callId: string): void;
  leaveCallRoom(socketId: string, callId: string): void;
  closeCallRoom(callId: string): void;
  /** Sends to a named room (the watchers of a scope). Optional so test fakes may leave it out. */
  toRoom?(room: string, event: string, payload: unknown): void;
  joinRoom?(socketId: string, room: string): void;
}

/** The socket room of the people who watch every call of a scope (canWatchAll), e.g. `calls:watch:ORDER`. */
export const callWatchRoom = (scope: CallScope) => `calls:watch:${scope}`;
