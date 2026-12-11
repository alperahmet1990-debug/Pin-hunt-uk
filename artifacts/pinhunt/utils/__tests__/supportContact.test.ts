import { SUPPORT_EMAIL } from '@/constants/appConfig';
import { COMPANY } from '@/utils/legal';
import { supportSubject } from '@/utils/buildInfo';

describe('Contact us (#941)', () => {
  it('uses the legal pages\' contact email, so there is one address to set', () => {
    expect(SUPPORT_EMAIL).toBe(COMPANY.contactEmail);
  });

  it('puts the app version in the subject, and the update when one is running', () => {
    const base = { version: '1.0.0', updatesEnabled: true, isEmbeddedLaunch: false, updateId: '0a1b2c3d-4e5f-6789-abcd-ef0123456789' };
    expect(supportSubject(base)).toBe('PinHunt support (version 1.0.0, update 0a1b2c3)');
    expect(supportSubject({ ...base, isEmbeddedLaunch: true })).toBe('PinHunt support (version 1.0.0)');
    expect(supportSubject({ ...base, updatesEnabled: false })).toBe('PinHunt support (version 1.0.0)');
    expect(supportSubject({ ...base, updateId: null })).toBe('PinHunt support (version 1.0.0)');
  });
});
