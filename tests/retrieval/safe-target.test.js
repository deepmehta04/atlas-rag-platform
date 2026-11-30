import assert from 'node:assert/strict';
import { test } from 'node:test';

import { resolveSafeEvalTarget, verifySafeEvalTarget } from '../../scripts/dev/lib/safe-target.mjs';

const SAFE_URL = 'postgresql://user:pass@localhost:5432/atlas_rag_disposable';

test('safe eval target accepts a local disposable database', () => {
  const target = resolveSafeEvalTarget({
    databaseUrl: SAFE_URL,
    env: { DATABASE_URL: 'postgresql://prod.example.com/atlas' }
  });

  assert.equal(target.database, 'atlas_rag_disposable');
  assert.equal(target.host, 'localhost');
  assert.equal(target.port, '5432');
  assert.equal(target.isSocket, false);
  assert.equal(target.safeLabel, 'localhost:5432/atlas_rag_disposable');
});

test('safe eval target accepts a local unix socket database', () => {
  const target = resolveSafeEvalTarget({
    databaseUrl: 'postgresql:///atlas_backfill_test?host=/tmp',
    env: {}
  });

  assert.equal(target.database, 'atlas_backfill_test');
  assert.equal(target.host, '/tmp');
  assert.equal(target.isSocket, true);
  assert.equal(target.safeLabel, 'socket/tmp:5432/atlas_backfill_test');
});

test('safe eval target refuses a target whose coordinates match DATABASE_URL', () => {
  assert.throws(
    () => resolveSafeEvalTarget({
      databaseUrl: SAFE_URL,
      env: { DATABASE_URL: 'postgresql://other:secret@LOCALHOST:5432/atlas_rag_disposable' }
    }),
    /coordinates match DATABASE_URL|host, port, and database match DATABASE_URL/
  );
});

test('safe eval target refuses non-local hosts', () => {
  assert.throws(
    () => resolveSafeEvalTarget({
      databaseUrl: 'postgresql://user:pass@db.example.com:5432/atlas_rag_disposable',
      env: {}
    }),
    /host .* is not local/
  );
});

test('safe eval target refuses hostaddr overrides', () => {
  assert.throws(
    () => resolveSafeEvalTarget({
      databaseUrl: 'postgresql://user:pass@localhost:5432/atlas_rag_disposable?hostaddr=db.example.com',
      env: {}
    }),
    /must not set hostaddr/
  );
});

test('safe eval target refuses staging, production, and non-disposable names', () => {
  const unsafeNames = [
    'atlas_rag_staging',
    'atlas_rag_stage',
    'atlas_rag_prod',
    'atlas_production',
    'atlas_live',
    'atlas'
  ];

  for (const database of unsafeNames) {
    assert.throws(
      () => resolveSafeEvalTarget({
        databaseUrl: `postgresql://user:pass@localhost:5432/${database}`,
        env: {}
      }),
      /looks like staging\/production|does not look disposable/
    );
  }
});

test('safe eval target refuses malformed or unsupported URLs', () => {
  assert.throws(
    () => resolveSafeEvalTarget({ databaseUrl: 'not-a-url', env: {} }),
    /is not a valid URL/
  );
  assert.throws(
    () => resolveSafeEvalTarget({ databaseUrl: 'mysql://localhost:3306/atlas_test', env: {} }),
    /unsupported target protocol/
  );
  assert.throws(
    () => resolveSafeEvalTarget({ databaseUrl: 'postgresql://localhost:5432', env: {} }),
    /must include a database name/
  );
});

test('verifySafeEvalTarget confirms the connected disposable database', async () => {
  const target = resolveSafeEvalTarget({ databaseUrl: SAFE_URL, env: {} });
  const pool = {
    query: async () => ({ rows: [{ database: 'atlas_rag_disposable', server_addr: null }] })
  };

  const verified = await verifySafeEvalTarget(pool, target);
  assert.equal(verified.database, 'atlas_rag_disposable');
});

test('verifySafeEvalTarget refuses a mismatched database', async () => {
  const target = resolveSafeEvalTarget({ databaseUrl: SAFE_URL, env: {} });
  const pool = {
    query: async () => ({ rows: [{ database: 'atlas', server_addr: null }] })
  };

  await assert.rejects(() => verifySafeEvalTarget(pool, target), /does not match target/);
});

