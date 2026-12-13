import type { CallKind, CallMode } from './call.types';

/*
 * The call history line a chat keeps after every call (like WhatsApp / Messenger): who called, whether it was
 * answered, how long it lasted and who took part. It is saved as one message in the chat the call belongs to, its
 * JSON in the message's text:
 * - order chat: a SYSTEM message (the same way the order-confirmed card is stored), in the order's tab;
 * - support chat: a message of type 'CALL'.
 * The web reads it with the same shape (master-web/lib/call/call-log.ts). Add fields; never rename or remove one.
 */
export const CALL_LOG_TYPE = 'CALL_LOG';

/** How the call went, from the caller's side. Anyone who rang but did not join missed it. */
export type CallLogOutcome =
  /** Someone answered: it was a conversation. */
  | 'COMPLETED'
  /** Nobody answered before the ring timed out. */
  | 'NO_ANSWER'
  /** Everyone who rang said "not now". */
  | 'DECLINED'
  /** The caller hung up before anyone answered. */
  | 'CANCELLED';

export interface CallLog {
  type: typeof CALL_LOG_TYPE;
  v: 1;
  callId: string;
  mode: CallMode;
  media: CallKind;
  caller: { userId: string; name: string };
  outcome: CallLogOutcome;
  /** When a second person joined; null if nobody answered. */
  startedAt: string | null;
  endedAt: string;
  /** Talk time in whole seconds (0 when nobody answered). */
  durationSec: number;
  /** Everyone who was in the call at some point, the caller first. */
  joined: { userId: string; name: string }[];
}

export const callLogText = (log: CallLog) => JSON.stringify(log);

/** The log in a message's text, or null when the text is anything else. */
export function parseCallLog(text: string | null | undefined): CallLog | null {
  if (!text || !text.startsWith('{')) return null;
  try {
    const value = JSON.parse(text) as Partial<CallLog>;
    return value?.type === CALL_LOG_TYPE ? (value as CallLog) : null;
  } catch {
    return null;
  }
}

/** m:ss, or h:mm:ss past an hour. */
export function formatCallDuration(totalSec: number) {
  const two = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds)}`
    : `${minutes}:${two(seconds)}`;
}

/**
 * The one line of an alert or a list for a call log, for someone who was not in it unless `wasIn` (alerts only go to
 * the people who missed the call).
 */
export function callLogPreview(log: CallLog, wasIn = false) {
  const media = log.media === 'VIDEO' ? 'video call' : 'voice call';
  if (log.outcome === 'COMPLETED') {
    const length = formatCallDuration(log.durationSec);
    return wasIn
      ? `📞 ${media} · ${length}`
      : `📞 Missed ${log.mode === 'GROUP' ? 'group ' : ''}${media} · ${length}`;
  }
  return `📞 Missed ${media}`;
}
