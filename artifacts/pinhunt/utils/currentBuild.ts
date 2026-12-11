/**
 * The running build's version and over-the-air update, read live from
 * expo-constants and expo-updates. Kept apart from the pure helpers in
 * buildInfo.ts so screens and tests can swap it out.
 */
import Constants from 'expo-constants';
import * as Updates from 'expo-updates';
import { supportSubject } from './buildInfo';

/** "PinHunt support (version 1.0.0, update abc1234)" for the Contact us email (#941). */
export function currentSupportSubject(): string {
  return supportSubject({
    version: Constants.expoConfig?.version ?? '1.0.0',
    updatesEnabled: Updates.isEnabled,
    isEmbeddedLaunch: Updates.isEmbeddedLaunch,
    updateId: Updates.updateId,
  });
}
