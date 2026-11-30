import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const missingDotEnvPath = path.join(tmpdir(), `atlas-cors-http-missing-dotenv-${process.pid}`);

const appSource = `
const { default: app } = await import('./server/app.js');
const server = app.listen(0, '127.0.0.1', () => {
  process.stdout.write('__ATLAS_PORT__=' + server.address().port + '\\n');
});
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`;

const startupSource = `await import('./server/app.js');`;

function childEnv(webOrigin) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    DOTENV_CONFIG_PATH: missingDotEnvPath,
    DATABASE_URL: 'postgresql://atlas-test:atlas-test@127.0.0.1:1/atlas_cors_test_disposable',
    GROQ_API_KEY: 'test',
    HF_API_KEY: 'test',
    EMBEDDING_PROVIDER: 'huggingface',
    BETTER_AUTH_SECRET: 'test-secret-012345678901234567890123456789',
    BETTER_AUTH_URL: 'http://127.0.0.1',
    RETRIEVAL_STRATEGY: 'dense',
    RETRIEVAL_RERANKER: 'off'
  };

  delete env.WEB_ORIGIN;

  if (webOrigin !== undefined) {
    env.WEB_ORIGIN = webOrigin;
  }

  return env;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;

  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);

  await exited;
  clearTimeout(timer);
}

async function startApp(webOrigin) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', appSource], {
    cwd: repoRoot,
    env: childEnv(webOrigin),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';

  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Timed out starting app. stdout=${stdout} stderr=${stderr}`));
    }, 10000);

    child.stdout.on('data', (chunk) => {
      const match = stdout.match(/__ATLAS_PORT__=(\d+)/);
      if (!match) return;

      clearTimeout(timer);
      resolve(Number(match[1]));
    });

    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`App exited before listening with code ${code}. stdout=${stdout} stderr=${stderr}`));
    });
  });

  return { child, port, getStderr: () => stderr };
}

async function runStartup(webOrigin) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', startupSource], {
    cwd: repoRoot,
    env: childEnv(webOrigin),
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });

  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('Timed out starting app'));
    }, 10000);

    child.once('exit', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode);
    });
  });

  return { code, stderr };
}

async function request(port, { method = 'GET', path: requestPath = '/health', headers = {} } = {}) {
  return fetch(`http://127.0.0.1:${port}${requestPath}`, {
    method,
    headers,
    redirect: 'manual'
  });
}

test('real production app allowlists origins and refuses reflection over HTTP', async (t) => {
  const app = await startApp('https://one.example.com,https://two.example.com/,https://one.example.com');
  t.after(() => stopChild(app.child));

  const allowedPreflight = await request(app.port, {
    method: 'OPTIONS',
    path: '/api/health',
    headers: {
      origin: 'https://one.example.com',
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'authorization, content-type, cookie'
    }
  });

  assert.equal(allowedPreflight.status, 204);
  assert.equal(allowedPreflight.headers.get('access-control-allow-origin'), 'https://one.example.com');
  assert.equal(allowedPreflight.headers.get('access-control-allow-credentials'), 'true');
  assert.match(allowedPreflight.headers.get('access-control-allow-methods') ?? '', /\bGET\b/);
  const allowedHeaders = allowedPreflight.headers.get('access-control-allow-headers') ?? '';
  assert.match(allowedHeaders, /authorization/i);
  assert.match(allowedHeaders, /content-type/i);
  assert.match(allowedHeaders, /cookie/i);
  assert.match(allowedPreflight.headers.get('vary') ?? '', /Origin/i);

  const normalizedOriginPreflight = await request(app.port, {
    method: 'OPTIONS',
    path: '/api/health',
    headers: {
      origin: 'https://two.example.com',
      'access-control-request-method': 'GET'
    }
  });

  assert.equal(normalizedOriginPreflight.status, 204);
  assert.equal(
    normalizedOriginPreflight.headers.get('access-control-allow-origin'),
    'https://two.example.com'
  );
  assert.equal(normalizedOriginPreflight.headers.get('access-control-allow-credentials'), 'true');

  for (const origin of [
    'https://evil.example.com',
    'https://one.example.com.evil.example.com',
    'http://one.example.com',
    'http://localhost:5173'
  ]) {
    const deniedPreflight = await request(app.port, {
      method: 'OPTIONS',
      path: '/api/health',
      headers: {
        origin,
        'access-control-request-method': 'GET'
      }
    });

    assert.ok([204, 404].includes(deniedPreflight.status));
    assert.equal(deniedPreflight.headers.get('access-control-allow-origin'), null);
    assert.notEqual(deniedPreflight.headers.get('access-control-allow-credentials'), 'true');
  }

  const originless = await request(app.port, { path: '/health' });
  assert.equal(originless.status, 200);
  assert.equal(originless.headers.get('access-control-allow-origin'), null);

  const allowedGet = await request(app.port, {
    path: '/health',
    headers: { origin: 'https://one.example.com' }
  });
  assert.equal(allowedGet.status, 200);
  assert.equal(allowedGet.headers.get('access-control-allow-origin'), 'https://one.example.com');
  assert.equal(allowedGet.headers.get('access-control-allow-credentials'), 'true');

  const deniedGet = await request(app.port, {
    path: '/health',
    headers: { origin: 'https://evil.example.com' }
  });
  assert.equal(deniedGet.status, 200);
  assert.equal(deniedGet.headers.get('access-control-allow-origin'), null);
  assert.notEqual(deniedGet.headers.get('access-control-allow-credentials'), 'true');
});

test('real production app fails closed for missing or invalid WEB_ORIGIN', async () => {
  const missing = await runStartup(undefined);
  assert.notEqual(missing.code, 0);
  assert.match(missing.stderr, /WEB_ORIGIN must be set in production/);

  for (const webOrigin of ['not-an-origin', '*', 'https://one.example.com/app', 'null']) {
    const invalid = await runStartup(webOrigin);
    assert.notEqual(invalid.code, 0);
    assert.match(invalid.stderr, /Invalid WEB_ORIGIN entry/);
  }
});
