/**
 * Is this "visit" a person at all?
 *
 * A partner pastes their link into a WhatsApp group and five services immediately fetch it to draw the
 * preview card; Chrome and Safari fetch a link the moment it is hovered or typed. Counting those would hand
 * the partner clicks nobody made -- and worse, a preview fetcher never runs the 15-second beacon, so it reads
 * as a real person who arrived and left at once.
 *
 * So the rule: still answer the request in full, just do not record it.
 */
const ROBOTS = [
  'facebookexternalhit',
  'facebookcatalog',
  'whatsapp',
  'twitterbot',
  'slackbot',
  'telegrambot',
  'linkedinbot',
  'discordbot',
  'skypeuripreview',
  'vkshare',
  'embedly',
  'pinterest',
  'redditbot',
  'applebot',
  'googlebot',
  'bingbot',
  'yandexbot',
  'duckduckbot',
  'ahrefsbot',
  'semrushbot',
  'petalbot',
  'headlesschrome',
  'python-requests',
  'curl/',
  'wget/',
  'bot',
  'crawler',
  'spider',
];

/** A browser quietly fetching a link ahead of time, which is not somebody opening it. */
const isPrefetch = (purpose?: string, secPurpose?: string): boolean =>
  `${purpose ?? ''} ${secPurpose ?? ''}`.toLowerCase().includes('prefetch');

export function isRobotVisit(signals: {
  userAgent?: string;
  purpose?: string;
  secPurpose?: string;
}): boolean {
  if (isPrefetch(signals.purpose, signals.secPurpose)) return true;
  // No user agent at all is not a browser either: every real one sends one.
  const agent = signals.userAgent?.toLowerCase();
  if (!agent) return true;
  return ROBOTS.some((robot) => agent.includes(robot));
}
