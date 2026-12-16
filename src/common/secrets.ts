import type { ConfigService } from '@nestjs/config';

const PLACEHOLDERS = /^(|change_me.*|changeme|secret|your[-_].*)$/i;
const DEV_FALLBACK = 'dev-only-insecure-secret-do-not-use-in-production';

/**
 * A signing secret from the environment. In production a missing, short or
 * placeholder value stops the server at boot (instead of silently signing
 * tokens with a guessable key); in development a fixed dev key is used.
 */
export function requireSecret(
  config: ConfigService,
  name: string,
  fallbackName?: string,
): string {
  const value =
    config.get<string>(name)?.trim() ||
    (fallbackName ? config.get<string>(fallbackName)?.trim() : '') ||
    '';
  const production = config.get<string>('NODE_ENV') === 'production';
  if (PLACEHOLDERS.test(value) || value.length < 32) {
    if (production) {
      throw new Error(
        `${name}${fallbackName ? ` (or ${fallbackName})` : ''} must be set to a random value of at least 32 characters in production. ` +
          `Generate one with: openssl rand -base64 48`,
      );
    }
    return value && !PLACEHOLDERS.test(value) ? value : DEV_FALLBACK;
  }
  return value;
}
