import { useEffect } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { App } from '@capacitor/app';

export interface NativeSystemInsets {
  top: number;
  bottom: number;
  left: number;
  right: number;
  imeBottom: number;
  imeVisible?: boolean;
  initialized?: boolean;
}

interface SystemInsetsPlugin {
  getInsets(): Promise<NativeSystemInsets>;
}

const SystemInsets = registerPlugin<SystemInsetsPlugin>('SystemInsets');

declare global {
  interface Window {
    __KAAMSETU_INSETS__?: NativeSystemInsets;
  }
}

/**
 * Synchronizes Android WindowInsetsCompat (status bar, display cutout / punch-hole,
 * gesture / 3-button navigation bar, and soft keyboard IME) and fallback browser
 * env(safe-area-inset-*) into CSS custom properties at root document level.
 */
export function useWindowInsets() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const docEl = document.documentElement;
    const isNativeAndroid =
      Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

    let baselineHeight = window.innerHeight;
    let keyboardShowHeight = 0;

    const measureEnvInsetPx = (prop: string): number => {
      const el = document.createElement('div');
      el.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;${prop}`;
      document.body.appendChild(el);
      const computed = window.getComputedStyle(el);
      const val =
        parseFloat(computed.paddingTop || computed.paddingBottom || computed.paddingLeft || computed.paddingRight || '0') ||
        0;
      document.body.removeChild(el);
      return Math.max(0, Math.ceil(val));
    };

    const applySafeInsets = (insets?: Partial<NativeSystemInsets> | null) => {
      const hasNative = Boolean(
        insets &&
          (insets.initialized ||
            (typeof insets.top === 'number' && insets.top > 0) ||
            (typeof insets.bottom === 'number' && insets.bottom > 0))
      );

      if (hasNative && insets) {
        const top = Math.max(0, Math.ceil(insets.top ?? 0));
        const bottom = Math.max(0, Math.ceil(insets.bottom ?? 0));
        const left = Math.max(0, Math.ceil(insets.left ?? 0));
        const right = Math.max(0, Math.ceil(insets.right ?? 0));
        docEl.style.setProperty('--app-safe-top', `${top}px`);
        docEl.style.setProperty('--app-safe-bottom', `${bottom}px`);
        docEl.style.setProperty('--app-safe-left', `${left}px`);
        docEl.style.setProperty('--app-safe-right', `${right}px`);
        return;
      }

      if (!isNativeAndroid) {
        docEl.style.setProperty('--app-safe-top', `${measureEnvInsetPx('padding-top: env(safe-area-inset-top, 0px)')}px`);
        docEl.style.setProperty('--app-safe-bottom', `${measureEnvInsetPx('padding-bottom: env(safe-area-inset-bottom, 0px)')}px`);
        docEl.style.setProperty('--app-safe-left', `${measureEnvInsetPx('padding-left: env(safe-area-inset-left, 0px)')}px`);
        docEl.style.setProperty('--app-safe-right', `${measureEnvInsetPx('padding-right: env(safe-area-inset-right, 0px)')}px`);
      }
    };

    const syncKeyboardState = (reportedKbPx?: number, nativeImeVisible?: boolean) => {
      const currentH = window.innerHeight;
      if (currentH > baselineHeight && keyboardShowHeight === 0 && !nativeImeVisible) {
        baselineHeight = currentH;
      }

      const vv = window.visualViewport;
      const vvShrink = vv ? Math.max(0, Math.round(currentH - vv.height)) : 0;
      const frameShrink = Math.max(0, Math.round(baselineHeight - currentH));
      const webViewResized = frameShrink > 90;
      const reported = Math.max(0, Math.round(reportedKbPx ?? keyboardShowHeight));
      const isOpen = Boolean(nativeImeVisible || webViewResized || vvShrink > 90 || reported > 80);

      docEl.classList.toggle('mobile-keyboard-open', isOpen);

      if (!isOpen) {
        keyboardShowHeight = 0;
        docEl.style.setProperty('--keyboard-height', '0px');
        return;
      }

      // If WebView already resized natively (adjustResize / resizeOnFullScreen),
      // avoid adding duplicate margin-bottom for the keyboard height.
      const extraKeyboardInset = webViewResized ? 0 : Math.max(vvShrink, reported);
      docEl.style.setProperty('--keyboard-height', `${Math.max(0, extraKeyboardInset)}px`);
    };

    const refreshNativeInsets = async () => {
      if (window.__KAAMSETU_INSETS__) {
        applySafeInsets(window.__KAAMSETU_INSETS__);
        if (typeof window.__KAAMSETU_INSETS__.imeBottom === 'number') {
          syncKeyboardState(
            window.__KAAMSETU_INSETS__.imeBottom,
            window.__KAAMSETU_INSETS__.imeVisible
          );
        }
      } else {
        applySafeInsets(null);
      }

      if (!isNativeAndroid) return;
      try {
        const nativeInsets = await SystemInsets.getInsets();
        if (nativeInsets && (nativeInsets.initialized || nativeInsets.top > 0 || nativeInsets.bottom > 0)) {
          window.__KAAMSETU_INSETS__ = nativeInsets;
          applySafeInsets(nativeInsets);
          syncKeyboardState(nativeInsets.imeBottom, nativeInsets.imeVisible);
        }
      } catch {
        // Fallback already handled via window.__KAAMSETU_INSETS__ / env()
      }
    };

    void refreshNativeInsets();

    const onNativeInsetsEvent = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeSystemInsets>).detail;
      if (!detail) return;
      window.__KAAMSETU_INSETS__ = detail;
      applySafeInsets(detail);
      syncKeyboardState(detail.imeBottom, detail.imeVisible);
    };

    const onViewportChange = () => {
      syncKeyboardState();
      void refreshNativeInsets();
    };

    const onFocusIn = (ev: FocusEvent) => {
      const target = ev.target as HTMLElement | null;
      if (!target) return;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        window.setTimeout(() => {
          target.scrollIntoView({ block: 'center', behavior: 'smooth' });
        }, 220);
      }
    };

    window.addEventListener('kaamsetu:insets', onNativeInsetsEvent);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('orientationchange', onViewportChange);
    window.visualViewport?.addEventListener('resize', onViewportChange);
    document.addEventListener('focusin', onFocusIn);

    const handles: Array<{ remove: () => Promise<void> }> = [];
    if (Capacitor.isNativePlatform()) {
      Keyboard.addListener('keyboardWillShow', (info) => {
        keyboardShowHeight = info.keyboardHeight || 0;
        syncKeyboardState(keyboardShowHeight, true);
      })
        .then((h) => handles.push(h))
        .catch(() => {});

      Keyboard.addListener('keyboardDidShow', (info) => {
        keyboardShowHeight = info.keyboardHeight || keyboardShowHeight;
        syncKeyboardState(keyboardShowHeight, true);
      })
        .then((h) => handles.push(h))
        .catch(() => {});

      Keyboard.addListener('keyboardWillHide', () => {
        keyboardShowHeight = 0;
        syncKeyboardState(0, false);
      })
        .then((h) => handles.push(h))
        .catch(() => {});

      Keyboard.addListener('keyboardDidHide', () => {
        keyboardShowHeight = 0;
        syncKeyboardState(0, false);
      })
        .then((h) => handles.push(h))
        .catch(() => {});

      App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) {
          void refreshNativeInsets();
        }
      })
        .then((h) => handles.push(h))
        .catch(() => {});

      App.addListener('resume', () => {
        void refreshNativeInsets();
      })
        .then((h) => handles.push(h))
        .catch(() => {});
    }

    return () => {
      window.removeEventListener('kaamsetu:insets', onNativeInsetsEvent);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('orientationchange', onViewportChange);
      window.visualViewport?.removeEventListener('resize', onViewportChange);
      document.removeEventListener('focusin', onFocusIn);
      handles.forEach((h) => void h.remove());
    };
  }, []);
}
