import { call, qs } from '../../common/http.js';

const base = '/fanduel-api/lines';
export const api = {
  getLinesStatus: () => call('GET', base + '/status'),
  getLinesCompare: (book = 'tipico') => call('GET', base + '/compare?' + qs({ book })),
  getLinesMainlines: () => call('GET', base + '/mainlines'),
  getLinesHistory: (gameId, playerKey) => call('GET', base + '/history?' + qs({ gameId, playerKey })),
};
