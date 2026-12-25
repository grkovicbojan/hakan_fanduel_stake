import { call } from '../../common/http.js';

export const phaseUrl = path => '/fanduel-api/lines/phase-2' + path;
export const phase = (path, body, signal) => body === undefined
  ? call('GET', phaseUrl(path), undefined, {}, signal)
  : call('POST', phaseUrl(path), body, { 'X-Phase-2': '1' });
