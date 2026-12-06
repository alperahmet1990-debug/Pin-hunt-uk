/**
 * ProfileContext — manages the authenticated user's profile.
 *
 * Loads the profile on sign-in, exposes profile operations to screens.
 * Screens must never call Supabase directly — use this context.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  confirmMyAge,
  confirmMyAgeFromSignup,
  createSupabaseUserRepository,
  getMyAgeStatus,
  SIGNUP_AGE_METADATA_KEY,
  type AgeConfirmationClient,
  type AgeStatus,
  type IUserPinRepository,
  type ListSharing,
  type Profile,
  type PublicProfile,
  type SearchCollectorsInput,
  type UpdateProfileInput,
} from '@workspace/pin-repository';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { setFormatMarket } from '@/utils/format';
import { DEMO_LIST_SHARING, DEMO_PROFILE, demoAgeStatus, isDemoMode } from '@/lib/demoMode';
import { useAuth } from '@/context/AuthContext';
import { ageGateFor, needsUsernameFor } from '@/utils/profileState';
import { STARTUP_TIMEOUT_MS, TimeoutError, withTimeout } from '@/lib/withTimeout';

// ─── Context shape ────────────────────────────────────────────────────────────

interface ProfileContextValue {
  profile: Profile | null;
  loading: boolean;
  /**
   * The profile didn't arrive within STARTUP_TIMEOUT_MS (#892). The app shows
   * that it can't reach PinHunt; refreshProfile() tries again, and a late
   * answer still counts.
   */
  loadTimedOut: boolean;
  /** True when signed in but username has not yet been set. */
  needsUsername: boolean;
  /** Signed in, and the account hasn't confirmed its age yet (LP-8). */
  needsAgeConfirmation: boolean;
  /** The account is under 18 (said so, or closed by a moderator). Only the not-eligible screen. */
  ageDeclined: boolean;
  /** Send a date of birth (YYYY-MM-DD) to the server. Nothing is kept on the device. */
  confirmAge(birthDate: string): Promise<'confirmed' | 'declined'>;
  refreshProfile(): Promise<void>;
  updateMyProfile(input: UpdateProfileInput): Promise<Profile>;
  /** Public list page settings (#147); null when not available yet. */
  getListSharing(): Promise<ListSharing | null>;
  setListSharing(sharing: Partial<ListSharing>): Promise<void>;
  getPublicProfile(username: string): Promise<PublicProfile | null>;
  searchCollectors(input: SearchCollectorsInput): Promise<PublicProfile[]>;
  checkUsernameAvailable(username: string): Promise<boolean>;
}

const ProfileContext = createContext<ProfileContextValue | null>(null);

// ─── Provider ─────────────────────────────────────────────────────────────────

/**
 * Set the home market for dates and money before the profile that carries it
 * is stored. An effect would run only after screens had rendered with the
 * old market, and React Compiler keeps those first results (formatted dates,
 * prices) until their inputs change, so a US collector would keep seeing UK
 * formats. Called from async callbacks, never during render.
 */
function applyMarket(profile: Profile | null) {
  setFormatMarket(profile?.homeMarket ?? 'UK');
}

