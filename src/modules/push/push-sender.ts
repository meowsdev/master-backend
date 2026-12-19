/**
 * What the rest of the app needs from push: show this person a notification, even with the app closed.
 *
 * An interface rather than the service class, like `UserEventPublisher` and `UserPresence` beside it, so the
 * places that have news to tell stay independent of how it is delivered (a browser's push server today, the
 * mobile app's FCM later) and stay easy to test.
 */
export interface PushNotification {
  /** The bold line of the notification. */
  title: string;
  /** The line under it. */
  body?: string;
  /**
   * Replaces an older notification with the same tag instead of stacking a second one, so twenty messages in
   * one chat do not become twenty notifications.
   */
  tag?: string;
  /** Where clicking it should take them, as a path on the site (`/?order=...`). */
  url?: string;
}

export interface PushSender {
  /** Best effort: never throws, never blocks whatever raised it. */
  sendToUser(userId: string, notification: PushNotification): Promise<void>;
}

export const PUSH_SENDER = Symbol('PUSH_SENDER');
