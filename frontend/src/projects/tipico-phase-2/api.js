import { call } from '../../common/http.js';

export const phaseUrl = path => '/fanduel-api/lines/phase-2' + path;
export const phase = (path, body) => body === undefined
  ? call('GET', phaseUrl(path))
  : call('POST', phaseUrl(path), body, { 'X-Phase-2': '1' });
