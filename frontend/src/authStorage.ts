import { Capacitor, registerPlugin } from '@capacitor/core';

export interface SecureSessionPlugin {
  getItem(options: { key: string }): Promise<{ value: string | null }>;
  setItem(options: { key: string; value: string }): Promise<{ success: boolean }>;
  removeItem(options: { key: string }): Promise<{ success: boolean }>;
  clear(): Promise<{ success: boolean }>;
}

const SecureSession = registerPlugin<SecureSessionPlugin>('SecureSession');

const SESSION_KEYS = ['kaamsetu_token', 'kaamsetu_user'] as const;

export function isAndroidMobileRuntime(): boolean {
  if (typeof Capacitor !== 'undefined' && typeof Capacitor.isNativePlatform === 'function' && Capacitor.isNativePlatform()) {
    return true;
  }
  const hasOrigin = typeof window !== 'undefined' && window.location?.origin === 'https://localhost';
  const isAndroidEnv = typeof import.meta !== 'undefined' && import.meta.env?.VITE_ANDROID_BUILD === 'true';
  return hasOrigin || isAndroidEnv;
}

export function decodeJwtExpMs(token: string): number | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    if (typeof atob !== 'function') return null;
    const jsonStr = decodeURIComponent(
      Array.from(atob(padded), (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')
    );
    const payload = JSON.parse(jsonStr) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function isJwtExpired(token: string, skewMs = 5000): boolean {
  const expMs = decodeJwtExpMs(token);
  if (expMs === null) return true;
  return expMs <= Date.now() + skewMs;
}

export interface SessionAdapterOptions {
  isMobile?: () => boolean;
  isNative?: () => boolean;
  nativePlugin?: SecureSessionPlugin;
  webStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

function scrubLegacyWebSession(webStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null) {
  if (!webStorage) return;
  try {
    for (const k of SESSION_KEYS) {
      webStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }
}

export function createAuthStorage(options: SessionAdapterOptions = {}) {
  const memory = new Map<string, string>();
  const keyEpochs = new Map<string, number>();
  let globalEpoch = 0;
  let hydratePromise: Promise<void> | null = null;
  let writeChain: Promise<unknown> = Promise.resolve();

  const checkMobile = options.isMobile ?? isAndroidMobileRuntime;
  const checkNative = options.isNative ?? (() => Capacitor.isNativePlatform());
  const plugin = options.nativePlugin ?? SecureSession;
  const getWebStorage = () => {
    if (options.webStorage !== undefined) return options.webStorage;
    return typeof localStorage !== 'undefined' ? localStorage : null;
  };

  if (checkMobile()) {
    scrubLegacyWebSession(getWebStorage());
  }

  const enqueueNative = <T,>(op: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(op, op);
    writeChain = next.catch(() => {});
    return next;
  };

  return {
    async hydrate(): Promise<void> {
      if (!checkMobile()) return;
      scrubLegacyWebSession(getWebStorage());
      if (!checkNative()) return;

      if (!hydratePromise) {
        hydratePromise = (async () => {
          const snapshotEpochs = new Map<string, number>();
          for (const key of SESSION_KEYS) {
            snapshotEpochs.set(key, keyEpochs.get(key) ?? globalEpoch);
          }
          await Promise.all(
            SESSION_KEYS.map(async (key) => {
              try {
                const res = await plugin.getItem({ key });
                const currentEpoch = keyEpochs.get(key) ?? globalEpoch;
                if (currentEpoch !== snapshotEpochs.get(key)) {
                  return;
                }
                if (typeof res?.value === 'string' && res.value.length > 0) {
                  memory.set(key, res.value);
                } else {
                  memory.delete(key);
                }
              } catch {
                // Fail closed if native vault cannot decrypt or is unavailable
                memory.delete(key);
              }
            })
          );
        })();
      }
      await hydratePromise;
    },

    getItem(key: string): string | null {
      if (!checkMobile()) {
        return getWebStorage()?.getItem(key) ?? null;
      }
      return memory.get(key) ?? null;
    },

    setItem(key: string, value: string): Promise<void> {
      if (!checkMobile()) {
        getWebStorage()?.setItem(key, value);
        return Promise.resolve();
      }
      globalEpoch += 1;
      keyEpochs.set(key, globalEpoch);
      memory.set(key, value);
      scrubLegacyWebSession(getWebStorage());
      if (!checkNative()) {
        return Promise.resolve();
      }
      return enqueueNative(() => plugin.setItem({ key, value }).then(() => undefined));
    },

    removeItem(key: string): Promise<void> {
      if (!checkMobile()) {
        getWebStorage()?.removeItem(key);
        return Promise.resolve();
      }
      globalEpoch += 1;
      keyEpochs.set(key, globalEpoch);
      memory.delete(key);
      scrubLegacyWebSession(getWebStorage());
      if (!checkNative()) {
        return Promise.resolve();
      }
      return enqueueNative(() => plugin.removeItem({ key }).then(() => undefined));
    },

    async clearSession(): Promise<void> {
      if (!checkMobile()) {
        scrubLegacyWebSession(getWebStorage());
        return;
      }
      globalEpoch += 1;
      for (const key of SESSION_KEYS) {
        keyEpochs.set(key, globalEpoch);
      }
      memory.clear();
      scrubLegacyWebSession(getWebStorage());
      if (!checkNative()) {
        return;
      }
      await enqueueNative(() => plugin.clear().then(() => undefined).catch(() => undefined));
    },

    async flush(): Promise<void> {
      await writeChain;
    },
  };
}

export const authStorage = createAuthStorage();
