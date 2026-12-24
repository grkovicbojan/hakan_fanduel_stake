import { call } from './http.js';

const user = name => '/api/admin/users/' + encodeURIComponent(name);
const telegram = name => '/api/admin/telegram' + (name ? '/' + encodeURIComponent(name) : '');
const clients = '/fanduel-api/ext/clients';
export const api = {
  groupMember: body => call('POST','/api/admin/telegram/~premium/member',body),
  premiumMembers: () => call('GET','/api/admin/telegram-access'),
  premiumGrant: (name,enabled) => call('PUT','/api/admin/telegram-access/'+encodeURIComponent(name),{enabled}),
  users: () => call('GET', '/api/admin/users'),
  saveUser: (name, body) => call('PUT', user(name), body),
  logOutUser: name => call('POST', user(name) + '/logout'),
  deleteUser: name => call('DELETE', user(name)),
  telegram: name => call('GET', telegram(name)),
  saveTelegram: (name, body) => call('PUT', telegram(name), body),
  findChat: (token, code) => call('POST', telegram() + '/lookup', { token, code }),
  testTelegram: name => call('POST', telegram(name) + '/test', { confirmed: true }),
  removeTelegram: name => call('DELETE', telegram(name)),
  getExtClients: () => call('GET', clients),
  sendExtCommand: (id, action, url) =>
    call('POST', clients + '/' + encodeURIComponent(id) + '/command', { action, url: url || undefined }),
  forgetExtClient: id => call('DELETE', clients + '/' + encodeURIComponent(id)),
};
