import { sharedListUrl } from '../sharedListLink';

// #147: the link a collector shares for their public ISO / For Trade page.
describe('sharedListUrl', () => {
  it('points at /u/<username>/<list> on the API server, outside /api', () => {
    expect(sharedListUrl('PinFan', 'trade', 'https://api.example.com/api')).toBe('https://api.example.com/u/pinfan/trade');
    expect(sharedListUrl('pin.fan_1', 'iso', 'https://api.example.com/api/')).toBe('https://api.example.com/u/pin.fan_1/iso');
    expect(sharedListUrl('pinfan', 'iso', 'http://localhost:8080')).toBe('http://localhost:8080/u/pinfan/iso');
  });
});