test('verifySafeEvalTarget refuses a non-local connected server', async () => {
  const target = resolveSafeEvalTarget({ databaseUrl: SAFE_URL, env: {} });
  const pool = {
    query: async () => ({ rows: [{ database: 'atlas_rag_disposable', server_addr: '203.0.113.10' }] })
  };

  await assert.rejects(() => verifySafeEvalTarget(pool, target), /server address .* is not local/);
});

test('safe eval target accepts IPv6 and mapped loopback hosts', () => {
  const ipv6 = resolveSafeEvalTarget({
    databaseUrl: 'postgresql://[::1]:5432/atlas_test',
    env: {}
  });
  const mapped = resolveSafeEvalTarget({
    databaseUrl: 'postgresql://[::ffff:127.0.0.1]:5432/atlas_test',
    env: {}
  });

  assert.equal(ipv6.host, '::1');
  assert.equal(ipv6.safeLabel, '::1:5432/atlas_test');
  assert.equal(mapped.host, '127.0.0.1');
  assert.equal(mapped.safeLabel, '127.0.0.1:5432/atlas_test');
});

test('safe eval target refuses non-loopback IP aliases', () => {
  for (const host of ['0.0.0.0', '127.0.0.2', '[::2]']) {
    assert.throws(
      () => resolveSafeEvalTarget({
        databaseUrl: `postgresql://${host}:5432/atlas_test`,
        env: {}
      }),
      /host .* is not local/
    );
  }
});

test('safe eval target resolves effective pg connection parameters', () => {
  const target = resolveSafeEvalTarget({
    databaseUrl: 'postgresql://localhost:5432/atlas_test?port=5433',
    env: {}
  });

  assert.equal(target.host, 'localhost');
  assert.equal(target.port, '5433');

  assert.throws(
    () => resolveSafeEvalTarget({
      databaseUrl: 'postgresql://localhost:5432/atlas_test',
      env: { DATABASE_URL: 'postgresql://hidden.example.com:5432/atlas_test?host=LOCALHOST&port=5432' }
    }),
    /coordinates match DATABASE_URL|host, port, and database match DATABASE_URL/
  );
});

test('safe eval target refuses remote effective hosts behind local URL hosts', () => {
  const unsafeUrls = [
    'postgresql://localhost:5432/atlas_test?host=db.example.com',
    'postgresql://localhost:5432/atlas_test?host=db.example.com&sslmode=require',
    'postgresql://localhost:5432/atlas_test?host=127.0.0.2'
  ];

  for (const databaseUrl of unsafeUrls) {
    assert.throws(
      () => resolveSafeEvalTarget({ databaseUrl, env: {} }),
      /host .* is not local/
    );
  }
});

test('safe eval target refuses duplicated, invalid, or aliased connection parameters', () => {
  const unsafeUrls = [
    'postgresql://localhost:5432/atlas_test?host=/tmp&host=/var/run/postgresql',
    'postgresql://localhost:5432/atlas_test?port=5432&port=5433',
    'postgresql://localhost:5432/atlas_test?port=abc',
    'postgresql://localhost:5432/atlas_test?port=0',
    'postgresql://localhost:5432/atlas_test?port=65536',
    'socket:/tmp/atlas_test?db=atlas_test'
  ];

  for (const databaseUrl of unsafeUrls) {
    assert.throws(() => resolveSafeEvalTarget({ databaseUrl, env: {} }));
  }
});

test('verifySafeEvalTarget accepts only disposable connected database names and local addresses', async () => {
  const target = resolveSafeEvalTarget({ databaseUrl: SAFE_URL, env: {} });

  for (const serverAddr of [null, '127.0.0.1', '127.0.0.1/32', '::1', '::1/128', '::ffff:127.0.0.1']) {
    const row = await verifySafeEvalTarget({
      query: async () => ({
        rows: [{ database: 'atlas_rag_disposable', server_addr: serverAddr }]
      })
    }, target);

    assert.equal(row.database, 'atlas_rag_disposable');
  }

  await assert.rejects(() => verifySafeEvalTarget({
    query: async () => ({ rows: [{ database: 'atlas_rag_staging', server_addr: '127.0.0.1' }] })
  }, { database: 'atlas_rag_staging' }), /is not disposable/);
});