export function ProfileProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadedUserId, setLoadedUserId] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTimedOut, setLoadTimedOut] = useState(false);
  const [ageStatus, setAgeStatus] = useState<AgeStatus | null>(null);
  const profileRequestId = useRef(0);

  const userRepo: IUserPinRepository | null = useMemo(() => {
    if (!isSupabaseConfigured) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return createSupabaseUserRepository(supabase as any);
  }, []);

  const userId = session?.user?.id ?? null;
  // Register put this in the sign-up metadata after checking the date on the device.
  const signedUpAsAdult = session?.user?.user_metadata?.[SIGNUP_AGE_METADATA_KEY] === true;
  const ageClient = supabase as unknown as AgeConfirmationClient;

  const loadProfile = useCallback(async (id: string) => {
    if (!userRepo) {
      // Screenshot harness only: mock-mode profile (see lib/demoMode).
      if (isDemoMode) {
        applyMarket(DEMO_PROFILE);
        setProfile(DEMO_PROFILE);
        setAgeStatus(demoAgeStatus());
        setLoadedUserId(id);
        setLoading(false);
      }
      return;
    }
    const requestId = ++profileRequestId.current;
    setLoading(true);
    setLoadedUserId(null);
    setLoadTimedOut(false);
    const isCurrent = () => profileRequestId.current === requestId;
    const request = Promise.all([userRepo.getMyProfile(id), loadAgeStatus()]);
    const apply = ([p, age]: [Profile | null, AgeStatus | null]) => {
      applyMarket(p);
      setProfile(p);
      setAgeStatus(age);
      setLoadFailed(false);
    };
    try {
      const result = await withTimeout(request, STARTUP_TIMEOUT_MS);
      if (isCurrent()) apply(result);
    } catch (err) {
      if (err instanceof TimeoutError) {
        // Not "failed" yet: keep the profile unknown (loadFailed stops a
        // redirect to complete-profile) and show the can't-reach screen. A
        // late answer for this request still applies.
        if (isCurrent()) {
          setLoadFailed(true);
          setLoadTimedOut(true);
        }
        request.then(
          (result) => {
            if (!isCurrent()) return;
            apply(result);
            setLoadTimedOut(false);
          },
          () => {},
        );
        return;
      }
      console.error('[ProfileContext] loadProfile error:', err);
      if (isCurrent()) {
        applyMarket(null);
        setProfile(null);
        setAgeStatus(null);
        setLoadFailed(true);
      }
    } finally {
      if (isCurrent()) {
        setLoadedUserId(id);
        setLoading(false);
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userRepo, signedUpAsAdult]);

  // The account's age status. An account that signed up through the new
  // Register screen is confirmed here, on its first sign-in on any device.
  // A failed check returns null: it moves nobody (see ageGateFor).
  async function loadAgeStatus(): Promise<AgeStatus | null> {
    try {
      const status = await getMyAgeStatus(ageClient);
      if (status === 'unconfirmed' && signedUpAsAdult) {
        return await confirmMyAgeFromSignup(ageClient);
      }
      return status;
    } catch (err) {
      console.warn('[ProfileContext] age status unavailable:', (err as Error)?.message);
      return null;
    }
  }

  useEffect(() => {
    if (!userId) {
      // Invalidate an in-flight request so a previous user's profile cannot
      // be written back after sign-out or an account switch.
      profileRequestId.current += 1;
      applyMarket(null);
      setProfile(null);
      setAgeStatus(null);
      setLoadedUserId(null);
      setLoading(false);
      return;
    }
    loadProfile(userId);
  }, [userId, loadProfile]);

  const refreshProfile = useCallback(async () => {
    if (userId) await loadProfile(userId);
  }, [userId, loadProfile]);

  // Dates, money and default price currency follow the home market (HM-03, HM-04).
  // applyMarket sets it before the profile reaches screens; this keeps it in step otherwise.
  useEffect(() => {
    setFormatMarket(profile?.homeMarket ?? 'UK');
  }, [profile?.homeMarket]);

  const updateMyProfile = useCallback(async (input: UpdateProfileInput): Promise<Profile> => {
    if (!userId || !userRepo) throw new Error('Not signed in');
    const updated = await userRepo.updateMyProfile(userId, input);
    applyMarket(updated);
    setProfile(updated);
    return updated;
  }, [userId, userRepo]);

  const getListSharing = useCallback(async (): Promise<ListSharing | null> => {
    // Screenshot harness only (see lib/demoMode).
    if (!userRepo && isDemoMode) return DEMO_LIST_SHARING;
    if (!userId || !userRepo?.getListSharing) return null;
    return userRepo.getListSharing(userId);
  }, [userId, userRepo]);

  const setListSharing = useCallback(async (sharing: Partial<ListSharing>): Promise<void> => {
    if (!userRepo && isDemoMode) return;
    if (!userId || !userRepo?.setListSharing) throw new Error('Not signed in');
    await userRepo.setListSharing(userId, sharing);
  }, [userId, userRepo]);

  const getPublicProfile = useCallback(async (username: string): Promise<PublicProfile | null> => {
    if (!userRepo) return null;
    return userRepo.getPublicProfile(username);
  }, [userRepo]);

  const searchCollectors = useCallback(async (input: SearchCollectorsInput): Promise<PublicProfile[]> => {
    if (!userRepo) return [];
    return userRepo.searchCollectors(input);
  }, [userRepo]);

  const confirmAge = useCallback(async (birthDate: string): Promise<'confirmed' | 'declined'> => {
    if (!userId) throw new Error('Not signed in');
    if (isDemoMode) {
      setAgeStatus('confirmed');
      return 'confirmed';
    }
    const result = await confirmMyAge(ageClient, birthDate);
    setAgeStatus(result);
    return result;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const checkUsernameAvailable = useCallback(async (username: string): Promise<boolean> => {
    if (!userRepo) return false;
    return userRepo.checkUsernameAvailable(username, userId ?? undefined);
  }, [userRepo, userId]);

  // A session update renders before the effect above starts loading its
  // profile. Treat that small window as loading rather than briefly deciding
  // the new user needs to complete their profile.
  const profileIsCurrent = userId !== null && loadedUserId === userId;
  const effectiveLoading = loading || (userId !== null && !profileIsCurrent);
  const needsUsername = needsUsernameFor({
    hasSession: session !== null,
    profileLoaded: profileIsCurrent && !loading,
    loadFailed,
    username: profile?.username,
  });
  const { needsAgeConfirmation, ageDeclined } = ageGateFor({
    hasSession: session !== null,
    ageStatus: profileIsCurrent && !loading ? ageStatus : null,
  });

  return (
    <ProfileContext.Provider
      value={{
        profile,
        loading: effectiveLoading,
        loadTimedOut: loadTimedOut && profileIsCurrent,
        needsUsername,
        needsAgeConfirmation,
        ageDeclined,
        confirmAge,
        refreshProfile,
        updateMyProfile,
        getListSharing,
        setListSharing,
        getPublicProfile,
        searchCollectors,
        checkUsernameAvailable,
      }}
    >
      {children}
    </ProfileContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useProfile(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error('useProfile must be used inside <ProfileProvider>');
  return ctx;
}
