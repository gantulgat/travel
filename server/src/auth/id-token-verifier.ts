import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { AppError, unauthorized } from '../lib/errors.js';

export type IdentityProvider = 'google' | 'microsoft';

export interface VerifiedIdentity {
  provider: IdentityProvider;
  /** Stable, provider-scoped user identifier. */
  subject: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

export interface IdTokenVerifier {
  verify(provider: IdentityProvider, idToken: string): Promise<VerifiedIdentity>;
}

export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const MICROSOFT_JWKS_URL = 'https://login.microsoftonline.com/common/discovery/v2.0/keys';
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

export interface OidcVerifierOptions {
  googleClientIds: string[];
  microsoftClientId?: string;
  microsoftAllowedTenants: string[];
  /** Overridable for tests; defaults to the providers' published JWKS endpoints. */
  googleJwks?: JWTVerifyGetKey;
  microsoftJwks?: JWTVerifyGetKey;
  clockToleranceSeconds?: number;
}

/**
 * Verifies OpenID Connect ID tokens obtained by the mobile app from Google Sign-In
 * or Microsoft Entra ID (MSAL / AppAuth). Signatures are checked against the
 * provider JWKS; audience must be one of our registered client IDs.
 */
export class OidcIdTokenVerifier implements IdTokenVerifier {
  private readonly googleJwks: JWTVerifyGetKey;
  private readonly microsoftJwks: JWTVerifyGetKey;

  constructor(private readonly options: OidcVerifierOptions) {
    this.googleJwks = options.googleJwks ?? createRemoteJWKSet(new URL(GOOGLE_JWKS_URL));
    this.microsoftJwks = options.microsoftJwks ?? createRemoteJWKSet(new URL(MICROSOFT_JWKS_URL));
  }

  async verify(provider: IdentityProvider, idToken: string): Promise<VerifiedIdentity> {
    return provider === 'google' ? this.verifyGoogle(idToken) : this.verifyMicrosoft(idToken);
  }

  private async verifyGoogle(idToken: string): Promise<VerifiedIdentity> {
    if (this.options.googleClientIds.length === 0) {
      throw new AppError(503, 'provider_not_configured', 'Google sign-in is not configured on this server');
    }
    const payload = await this.verifyJwt(idToken, this.googleJwks, {
      issuer: GOOGLE_ISSUERS,
      audience: this.options.googleClientIds,
    });
    if (!payload.sub) throw unauthorized('Google ID token has no subject');
    return {
      provider: 'google',
      subject: payload.sub,
      email: stringClaim(payload, 'email'),
      emailVerified: payload.email_verified === true || payload.email_verified === 'true',
      name: stringClaim(payload, 'name'),
      picture: stringClaim(payload, 'picture'),
    };
  }

  private async verifyMicrosoft(idToken: string): Promise<VerifiedIdentity> {
    const clientId = this.options.microsoftClientId;
    if (!clientId) {
      throw new AppError(
        503,
        'provider_not_configured',
        'Microsoft sign-in is not configured on this server',
      );
    }
    const payload = await this.verifyJwt(idToken, this.microsoftJwks, { audience: clientId });
    // Multi-tenant apps cannot pin one issuer: the issuer must match the token's own tenant.
    const tenantId = stringClaim(payload, 'tid');
    if (!tenantId || payload.iss !== `https://login.microsoftonline.com/${tenantId}/v2.0`) {
      throw unauthorized('Microsoft ID token has an unexpected issuer');
    }
    const allowed = this.options.microsoftAllowedTenants;
    if (allowed.length > 0 && !allowed.includes(tenantId)) {
      throw unauthorized('Your Microsoft organization is not allowed to sign in');
    }
    const objectId = stringClaim(payload, 'oid') ?? payload.sub;
    if (!objectId) throw unauthorized('Microsoft ID token has no subject');
    const email = stringClaim(payload, 'email') ?? stringClaim(payload, 'preferred_username');
    return {
      provider: 'microsoft',
      subject: `${tenantId}:${objectId}`,
      email: email && email.includes('@') ? email : null,
      // Entra ID does not assert email ownership for every account type, so we never treat it as verified.
      emailVerified: false,
      name: stringClaim(payload, 'name'),
      picture: null,
    };
  }

  private async verifyJwt(
    token: string,
    jwks: JWTVerifyGetKey,
    claims: { issuer?: string[]; audience: string | string[] },
  ): Promise<JWTPayload> {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        ...claims,
        algorithms: ['RS256'],
        clockTolerance: this.options.clockToleranceSeconds ?? 60,
      });
      return payload;
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw unauthorized(`Invalid ID token: ${(error as Error).message}`);
    }
  }
}

function stringClaim(payload: JWTPayload, name: string): string | null {
  const value = payload[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}
