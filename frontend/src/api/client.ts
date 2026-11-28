import { authStorage, isAndroidMobileRuntime } from '../authStorage';
// KaamSetu — Axios API Client
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';

const BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000').replace(/\/+$/, '');

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

export const api = axios.create({
  baseURL: `${BASE_URL}/api`,
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 15000,
});

// ─── Request Interceptor: Attach JWT ─────────────────────────────────────────
api.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    const token = authStorage.getItem('kaamsetu_token');
    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// ─── Response Interceptor: Handle 401 ────────────────────────────────────────
api.interceptors.response.use(
  (response) => response,
  (error: AxiosError) => {
    if (error.response?.status === 401) {
      const reqUrl = error.config?.url || '';
      // Don't redirect if the failed request was the login/register attempt itself
      if (reqUrl && !reqUrl.includes('/auth/login') && !reqUrl.includes('/auth/register')) {
        if (isAndroidMobileRuntime() && unauthorizedHandler) {
          if (!reqUrl.includes('/auth/me')) {
            unauthorizedHandler();
          }
        } else {
          void authStorage.removeItem('kaamsetu_token');
          void authStorage.removeItem('kaamsetu_user');
          window.location.href = '/login';
        }
      }
    }
    return Promise.reject(error);
  }
);

// ─── API Helpers ─────────────────────────────────────────────────────────────

export const extractErrorMessage = (error: unknown): string => {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === 'string') return detail;
    if (Array.isArray(detail)) return detail.map((e: { msg: string }) => e.msg).join(', ');
    return error.message;
  }
  return 'An unexpected error occurred';
};

export default api;
