import { call } from './http.js';

const user = name => '/api/admin/users/' + encodeURIComponent(name);
const clients = '/fanduel-api/ext/clients';
export const api = {
  users: () => call('GET', '/api/admin/users'),
  saveUser: (name, body) => call('PUT', user(name), body),
  logOutUser: name => call('POST', user(name) + '/logout'),
  deleteUser: name => call('DELETE', user(name)),
  getExtClients: () => call('GET', clients),
  sendExtCommand: (id, action, url) =>
    call('POST', clients + '/' + encodeURIComponent(id) + '/command', { action, url: url || undefined }),
  forgetExtClient: id => call('DELETE', clients + '/' + encodeURIComponent(id)),
};
