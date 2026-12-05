async function call(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || `Request failed (HTTP ${r.status})`);
  return data;
}

const qs = params => new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();

export const api = {
  status: () => call('GET', '/api/status'),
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
  me: () => call('GET', '/api/me'),
  users: () => call('GET', '/api/admin/users'),
  saveUser: (name, body) => call('PUT', `/api/admin/users/${encodeURIComponent(name)}`, body),
  deleteUser: name => call('DELETE', `/api/admin/users/${encodeURIComponent(name)}`),
};

export const exportUrl = (name, range) => `/api/export/${name}?${qs(range)}`;
