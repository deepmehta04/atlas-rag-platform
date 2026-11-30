import { isIP } from 'node:net';
import { URL } from 'node:url';

const SAFE_DB_PATTERN = /(disposable|test|scratch|sandbox)/i;
const FORBIDDEN_DB_PATTERN = /(staging|stage|_stg|prod|production|live)/i;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '']);
const SUPPORTED_PROTOCOLS = new Set(['postgresql:', 'postgres:']);

function normalizeHost(value) {
  let host = String(value ?? '').trim().toLowerCase();

  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }

  if (host.startsWith('::ffff:')) {
    const mapped = host.slice(7);
    return mapped === '7f00:1' ? '127.0.0.1' : mapped;
  }

  return host;
}

function isLoopbackHost(value) {
  const normalized = normalizeHost(value);
  const separator = normalized.indexOf('/');
  const host = separator > 0 ? normalized.slice(0, separator) : normalized;

  if (LOCAL_HOSTS.has(host)) {
    return true;
  }

  return (isIP(host) === 4 && host === '127.0.0.1') || (isIP(host) === 6 && host === '::1');
}

function parseUrl(raw, label) {
  try {
    return new URL(raw);
  } catch {
    throw new Error(`Refusing to run: ${label} is not a valid URL.`);
  }
}

function databaseFrom(parsed) {
  return decodeURIComponent(parsed.pathname.replace(/^\//, ''));
}

function effectiveHost(parsed) {
  const hostParam = parsed.searchParams.get('host');
  return normalizeHost(hostParam ?? parsed.hostname ?? '');
}

function effectivePort(parsed) {
  const portValue = parsed.searchParams.get('port') || parsed.port || '5432';

  if (!/^\d+$/.test(portValue)) {
    throw new Error(`Refusing to run: invalid target port "${portValue}".`);
  }

  const port = Number(portValue);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Refusing to run: invalid target port "${portValue}".`);
  }

  return String(port);
}

function targetCoordinates(parsed) {
  return `${effectiveHost(parsed)}:${effectivePort(parsed)}:${databaseFrom(parsed)}`;
}

function parseTarget(raw) {
  const parsed = parseUrl(raw, 'target database URL');

  if (!SUPPORTED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Refusing to run: unsupported target protocol "${parsed.protocol}".`);
  }

  if (parsed.searchParams.has('hostaddr')) {
    throw new Error('Refusing to run: target database URL must not set hostaddr.');
  }

  if (parsed.searchParams.getAll('host').length > 1 || parsed.searchParams.getAll('port').length > 1) {
    throw new Error('Refusing to run: target database URL must not repeat host or port parameters.');
  }

  const hostParam = parsed.searchParams.get('host');
  const host = normalizeHost(hostParam ?? parsed.hostname ?? '');
  const isSocket = host.startsWith('/');

  if (!isSocket && !isLoopbackHost(host)) {
    throw new Error(`Refusing to run: host "${host}" is not local. Evaluation tools only accept local databases.`);
  }

  const database = databaseFrom(parsed);

  if (!database) {
    throw new Error('Refusing to run: target database URL must include a database name.');
  }

  if (FORBIDDEN_DB_PATTERN.test(database)) {
    throw new Error(`Refusing to run: database name "${database}" looks like staging/production.`);
  }

  if (!SAFE_DB_PATTERN.test(database)) {
    throw new Error(`Refusing to run: database name "${database}" does not look disposable.`);
  }

  return {
    parsed,
    database,
    host,
    port: effectivePort(parsed),
    isSocket
  };
}

export function resolveSafeEvalTarget({ databaseUrl, env = process.env } = {}) {
  const raw = databaseUrl || env.MIGRATION_DATABASE_URL;

  if (!raw) {
    throw new Error('No target database provided. Pass --database-url or set MIGRATION_DATABASE_URL. This tool never falls back to DATABASE_URL.');
  }

  const target = parseTarget(raw);

  if (env.DATABASE_URL) {
    const production = parseUrl(env.DATABASE_URL, 'DATABASE_URL');

    if (targetCoordinates(production) === targetCoordinates(target.parsed)) {
      throw new Error('Refusing to run: target host, port, and database match DATABASE_URL.');
    }
  }

  return {
    connectionString: raw,
    database: target.database,
    host: target.host,
    port: target.port,
    isSocket: target.isSocket,
    safeLabel: target.isSocket
      ? `socket${target.host}:${target.port}/${target.database}`
      : `${target.host}:${target.port}/${target.database}`
  };
}

export async function verifySafeEvalTarget(pool, target) {
  const { rows } = await pool.query(
    'SELECT current_database() AS database, inet_server_addr()::text AS server_addr'
  );
  const row = rows[0];

  if (!row || row.database !== target.database) {
    throw new Error(`Refusing to run: connected database does not match target "${target.database}".`);
  }

  if (FORBIDDEN_DB_PATTERN.test(row.database) || !SAFE_DB_PATTERN.test(row.database)) {
    throw new Error(`Refusing to run: connected database "${row.database}" is not disposable.`);
  }

  if (row.server_addr && !isLoopbackHost(row.server_addr)) {
    throw new Error(`Refusing to run: connected server address "${row.server_addr}" is not local.`);
  }

  return row;
}
