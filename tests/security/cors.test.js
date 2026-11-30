import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveAllowedOrigins, resolveCorsOptions } from '../../server/security/cors.js';

test('resolveAllowedOrigins defaults to localhost outside production', () => {
  assert.deepEqual(resolveAllowedOrigins({ webOrigin: undefined, nodeEnv: undefined }), ['http://localhost:5173']);
});

test('resolveAllowedOrigins requires an explicit origin in production', () => {
  assert.throws(
    () => resolveAllowedOrigins({ webOrigin: '  ', nodeEnv: 'production' }),
    /WEB_ORIGIN must be set in production/
  );
});

test('resolveAllowedOrigins parses a comma-separated allowlist and removes duplicates', () => {
  assert.deepEqual(
    resolveAllowedOrigins({
      webOrigin: 'https://atlas.example.com, http://localhost:5173/,https://atlas.example.com',
      nodeEnv: 'production'
    }),
    ['https://atlas.example.com', 'http://localhost:5173']
  );
});

test('resolveAllowedOrigins rejects invalid origin entries', () => {
  const invalidValues = [
    '*',
    'null',
    'https://atlas.example.com/app',
    'https://atlas.example.com?preview=1',
    'https://user:pass@atlas.example.com',
    'ftp://atlas.example.com',
    'not-an-origin'
  ];

  for (const webOrigin of invalidValues) {
    assert.throws(() => resolveAllowedOrigins({ webOrigin, nodeEnv: 'production' }), /Invalid WEB_ORIGIN entry/);
  }
});

test('resolveCorsOptions allows configured origins and requests without an Origin header', async () => {
  const options = resolveCorsOptions({
    webOrigin: 'https://atlas.example.com,https://preview.example.com',
    nodeEnv: 'production'
  });

  assert.equal(options.credentials, true);

  for (const origin of [undefined, 'https://atlas.example.com', 'https://preview.example.com']) {
    const allowed = await new Promise((resolve, reject) => {
      options.origin(origin, (error, result) => (error ? reject(error) : resolve(result)));
    });

    assert.equal(allowed, true);
  }
});

test('resolveCorsOptions refuses unconfigured and reflected origins', async () => {
  const options = resolveCorsOptions({
    webOrigin: 'https://atlas.example.com',
    nodeEnv: 'production'
  });

  for (const origin of ['https://evil.example.com', 'https://atlas.example.com.evil.example.com', 'http://atlas.example.com']) {
    const allowed = await new Promise((resolve, reject) => {
      options.origin(origin, (error, result) => (error ? reject(error) : resolve(result)));
    });

    assert.equal(allowed, false);
  }
});
