import { useAuth } from '@/context/AuthContext';
import { useProfile } from '@/context/ProfileContext';

export type StartupState =
  | { status: 'loading' }
  | { status: 'unreachable'; retry: () => void }
  | { status: 'ready' };

/**
 * Where start-up stands for AuthGuard (#892): still checking the session and
 * profile, unable to reach PinHunt (with a way to try again), or ready to
 * route. The session check comes first: the profile depends on it.
 */
export function useStartupState(): StartupState {
  const { loading: authLoading, startupFailed, retryStartup } = useAuth();
  const { loading: profileLoading, loadTimedOut, refreshProfile } = useProfile();

  if (startupFailed) return { status: 'unreachable', retry: retryStartup };
  if (authLoading) return { status: 'loading' };
  if (loadTimedOut) return { status: 'unreachable', retry: () => void refreshProfile() };
  if (profileLoading) return { status: 'loading' };
  return { status: 'ready' };
}
