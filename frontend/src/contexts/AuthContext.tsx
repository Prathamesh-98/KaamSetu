import { authStorage, isAndroidMobileRuntime, isJwtExpired } from '../authStorage';
// KaamSetu — Auth Context
import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import type { User, AuthToken } from '../types';
import { authApi } from '../api/services';
import { setUnauthorizedHandler } from '../api/client';

interface AuthContextType {
  user: User | null;
  token: string | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (tokenData: AuthToken) => void;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

const TOKEN_KEY = 'kaamsetu_token';
const USER_KEY = 'kaamsetu_user';
const STARTUP_ME_TIMEOUT_MS = 4500;

function isAuthRejection(err: unknown): boolean {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    return status === 401 || status === 403 || status === 404;
  }
  return false;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const queryClient = useQueryClient();
  const needsRevalidationRef = useRef(false);
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const clearAuthState = useCallback(async () => {
    setToken(null);
    setUser(null);
    tokenRef.current = null;
    needsRevalidationRef.current = false;
    await authStorage.clearSession();
    queryClient.clear();
  }, [queryClient]);

  const logout = useCallback(() => {
    void clearAuthState();
  }, [clearAuthState]);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [logout]);

  // Restore encrypted Keystore / web session on app start and validate expiry & revocation
  useEffect(() => {
    let cancelled = false;

    const restoreSession = async () => {
      try {
        await authStorage.hydrate();
        if (cancelled) return;

        const storedToken = authStorage.getItem(TOKEN_KEY);
        const storedUser = authStorage.getItem(USER_KEY);

        if (!storedToken || !storedUser || isJwtExpired(storedToken)) {
          await clearAuthState();
          return;
        }

        let parsedUser: User;
        try {
          parsedUser = JSON.parse(storedUser) as User;
        } catch {
          await clearAuthState();
          return;
        }

        setToken(storedToken);
        setUser(parsedUser);
        tokenRef.current = storedToken;

        const validatePromise = authApi
          .me()
          .then((freshUser) => {
            if (cancelled) return;
            needsRevalidationRef.current = false;
            setUser(freshUser);
            void authStorage.setItem(USER_KEY, JSON.stringify(freshUser));
          })
          .catch(async (err) => {
            if (cancelled) return;
            if (isAuthRejection(err)) {
              await clearAuthState();
            } else {
              // Offline or Render cold start: keep non-expired encrypted session and revalidate on connectivity
              needsRevalidationRef.current = true;
            }
          });

        if (isAndroidMobileRuntime()) {
          // Bound startup splash wait if backend cold-starts while still rejecting invalid auth
          await Promise.race([
            validatePromise,
            new Promise<void>((resolve) => setTimeout(resolve, STARTUP_ME_TIMEOUT_MS)),
          ]);
        } else {
          await validatePromise;
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, [clearAuthState]);

  // Enforce expiry & deferred revocation check on resume / reconnect
  useEffect(() => {
    if (!isAndroidMobileRuntime()) return;

    const verifyActiveSession = async () => {
      const currentToken = tokenRef.current || authStorage.getItem(TOKEN_KEY);
      if (!currentToken) return;
      if (isJwtExpired(currentToken)) {
        await clearAuthState();
        return;
      }
      if (!needsRevalidationRef.current) return;
      try {
        const freshUser = await authApi.me();
        needsRevalidationRef.current = false;
        setUser(freshUser);
        void authStorage.setItem(USER_KEY, JSON.stringify(freshUser));
      } catch (err) {
        if (isAuthRejection(err)) {
          await clearAuthState();
        }
      }
    };

    const onOnline = () => {
      void verifyActiveSession();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void verifyActiveSession();
      }
    };

    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVis);

    let removeCapListener: (() => void) | undefined;
    if (Capacitor.isNativePlatform()) {
      App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void verifyActiveSession();
        }
      })
        .then((handle) => {
          removeCapListener = () => handle.remove();
        })
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVis);
      removeCapListener?.();
    };
  }, [clearAuthState]);

  const login = useCallback((tokenData: AuthToken) => {
    setToken(tokenData.access_token);
    setUser(tokenData.user);
    tokenRef.current = tokenData.access_token;
    needsRevalidationRef.current = false;
    void authStorage.setItem(TOKEN_KEY, tokenData.access_token);
    void authStorage.setItem(USER_KEY, JSON.stringify(tokenData.user));
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const freshUser = await authApi.me();
      setUser(freshUser);
      void authStorage.setItem(USER_KEY, JSON.stringify(freshUser));
    } catch (err) {
      if (isAuthRejection(err)) {
        await clearAuthState();
      }
    }
  }, [clearAuthState]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        isAuthenticated: !!user && !!token,
        login,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
