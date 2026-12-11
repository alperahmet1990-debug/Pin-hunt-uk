import { pinImageUriForSize } from '@/utils/pinImage';

// #40: which copy of a catalogue photo each on-screen size loads.
const BASE = 'https://project.example/storage/v1/object/public/pin-catalogue/';

describe('pinImageUriForSize', () => {
  it('picks 256 px up to 100 pt, 512 px up to 200 pt, the photo above', () => {
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, 24)).toBe(`${BASE}thumbs/256/uuid/bulk-a.jpg`);
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, 100)).toBe(`${BASE}thumbs/256/uuid/bulk-a.jpg`);
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, 101)).toBe(`${BASE}thumbs/512/uuid/bulk-a.jpg`);
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, 172)).toBe(`${BASE}thumbs/512/uuid/bulk-a.jpg`);
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, 201)).toBe(`${BASE}uuid/bulk-a.jpg`);
  });

  it('keeps the ?v= of a replaced photo', () => {
    expect(pinImageUriForSize(`${BASE}pins/PHUK-1/front.jpg?v=17`, 48)).toBe(`${BASE}thumbs/256/pins/PHUK-1/front.jpg?v=17`);
  });

  it('leaves anything else as it is', () => {
    expect(pinImageUriForSize(`${BASE}uuid/bulk-a.jpg`, undefined)).toBe(`${BASE}uuid/bulk-a.jpg`);
    expect(pinImageUriForSize(`${BASE}thumbs/256/uuid/bulk-a.jpg`, 48)).toBe(`${BASE}thumbs/256/uuid/bulk-a.jpg`);
    expect(pinImageUriForSize('https://i.ebayimg.com/images/g/x/s-l1600.jpg', 48)).toBe('https://i.ebayimg.com/images/g/x/s-l1600.jpg');
    expect(pinImageUriForSize('https://project.example/storage/v1/object/public/pin-submissions/a.jpg', 48))
      .toBe('https://project.example/storage/v1/object/public/pin-submissions/a.jpg');
  });
});
