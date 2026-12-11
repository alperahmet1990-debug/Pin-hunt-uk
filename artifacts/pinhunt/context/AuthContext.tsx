/**
 * AuthContext — wraps Supabase Auth for the Expo app.
 *
 * Provides: session, user, loading, signIn, signUp, signOut.
 *
 * On sign-up Supabase automatically fires the handle_new_user trigger,
 * which creates a profiles row. No extra round-trip is needed here.
 *
 * Do NOT import SUPABASE_SERVICE_ROLE_KEY here.
 * This file is bundled into the mobile app and must only use the anon key.
 */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { DEMO_SESSION, demoStartsSignedOut, isDemoMode } from '@/lib/demoMode';
import * as Linking from 'expo-linking';
import { parseConfirmLink, parseRecoveryLink } from '@/utils/recoveryLink';
import { SIGNUP_AGE_METADATA_KEY } from '@workspace/pin-repository';
import { STARTUP_TIMEOUT_MS, withTimeout } from '@/lib/withTimeout';
import { clearAllCatalogueRecents } from '@/utils/recentSearches';
import { forgetDevice } from '@/lib/pushNotifications';
import { clearWallPhotoUrlCache } from '@/utils/communityPhoto';

/** How long sign-out waits for on-device recents to be cleared (#1017). */
export const SIGN_OUT_CLEAR_TIMEOUT_MS = 2_000;

// Shown to the user when they attempt auth without Supabase configured.
const NOT_CONFIGURED =
  'Supabase is not set up yet. Add EXPO_PUBLIC_SUPABASE_URL and ' +
  'EXPO_PUBLIC_SUPABASE_ANON_KEY to Replit Secrets, then restart the app.';

function safeAuthError(
  error: unknown,
  fallback: string,
): string {
  const message =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? error.message
        : '';
  const normalized = message.toLowerCase();

  if (normalized.includes('invalid login credentials')) {
    return 'Incorrect email or password.';
  }
  if (normalized.includes('email not confirmed')) {
    return 'Please confirm your email before signing in.';
  }
  if (normalized.includes('user already registered')) {
    return 'An account with this email already exists.';
  }
  if (normalized.includes('password should be at least')) {
    return 'Your password must be at least 6 characters.';
  }
  if (normalized.includes('rate limit') || normalized.includes('too many requests')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }

  // Never show raw HTTP responses, JSON payloads, headers, cookies, or proxy
  // errors in the UI. These can be very long and may contain sensitive data.
  return fallback;
}

// Native: the app's deep link. Web (the contributor website, #398): back to
// this site's /reset, where the recovery tokens are read from the URL below
// and AuthGuard sends the user to update-password. Each site's /reset must be
// in Supabase Auth's redirect allow list (docs/release/CONTRIBUTOR-WEB.md).
export const PASSWORD_RESET_REDIRECT =
  Platform.OS === 'web' && typeof window !== 'undefined' ? `${window.location.origin}/reset` : 'pinhunt://reset';
// Where the sign-up confirmation email sends the user (same native/web split
// as above). Must be in Supabase Auth's redirect allow list, or Supabase falls
// back to the dashboard Site URL and the link goes nowhere on a phone.
export const SIGNUP_CONFIRM_REDIRECT =
  Platform.OS === 'web' && typeof window !== 'undefined' ? `${window.location.origin}/confirm` : 'pinhunt://confirm';
const PASSWORD_RESET_RETRY = 'Unable to send the reset email right now. Please try again shortly.';

/**
 * Sends a password-reset email. An unknown address is reported as success so
 * the UI can show one neutral confirmation (no account enumeration). Any other
 * failure maps to a fixed retry message — raw Supabase errors never reach the UI.
 */
export async function sendPasswordReset(email: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) return { error: NOT_CONFIGURED };
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: PASSWORD_RESET_REDIRECT,
    });
    if (!error) return { error: null };
    const message = (error.message ?? '').toLowerCase();
    if (message.includes('not found') || message.includes('user does not exist')) {
      return { error: null };
    }
    return { error: safeAuthError(error, PASSWORD_RESET_RETRY) };
  } catch (err) {
    return { error: safeAuthError(err, PASSWORD_RESET_RETRY) };
  }
}

