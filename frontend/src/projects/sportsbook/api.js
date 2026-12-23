import { call, qs } from '../../common/http.js';

const base = '/fanduel-api';
const settings = base + '/setting';
export const api = {
  getDashboard: ({ threshold = 0 } = {}) =>
    call('GET', base + '/dashboard?' + qs({ threshold: Math.max(0, Number(threshold) || 0) })),
  getDashboardWebsites: () => call('GET', base + '/dashboard/websites'),
  getMatchWebsitesOverview: () => call('GET', settings + '/match-websites'),
  getOddsByMatchUrl: url => call('GET', settings + '/odds?' + qs({ url })),
  getSettings: () => call('GET', settings),
  createSetting: payload => call('POST', settings, payload),
  updateSetting: (id, payload) => call('PUT', settings + '/' + id, payload),
  deleteSetting: id => call('DELETE', settings + '/' + id),
  getAlerts: ({ page = 1, pageSize = 50 } = {}) => call('GET', base + '/alert?' + qs({ page, pageSize })),
};
