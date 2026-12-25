// Stable permission IDs are stored in users.pages. The original Tipico grant
// covers Phase 1 only; Phase 2 always requires its own explicit grant.
export const BETBURGER = 'betburger';
export const SPORTSBOOK = 'fanduel-sportsbook';
export const PHASE1 = 'fanduel-tipico';
export const PHASE2 = 'fanduel-tipico-phase-2';

export const projects = [
  { id: BETBURGER, label: 'BetBurger API', home: '/betburger' },
  { id: SPORTSBOOK, label: 'Sportsbook – FanDuel', home: '/sportsbook' },
  { id: PHASE1, label: 'Tipico – FanDuel · Phase 1', home: '/tipico-phase-1' },
  { id: PHASE2, label: 'Tipico – FanDuel · Phase 2', home: '/tipico-phase-2' },
];
export const projectById = Object.fromEntries(projects.map(p => [p.id, p]));

export const adminUsers = '/admin/users';
export const adminExtensions = '/admin/extensions';
export const adminTelegram = '/admin/telegram';
export const adminWhatsApp = '/admin/whatsapp';
export const adminHistory = '/admin/notifications';
export const adminPages = {
  [adminUsers]: 'Users', [adminTelegram]: 'Telegram', [adminWhatsApp]: 'WhatsApp',
  [adminExtensions]: 'Extensions', [adminHistory]: 'Notification History'
};
export const sportsbookAlerts = '/sportsbook/alerts';
export const sportsbookSettings = '/sportsbook/settings';

export const legacyPaths = new Map([
  ['/fanduel', projectById[SPORTSBOOK].home],
  ['/fanduel/alert', sportsbookAlerts],
  ['/fanduel/settings', sportsbookSettings],
  ['/fanduel/extension', adminExtensions],
  ['/fanduel/tipico', projectById[PHASE1].home],
  ['/fanduel/tipico/phase-2', projectById[PHASE2].home],
]);

export function pagePath(path) {
  const key = path.toLowerCase().replace(/\/+$/, '') || '/';
  return legacyPaths.get(key) ?? key;
}
export const canAccess = (user, id) => Boolean(user && (user.isAdmin || user.pages.includes(id)));
