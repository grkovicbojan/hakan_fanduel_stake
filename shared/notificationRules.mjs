import { BETBURGER, PHASE1, PHASE2, SPORTSBOOK } from './projects.mjs';

export const phase2Events = {
  movement: 'FanDuel main line moved',
  publication: 'First FanDuel main line',
  fdodds: 'FanDuel main odds changed',
  identical: 'New qualifying same line',
  favorite: 'Favorite changed',
  watch: 'Watchlist player changed',
  new: 'New comparison',
  odds: 'Odds changed',
  line: 'Comparison line changed',
  alt: 'FanDuel ALT available',
  restored: 'Hidden result restored'
};

// Project-scoped keys avoid turning on unrelated events when adding a project.
export const projectEvents = {
  [BETBURGER]: { bbNew: 'New opportunity', bbChange: 'Opportunity changed' },
  [SPORTSBOOK]: { sbNew: 'New comparison', sbChange: 'Comparison odds changed' },
  [PHASE1]: { p1New: 'New main line difference', p1Line: 'Main line changed', p1Odds: 'Odds changed' },
  [PHASE2]: Object.fromEntries(Object.entries(phase2Events).filter(([k]) => !['watch','favorite','restored'].includes(k)))
};
// Value-only delivery belongs to Telegram groups, never to device subscriptions.
export const telegramProjectEvents = {
  ...projectEvents,
  [PHASE2]: { value: 'Value bets only (MAIN, ALT and Milestone estimates)', ...projectEvents[PHASE2] }
};
export const groupEvents = Object.assign({}, ...Object.values(telegramProjectEvents));
export const availableEvents = (projects, catalog = projectEvents) =>
  Object.assign({}, ...projects.map(id => catalog[id]));
export const isGroup = key => key === '~internal' || /^~group-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(key);
