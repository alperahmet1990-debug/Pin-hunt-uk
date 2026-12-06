import { contactSubject, feedbackMailtoUrl, SUPPORT_EMAIL } from '@/constants/appConfig';
import { COMPANY } from '@/utils/legal';

// #941: Contact us uses the legal pages' address, with the version in the subject.

describe('Contact us', () => {
  it('uses the contact email from the legal pages, not a second constant', () => {
    expect(SUPPORT_EMAIL).toBe(COMPANY.contactEmail);
  });

  it('puts the version, and the update when there is one, in the subject', () => {
    expect(contactSubject({ version: '1.0.3' })).toBe('PinHunt support · v1.0.3');
    expect(contactSubject({ version: '1.0.3', updateId: 'b0b88ac8-0fb2-4b64-a0fc-98a732105c14' }))
      .toBe('PinHunt support · v1.0.3 · update b0b88ac8');
  });

  it('builds a mail draft, or nothing while the address is empty', () => {
    expect(feedbackMailtoUrl('help@example.com', contactSubject({ version: '1.0.3' })))
      .toBe('mailto:help@example.com?subject=PinHunt%20support%20%C2%B7%20v1.0.3');
    expect(feedbackMailtoUrl('', 'x')).toBeNull();
  });
});
