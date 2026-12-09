import { useCallback } from 'react';
import { askOnce } from '@/lib/pushNotifications';

/**
 * Call after a message is sent or a trade proposed (#35): the first time on
 * this device, asks whether to allow notifications, then registers. Never
 * at launch; never twice. Doesn't wait and never throws. Reads the session
 * itself, so screens need nothing from AuthContext for it.
 */
export function usePushPrompt(): () => void {
  return useCallback(() => {
    void askOnce();
  }, []);
}
