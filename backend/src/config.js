import path from 'node:path';
import { fileURLToPath } from 'node:url';

const BACKEND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function int(value, fallback) {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isInteger(n) ? n : fallback;
}

export function loadConfig(env = process.env) {
  const mock = env.MOCK_BETBURGER === '1';
  return {
    mock,
    mockErrorRate: Number.isFinite(Number(env.MOCK_ERROR_RATE)) && env.MOCK_ERROR_RATE !== undefined ? Number(env.MOCK_ERROR_RATE) : 0.004,
    host: env.HOST || '127.0.0.1',
    port: int(env.PORT, 4100),
    // Site login: ADMIN_USER + ADMIN_PASSWORD when both are set; otherwise the older shared
    // APP_PASSWORD with any user name; otherwise none (only allowed on 127.0.0.1).
    login: env.ADMIN_USER && env.ADMIN_PASSWORD
      ? { user: env.ADMIN_USER, password: env.ADMIN_PASSWORD }
      : env.APP_PASSWORD ? { user: '', password: env.APP_PASSWORD } : null,
    databaseUrl: env.DATABASE_URL || '',
    // Mock data goes to its own schema and never mixes with real test data.
    dbSchema: env.DB_SCHEMA || (mock ? 'mock' : 'public'),
    // In mock mode these are replaced with the local mock once the port is known.
    prematchUrl: (env.BETBURGER_PREMATCH_URL || 'https://rest-api-pr.betburger.com').replace(/\/+$/, ''),
    liveUrl: (env.BETBURGER_LIVE_URL || 'https://rest-api-lv.betburger.com').replace(/\/+$/, ''),
    initialToken: env.BETBURGER_TOKEN || '',
    requestTimeoutMs: int(env.REQUEST_TIMEOUT_MS, 15_000),
    defaults: {
      maxRequestsPerHour: int(env.MAX_REQUESTS_PER_HOUR, 800),
      maxResultsPerMinute: int(env.MAX_RESULTS_PER_MINUTE, 1800),
      rawRetentionDays: int(env.RAW_RETENTION_DAYS, 0),
    },
    frontendDist: path.resolve(BACKEND_DIR, '..', 'frontend', 'dist'),
    // The old SportBet (FanDuel/Stake) site, a separate project in fanduel/, shown at /fanduel/.
    fanduelDist: path.resolve(BACKEND_DIR, '..', 'fanduel', 'frontend', 'dist'),
    // Its own server; its pages reach it through /fanduel-api here, so the login and page rules apply.
    fanduelApiUrl: env.FANDUEL_API_URL || 'http://127.0.0.1:4000',
  };
}
