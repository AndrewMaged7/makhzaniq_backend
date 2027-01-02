import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createPublicKey, JsonWebKey } from 'node:crypto';
import { AppError } from '../../common/errors';
import { env } from '../../config/env';

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  /** True only when Google itself owns the mailbox (Gmail or Workspace). */
  authoritative: boolean;
}

const invalid = () => new AppError(401, 'GOOGLE_TOKEN_INVALID', 'Google sign-in failed, try again');

/** Checks an ID token against Google's published keys. Nothing the app says about the user is trusted. */
@Injectable()
export class GoogleVerifier {
  private readonly jwt = new JwtService({});
  private keys = new Map<string, string>();
  private fetchedAt = 0;

  async verify(idToken: string): Promise<GoogleIdentity> {
    if (!env.googleClientIds.length) throw new AppError(503, 'GOOGLE_SIGN_IN_UNAVAILABLE', 'Google sign-in is not configured');
    const header = (this.jwt.decode(idToken, { complete: true }) as { header?: { kid?: string } } | null)?.header;
    if (!header?.kid) throw invalid();
    const key = await this.key(header.kid);
    let claims: any;
    try {
      claims = await this.jwt.verifyAsync(idToken, {
        secret: key, algorithms: ['RS256'], audience: env.googleClientIds as [string, ...string[]],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
      });
    } catch {
      throw invalid();
    }
    if (!claims.sub || !claims.exp || !claims.email || claims.email_verified !== true) throw invalid();
    const email = String(claims.email).trim().toLowerCase();
    return {
      sub: String(claims.sub), email,
      name: String(claims.name || email.split('@')[0]).slice(0, 100),
      authoritative: email.endsWith('@gmail.com') || !!claims.hd,
    };
  }

  /** Google rotates its keys: refetch hourly, or for an unknown key at most once a minute. */
  private async key(kid: string): Promise<string> {
    const age = Date.now() - this.fetchedAt;
    if (age > 3_600_000 || (!this.keys.has(kid) && age > 60_000)) {
      const res = await fetch('https://www.googleapis.com/oauth2/v3/certs', { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new AppError(503, 'GOOGLE_SIGN_IN_UNAVAILABLE', 'Google sign-in is temporarily unavailable');
      const { keys } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
      this.keys = new Map(keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' }).export({ type: 'spki', format: 'pem' }) as string]));
      this.fetchedAt = Date.now();
    }
    const key = this.keys.get(kid);
    if (!key) throw invalid();
    return key;
  }
}
