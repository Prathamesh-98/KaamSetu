import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAuthStorage,
  decodeJwtExpMs,
  isJwtExpired,
  type SecureSessionPlugin,
} from '../src/authStorage.ts';

function makeJwt(expOffsetSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + expOffsetSeconds;
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', exp })).toString('base64url');
  return `${header}.${payload}.sig`;
}

function makeFakeWebStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeSimulatedKeystoreVault(sharedEncryptedDisk: Map<string, string>, options: { delayMs?: number; failReads?: boolean } = {}): SecureSessionPlugin {
  return {
    async getItem({ key }) {
      if (options.delayMs) await new Promise((r) => setTimeout(r, options.delayMs));
      if (options.failReads) throw new Error('KeyStore corrupted');
      const wrapped = sharedEncryptedDisk.get(key) ?? null;
      if (!wrapped) return { value: null };
      // Simulate Keystore AES-GCM envelope prefix stripped only inside native vault
      assert.ok(wrapped.startsWith('ks_enc_v1:'));
      return { value: Buffer.from(wrapped.slice('ks_enc_v1:'.length), 'base64').toString('utf8') };
    },
    async setItem({ key, value }) {
      sharedEncryptedDisk.set(key, `ks_enc_v1:${Buffer.from(value, 'utf8').toString('base64')}`);
      return { success: true };
    },
    async removeItem({ key }) {
      sharedEncryptedDisk.delete(key);
      return { success: true };
    },
    async clear() {
      sharedEncryptedDisk.clear();
      return { success: true };
    },
  };
}

test('Android Keystore persistence survives process restart without plaintext localStorage for Worker, Employer, and Admin', async () => {
  for (const role of ['WORKER', 'EMPLOYER', 'ADMIN'] as const) {
    const nativeDisk = new Map<string, string>();
    const webStorage = makeFakeWebStorage();
    // Pre-seed legacy plaintext localStorage entries to verify upgrade scrubbing
    webStorage.setItem('kaamsetu_token', 'legacy-plaintext-jwt');
    webStorage.setItem('kaamsetu_user', '{"legacy":true}');
    webStorage.setItem('kaamsetu_mobile_city', 'Pune');

    const token = makeJwt(3600);
    const userJson = JSON.stringify({ id: `${role.toLowerCase()}-1`, email: `${role.toLowerCase()}@test.com`, role });

    const session1 = createAuthStorage({
      isMobile: () => true,
      isNative: () => true,
      nativePlugin: makeSimulatedKeystoreVault(nativeDisk),
      webStorage,
    });
    assert.equal(webStorage.getItem('kaamsetu_token'), null);
    assert.equal(webStorage.getItem('kaamsetu_user'), null);
    // Unrelated app data (city/locale preferences) preserved on APK upgrade
    assert.equal(webStorage.getItem('kaamsetu_mobile_city'), 'Pune');

    await session1.setItem('kaamsetu_token', token);
    await session1.setItem('kaamsetu_user', userJson);
    assert.equal(webStorage.getItem('kaamsetu_token'), null);
    assert.ok(nativeDisk.get('kaamsetu_token')?.startsWith('ks_enc_v1:'));

    // Simulate complete app closure / process kill / device restart with fresh JS runtime
    const session2 = createAuthStorage({
      isMobile: () => true,
      isNative: () => true,
      nativePlugin: makeSimulatedKeystoreVault(nativeDisk),
      webStorage,
    });
    assert.equal(session2.getItem('kaamsetu_token'), null);
    await session2.hydrate();
    assert.equal(session2.getItem('kaamsetu_token'), token);
    assert.equal(session2.getItem('kaamsetu_user'), userJson);

    // Manual logout clears all encrypted credentials
    await session2.clearSession();
    assert.equal(session2.getItem('kaamsetu_token'), null);
    assert.equal(session2.getItem('kaamsetu_user'), null);
    assert.equal(nativeDisk.size, 0);
  }
});

test('JWT expiry validation rejects expired or malformed tokens without bypassing expiry', () => {
  const validToken = makeJwt(3600);
  const expiredToken = makeJwt(-60);
  const nearExpiryToken = makeJwt(2);

  assert.ok(decodeJwtExpMs(validToken)! > Date.now());
  assert.equal(isJwtExpired(validToken), false);
  assert.equal(isJwtExpired(expiredToken), true);
  assert.equal(isJwtExpired(nearExpiryToken, 5000), true);
  assert.equal(isJwtExpired('not.a.jwt'), true);
  assert.equal(isJwtExpired(''), true);
});

test('Corrupt native vault fails closed and concurrent login is not overwritten by slow hydrate', async () => {
  const disk = new Map<string, string>();
  const oldToken = makeJwt(1800);
  const newToken = makeJwt(7200);
  disk.set('kaamsetu_token', `ks_enc_v1:${Buffer.from(oldToken, 'utf8').toString('base64')}`);

  const slowHydrateStorage = createAuthStorage({
    isMobile: () => true,
    isNative: () => true,
    nativePlugin: makeSimulatedKeystoreVault(disk, { delayMs: 40 }),
    webStorage: makeFakeWebStorage(),
  });
  const pHydrate = slowHydrateStorage.hydrate();
  await slowHydrateStorage.setItem('kaamsetu_token', newToken);
  await pHydrate;
  assert.equal(slowHydrateStorage.getItem('kaamsetu_token'), newToken);

  const corruptStorage = createAuthStorage({
    isMobile: () => true,
    isNative: () => true,
    nativePlugin: makeSimulatedKeystoreVault(disk, { failReads: true }),
    webStorage: makeFakeWebStorage(),
  });
  await corruptStorage.hydrate();
  assert.equal(corruptStorage.getItem('kaamsetu_token'), null);
});

test('Website browser behavior remains unchanged using localStorage', async () => {
  const webStorage = makeFakeWebStorage();
  const siteStorage = createAuthStorage({
    isMobile: () => false,
    isNative: () => false,
    webStorage,
  });
  await siteStorage.hydrate();
  await siteStorage.setItem('kaamsetu_token', 'web-jwt');
  assert.equal(siteStorage.getItem('kaamsetu_token'), 'web-jwt');
  assert.equal(webStorage.getItem('kaamsetu_token'), 'web-jwt');
  await siteStorage.clearSession();
  assert.equal(webStorage.getItem('kaamsetu_token'), null);
});
