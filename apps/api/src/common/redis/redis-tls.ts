/**
 * TLS settings for the configured Redis, or undefined for a plain connection.
 * A host name without a dot ("localhost", docker-compose's "redis") only exists
 * on a private network and has no certificate.
 */
export function redisTls(): { rejectUnauthorized: false } | undefined {
  const url = process.env.REDIS_URL || process.env.REDIS_TLS_URL;
  const host = process.env.REDIS_HOST || 'localhost';
  const useTls = url
    ? url.startsWith('rediss://') || url.includes('upstash')
    : host.includes('.') && host !== '127.0.0.1';
  return useTls ? { rejectUnauthorized: false } : undefined;
}
