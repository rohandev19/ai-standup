import { JwtService } from '@nestjs/jwt';
import { requestTracker } from './request-tracker';

describe('requestTracker', () => {
  const secret = 'only-for-this-test-only-for-this-test';
  const bearer = (sub: string, key = secret, expiresIn = 900) =>
    `Bearer ${new JwtService().sign({ sub }, { secret: key, expiresIn })}`;
  const track = (authorization?: string) =>
    requestTracker({ ip: '10.0.0.1', headers: { authorization } });
  const original = process.env.JWT_SECRET;

  beforeAll(() => {
    process.env.JWT_SECRET = secret;
  });
  afterAll(() => {
    process.env.JWT_SECRET = original;
  });

  it('counts signed-in users behind one address separately', () => {
    expect(track(bearer('ana'))).toBe('user:ana');
    expect(track(bearer('budi'))).toBe('user:budi');
  });

  it.each([
    ['no token', undefined],
    ['a made-up token', bearer('ana', 'some-other-secret-some-other-secret')],
    ['an expired token', bearer('ana', secret, -10)],
  ])('counts a request with %s by address', (_, authorization) => {
    expect(track(authorization)).toBe('10.0.0.1');
  });
});
