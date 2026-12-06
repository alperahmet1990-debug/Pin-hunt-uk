/**
 * Demo-mode photo contributions for My Submissions (#920). Mock data only:
 * used by the screenshot harness, never by a build that talks to Supabase.
 * One of each state: waiting, approved, not used (with the admin's reason).
 */
import type { MyPhotoContribution } from '@/hooks/useMyPhotoContributions';

export const DEMO_PHOTO_CONTRIBUTIONS: MyPhotoContribution[] = [
  { id: 'demo-photo-1', pinhuntId: 'dp-004', pinTitle: 'Tinker Bell Sparkle Trail', status: 'pending', createdAt: '2026-12-06T10:15:00Z' },
  { id: 'demo-photo-2', pinhuntId: 'dp-001', pinTitle: 'Mickey Classic Silhouette', status: 'approved', createdAt: '2026-12-04T18:40:00Z', reviewedAt: '2026-12-05T09:00:00Z' },
  {
    id: 'demo-photo-3', pinhuntId: 'dp-007', pinTitle: 'Haunted Mansion Hitchhikers', status: 'rejected',
    reason: 'Too blurry to read the backstamp. A sharper photo in daylight would be great.',
    createdAt: '2026-12-03T12:00:00Z', reviewedAt: '2026-12-04T08:30:00Z',
  },
];
