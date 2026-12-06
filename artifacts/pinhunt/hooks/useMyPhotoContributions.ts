/**
 * useMyPhotoContributions(refreshKey): the photos this collector sent for
 * catalogue pins, and what happened to each (#920): waiting for review,
 * approved (now the pin's photo), or not used with the admin's reason.
 *
 * Reads through the repository (getMyContributedImages; RLS lets a
 * contributor read their own pin_images rows, migration 038) and signs
 * thumbnails from their own folder of the private pin-contributed-images
 * bucket. An admin's board-scan crops are not contributions and are left
 * out. Demo mode (screenshots) uses mock rows. Bump refreshKey to reload.
 */
import { useEffect, useState } from 'react';
import type { ContributedImageStatus } from '@workspace/pin-repository';
import { supabase } from '@/lib/supabase';
import { isDemoMode } from '@/lib/demoMode';
import { useMarketplace } from '@/hooks/useMarketplace';

export interface MyPhotoContribution {
  id: string;
  /** The pin's public id, for the link to it. */
  pinhuntId?: string;
  pinTitle?: string;
  status: ContributedImageStatus;
  /** The admin's reason, for a photo that wasn't used. */
  reason?: string;
  createdAt: string;
  reviewedAt?: string;
  thumbUrl?: string;
}

/** Board crops an admin made aren't the admin's own contributions. */
const NOT_CONTRIBUTIONS = new Set(['pinhunt_board_scan']);
/** The newest photos only; older ones stay on the server. */
export const MAX_PHOTOS_SHOWN = 50;
const THUMB_TTL_SECONDS = 3600;

export interface MyPhotoContributionsState {
  photos: MyPhotoContribution[];
  loading: boolean;
  error: boolean;
}

export function useMyPhotoContributions(refreshKey = 0): MyPhotoContributionsState {
  const { repo, userId } = useMarketplace();
  const [state, setState] = useState<MyPhotoContributionsState>({ photos: [], loading: true, error: false });

  useEffect(() => {
    let cancelled = false;
    if (isDemoMode && !repo) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { DEMO_PHOTO_CONTRIBUTIONS } = require('@/mock-data/photoContributions') as typeof import('@/mock-data/photoContributions');
      setState({ photos: DEMO_PHOTO_CONTRIBUTIONS, loading: false, error: false });
      return;
    }
    if (!repo || !userId) { setState({ photos: [], loading: false, error: false }); return; }
    setState(s => ({ ...s, loading: s.photos.length === 0 }));
    (async () => {
      try {
        const rows = (await repo.getMyContributedImages(userId))
          .filter(r => !r.source || !NOT_CONTRIBUTIONS.has(r.source))
          .slice(0, MAX_PHOTOS_SHOWN);
        const paths = rows.map(r => r.storagePath).filter(Boolean);
        const signed: Record<string, string> = {};
        if (paths.length) {
          const { data } = await supabase.storage.from('pin-contributed-images').createSignedUrls(paths, THUMB_TTL_SECONDS);
          for (const d of data ?? []) if (d.path && d.signedUrl) signed[d.path] = d.signedUrl;
        }
        if (cancelled) return;
        setState({
          loading: false,
          error: false,
          photos: rows.map(r => ({
            id: r.id,
            pinhuntId: r.pinhuntId,
            pinTitle: r.pinTitle,
            status: r.status,
            reason: r.status === 'rejected' ? r.reviewerNotes?.trim() || undefined : undefined,
            createdAt: r.createdAt,
            reviewedAt: r.reviewedAt,
            thumbUrl: signed[r.storagePath],
          })),
        });
      } catch {
        if (!cancelled) setState(s => ({ ...s, loading: false, error: true }));
      }
    })();
    return () => { cancelled = true; };
  }, [repo, userId, refreshKey]);

  return state;
}