const PASSWORD_UPDATE_RETRY = 'Unable to update your password right now. Please try again shortly.';

/**
 * Sets a new password for the current (recovery) session. Failures map to
 * fixed messages — the password and raw Supabase errors are never surfaced or logged.
 */
export async function updatePassword(password: string): Promise<{ error: string | null }> {
  if (!isSupabaseConfigured) return { error: NOT_CONFIGURED };
  try {
    const { error } = await supabase.auth.updateUser({ password });
    return { error: error ? safeAuthError(error, PASSWORD_UPDATE_RETRY) : null };
  } catch (err) {
    return { error: safeAuthError(err, PASSWORD_UPDATE_RETRY) };
  }
}

// ─── Context shape ────────────────────────────────────────────────────────────
interface AuthContextValue {
  session: Session | null;
  user: User | null;
  loading: boolean;
  /**
   * The stored session couldn't be checked at start-up: Supabase didn't
   * answer within STARTUP_TIMEOUT_MS, or the check failed (#892). `loading`
   * stays true; a late answer still ends it.
   */
  startupFailed: boolean;
  /** Check the stored session again after `startupFailed`. */
  retryStartup(): void;
  /** True while a password-recovery session is active and the password is not yet updated. */
  isRecovery: boolean;
  signIn(email: string, password: string): Promise<{ error: string | null }>;
  /**
   * `ageConfirmed`: Register checked the date of birth on the device (LP-8).
   * Only that flag goes into the sign-up metadata, never the date, so the
   * check survives confirming the email on another device.
   */
  signUp(
    email: string,
    password: string,
    options?: { displayName?: string; ageConfirmed?: boolean },
  ): Promise<{ error: string | null; needsEmailConfirmation: boolean }>;
  signOut(): Promise<void>;
  requestPasswordReset(email: string): Promise<{ error: string | null }>;
  updatePassword(password: string): Promise<{ error: string | null }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

// ─── Provider ─────────────────────────────────────────────────────────────────
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [isRecovery, setIsRecovery] = useState(false);
  const [startupFailed, setStartupFailed] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Hydrate the session from AsyncStorage. This can wait on Supabase (an
  // expired token is refreshed first), so it gets a time limit. A late
  // answer still counts: it ends the wait, or replaces the error screen.
  const checkSession = useCallback(() => {
    setStartupFailed(false);
    setLoading(true);
    const check = supabase.auth.getSession();
    check
      .then(({ data }) => {
        if (!mounted.current) return;
        setSession(data.session);
        setStartupFailed(false);
        setLoading(false);
      })
      .catch(() => {});
    withTimeout(check, STARTUP_TIMEOUT_MS).catch(() => {
      if (mounted.current) setStartupFailed(true);
    });
  }, []);

  useEffect(() => {
    // Skip Supabase calls entirely when not configured — avoids the
    // "invalid path in request URL" fetch error on unconfigured builds.
    if (!isSupabaseConfigured) {
      // Screenshot harness only: a mock signed-in session (see lib/demoMode).
      if (isDemoMode && !demoStartsSignedOut()) setSession(DEMO_SESSION);
      setLoading(false);
      return;
    }

    checkSession();

    // Subscribe to auth state changes (login, logout, token refresh)
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, newSession) => {
      setSession(newSession);
      if (event === 'PASSWORD_RECOVERY') setIsRecovery(true);
      else if (event === 'USER_UPDATED' || event === 'SIGNED_OUT') setIsRecovery(false);
      // #1030: a session can end without signOut() (expired or revoked refresh
      // token, signed out elsewhere). Clear recents then too, in the background.
      // Signed wall-photo URLs belong to this account too.
      if (event === 'SIGNED_OUT') {
        void clearAllCatalogueRecents();
        clearWallPhotoUrlCache();
      }
    });

    // Password-reset deep link: establish the recovery session from the URL.
    // The flag is set before the session so AuthGuard never sees a normal one.
    const handleUrl = async (url: string | null) => {
      const confirm = parseConfirmLink(url);
      if (confirm) {
        // Email is already confirmed server-side; a failure here just leaves
        // the user on the login screen to sign in normally.
        try {
          if (confirm.kind === 'tokens') {
            await supabase.auth.setSession({
              access_token: confirm.accessToken,
              refresh_token: confirm.refreshToken,
            });
          } else {
            await supabase.auth.exchangeCodeForSession(confirm.code);
          }
        } catch {
          // Ignore — see above.
        }
        return;
      }
      const link = parseRecoveryLink(url);
      if (!link) return;
      try {
        setIsRecovery(true);
        const { error } =
          link.kind === 'tokens'
            ? await supabase.auth.setSession({
                access_token: link.accessToken,
                refresh_token: link.refreshToken,
              })
            : await supabase.auth.exchangeCodeForSession(link.code);
        if (error) setIsRecovery(false);
      } catch {
        setIsRecovery(false);
      }
    };
    Linking.getInitialURL().then(handleUrl).catch(() => {});
    const linkSub = Linking.addEventListener('url', ({ url }) => {
      handleUrl(url);
    });

    return () => {
      subscription.unsubscribe();
      linkSub.remove();
    };
  }, [checkSession]);

  const signIn = async (email: string, password: string) => {
    if (!isSupabaseConfigured) return { error: NOT_CONFIGURED };
    try {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      return {
        error: error
          ? safeAuthError(error, 'Unable to sign in right now. Please try again shortly.')
          : null,
      };
    } catch (err) {
      return {
        error: safeAuthError(err, 'Unable to sign in right now. Please try again shortly.'),
      };
    }
  };

  const signUp = async (email: string, password: string, options?: { displayName?: string; ageConfirmed?: boolean }) => {
    if (!isSupabaseConfigured) return { error: NOT_CONFIGURED, needsEmailConfirmation: false };
    try {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: SIGNUP_CONFIRM_REDIRECT,
          // Blank, not the email: display_name is public. The username is chosen next.
          data: {
            display_name: options?.displayName?.trim() ?? '',
            ...(options?.ageConfirmed ? { [SIGNUP_AGE_METADATA_KEY]: true } : {}),
          },
        },
      });
      if (error) {
        return {
          error: safeAuthError(error, 'Unable to create your account right now. Please try again shortly.'),
          needsEmailConfirmation: false,
        };
      }
      // session is null when Supabase requires email confirmation before login.
      // session is set immediately when "Confirm email" is disabled in the dashboard.
      const needsEmailConfirmation = !data.session;
      return { error: null, needsEmailConfirmation };
    } catch (err) {
      return {
        error: safeAuthError(err, 'Unable to create your account right now. Please try again shortly.'),
        needsEmailConfirmation: false,
      };
    }
  };

  const signOut = async () => {
    // #1017: recent catalogue searches stay on the device otherwise. Bounded,
    // so storage that never answers can't hold up signing out.
    // #35: and this device stops getting the account's pushes, while the
    // session (and its token) still exists. Both together, one time limit.
    await Promise.all([
      withTimeout(clearAllCatalogueRecents(), SIGN_OUT_CLEAR_TIMEOUT_MS).catch(() => {}),
      withTimeout(forgetDevice(session?.access_token), SIGN_OUT_CLEAR_TIMEOUT_MS).catch(() => {}),
    ]);
    if (!isSupabaseConfigured) return;
    try {
      await supabase.auth.signOut();
    } catch {
      // Ignore sign-out errors — session is cleared locally regardless
    }
  };

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        loading,
        startupFailed,
        retryStartup: checkSession,
        isRecovery,
        signIn,
        signUp,
        signOut,
        requestPasswordReset: sendPasswordReset,
        updatePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

// ─── Hook ──────────────────────────────────────────────────────────────────────
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}

/**
 * The signed-in user's id, or undefined (signed out, or no AuthProvider).
 * For on-device data kept per account, e.g. recent searches.
 */
export function useSignedInUserId(): string | undefined {
  return useContext(AuthContext)?.user?.id ?? undefined;
}
