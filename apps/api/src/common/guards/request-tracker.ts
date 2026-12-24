import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ExtractJwt } from 'passport-jwt';

const jwt = new JwtService();
const bearerToken = ExtractJwt.fromAuthHeaderAsBearerToken();

/**
 * Whose requests are counted together. Behind the web proxy every visitor has the
 * same address, so signed-in users are counted by id. The token must be one we signed:
 * otherwise a new made-up token on every request would get around the limit.
 */
export function requestTracker(req: Record<string, any>): string {
  const token = bearerToken(req as Request);
  if (token) {
    try {
      const { sub } = jwt.verify<{ sub: string }>(token, {
        secret: process.env.JWT_SECRET,
      });
      return `user:${sub}`;
    } catch {
      // Expired or not ours: counted by address, like any visitor
    }
  }
  return req.ip as string;
}
