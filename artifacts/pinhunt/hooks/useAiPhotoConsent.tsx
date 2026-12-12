/**
 * Gate for any request that sends a photo to OpenAI or Pixian (#501).
 *
 *   const consent = useAiPhotoConsent();
 *   if (!(await consent.ensure())) return;   // nothing is sent
 *   ...
 *   return <>{screen}{consent.sheet}</>;
 *
 * `ensure()` resolves at once when permission is already stored for this
 * user and version; otherwise it shows the sheet and resolves with the
 * collector's answer. "Not now" resolves false and is not remembered.
 *
 * The services named, and the version stored, follow the server's live list
 * (#1174, utils/aiPhotoProviders.ts; full list when it can't be reached).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { AiPhotoConsentSheet } from '@/components/AiPhotoConsentSheet';
import { AI_PHOTO_PROVIDER_IDS, hasAiPhotoConsent, saveAiPhotoConsent, type AiPhotoProviderId } from '@/utils/aiPhotoConsent';
import { loadAiPhotoProviders } from '@/utils/aiPhotoProviders';

export function useAiPhotoConsent() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [visible, setVisible] = useState(false);
  const [providers, setProviders] = useState<AiPhotoProviderId[]>([...AI_PHOTO_PROVIDER_IDS]);
  // The list the open sheet names: what "Allow" agrees to.
  const asked = useRef<AiPhotoProviderId[]>([...AI_PHOTO_PROVIDER_IDS]);
  // Everyone waiting on the sheet: a second request while it is up shares the answer.
  const pending = useRef<((ok: boolean) => void)[]>([]);

  const settle = useCallback((ok: boolean) => {
    setVisible(false);
    const waiting = pending.current;
    pending.current = [];
    waiting.forEach(resolve => resolve(ok));
  }, []);

  // Never leave a caller waiting if the screen goes away mid-question.
  useEffect(() => () => {
    const waiting = pending.current;
    pending.current = [];
    waiting.forEach(resolve => resolve(false));
  }, []);

  const ensure = useCallback(async (): Promise<boolean> => {
    const live = await loadAiPhotoProviders();
    if (await hasAiPhotoConsent(userId, live)) return true;
    return new Promise<boolean>(resolve => {
      pending.current.push(resolve);
      asked.current = live;
      setProviders(live);
      setVisible(true);
    });
  }, [userId]);

  const allow = useCallback(async () => {
    await saveAiPhotoConsent(userId, asked.current);
    settle(true);
  }, [userId, settle]);

  const sheet = <AiPhotoConsentSheet visible={visible} providers={providers} onAllow={allow} onDecline={() => settle(false)} />;

  return { ensure, sheet };
}
