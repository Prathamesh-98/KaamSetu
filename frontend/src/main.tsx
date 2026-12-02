import React from 'react'
import ReactDOM from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthProvider } from './contexts/AuthContext'
import AppRouter from './routes/AppRouter'
import { Toaster } from 'react-hot-toast'
import './i18n'
import './index.css'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,   // 5 minutes
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
})

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <AppRouter />
        <Toaster
          position="top-right"
          containerStyle={
            typeof window !== 'undefined' &&
            (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string } }).Capacitor?.isNativePlatform?.() &&
            (window as unknown as { Capacitor?: { getPlatform?: () => string } }).Capacitor?.getPlatform?.() === 'android'
              ? {
                  top: 'calc(max(var(--app-safe-top, 0px), env(safe-area-inset-top, 0px)) + 12px)',
                  right: 'calc(var(--app-safe-right, 0px) + 12px)',
                  left: 'calc(var(--app-safe-left, 0px) + 12px)',
                }
              : undefined
          }
        />
      </AuthProvider>
    </QueryClientProvider>
  </React.StrictMode>,
)
