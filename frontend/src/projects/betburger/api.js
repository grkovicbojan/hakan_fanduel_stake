import { call, qs } from '../../common/http.js';

export const api = {
  status: () => call('GET', '/api/status?quick=1'),
  setToken: token => call('POST', '/api/token', { token }),
  setRunning: running => call('POST', '/api/polling', { running }),
  settings: () => call('GET', '/api/settings'),
  saveSettings: body => call('PUT', '/api/settings', body),
  opportunities: params => call('GET', `/api/opportunities?${qs(params)}`),
  opportunity: key => call('GET', `/api/opportunities/${encodeURIComponent(key)}`),
  report: range => call('GET', `/api/report?${qs(range)}`),
  spotChecks: () => call('GET', '/api/spot-checks'),
  addSpotCheck: body => call('POST', '/api/spot-checks', body),
  deleteSpotCheck: id => call('DELETE', `/api/spot-checks/${id}`),
  bookmakers: () => call('GET', '/api/entities/bookmakers'),
};

export const exportUrl = (name, range) => `/api/export/${name}?${qs(range)}`;
