import { Body, Controller, HttpCode, NotFoundException, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { AuthService, cookie } from './auth.controller';
import { DatabaseService } from './database.service';

const challengeAge = 300;

@Controller('api/auth/passkeys')
export class PasskeysController {
  constructor(
    private readonly auth: AuthService,
    private readonly db: DatabaseService,
  ) {}

  @Post('register/options')
  async registrationOptions(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { expectedRPID: rpID } = this.context(request, reply);
    const user = await this.auth.user(request);
    const credentials = await this.db.connection.query<{ id: string }>(
      'SELECT id FROM app_passkeys WHERE user_id = $1',
      [user.id],
    );
    const options = await generateRegistrationOptions({
      rpName: 'Список покупок',
      rpID,
      userID: Buffer.from(user.id),
      userName: user.name,
      excludeCredentials: credentials.rows,
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required',
      },
    });
    await this.storeChallenge(reply, options.challenge, user.id);
    return options;
  }

  @Post('register')
  @HttpCode(204)
  async register(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() response: RegistrationResponseJSON,
  ): Promise<void> {
    const context = this.context(request, reply);
    const user = await this.auth.user(request);
    const expectedChallenge = await this.consumeChallenge(request, user.id);
    const result = await verifyRegistrationResponse({
      response,
      ...context,
      expectedChallenge,
      requireUserVerification: true,
    }).catch((cause: unknown) => {
      throw new UnauthorizedException('Invalid passkey registration', { cause });
    });
    if (!result.verified) throw new UnauthorizedException('Invalid passkey registration');
    const { id, publicKey, counter } = result.registrationInfo.credential;
    await this.db.connection.query(
      'INSERT INTO app_passkeys (id, user_id, public_key, counter) VALUES ($1, $2, $3, $4)',
      [id, user.id, Buffer.from(publicKey), counter],
    );
  }

  @Post('login/options')
  async loginOptions(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    const { expectedRPID: rpID } = this.context(request, reply);
    const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
    await this.storeChallenge(reply, options.challenge, null);
    return options;
  }

  @Post('login')
  @HttpCode(204)
  async login(
    @Req() request: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() response: AuthenticationResponseJSON,
  ): Promise<void> {
    const context = this.context(request, reply);
    if (typeof response?.id !== 'string') throw new UnauthorizedException('Invalid passkey');
    const expectedChallenge = await this.consumeChallenge(request, null);
    const result = await this.db.connection.query<{ user_id: string; public_key: Buffer; counter: string }>(
      `SELECT p.user_id, p.public_key, p.counter FROM app_passkeys p
       JOIN app_users u ON u.id = p.user_id WHERE p.id = $1 AND u.issuer = $2`,
      [response.id, process.env.OIDC_ISSUER],
    );
    const passkey = result.rows[0];
    if (!passkey || response.response?.userHandle !== Buffer.from(passkey.user_id).toString('base64url')) {
      throw new UnauthorizedException('Invalid passkey');
    }
    const verification = await verifyAuthenticationResponse({
      response,
      ...context,
      expectedChallenge,
      requireUserVerification: true,
      credential: { id: response.id, publicKey: new Uint8Array(passkey.public_key), counter: Number(passkey.counter) },
    }).catch((cause: unknown) => {
      throw new UnauthorizedException('Invalid passkey', { cause });
    });
    if (!verification.verified) throw new UnauthorizedException('Invalid passkey');
    const updated = await this.db.connection.query(
      'UPDATE app_passkeys SET counter = $1 WHERE id = $2 AND counter = $3',
      [verification.authenticationInfo.newCounter, response.id, passkey.counter],
    );
    if (!updated.rowCount) throw new UnauthorizedException('Passkey changed during login');
    await this.auth.startSessionForUser(passkey.user_id, reply);
  }

  private context(request: FastifyRequest, reply: FastifyReply) {
    if (!process.env.OIDC_ISSUER) throw new NotFoundException();
    reply.header('Cache-Control', 'no-store');
    this.auth.assertOrigin(request);
    const expectedOrigin = this.auth.origin;
    return { expectedOrigin, expectedRPID: new URL(expectedOrigin).hostname };
  }

  private challengeCookie(userId: string | null): string {
    const prefix = this.auth.origin.startsWith('https:') ? '__Host-' : '';
    return `${prefix}shopping_passkey_${userId === null ? 'login' : 'register'}`;
  }

  private async storeChallenge(reply: FastifyReply, challenge: string, userId: string | null): Promise<void> {
    await this.db.connection.query(
      `WITH expired AS (DELETE FROM app_passkey_challenges WHERE expires_at <= now())
       INSERT INTO app_passkey_challenges (challenge, user_id, expires_at)
       VALUES ($1, $2, now() + $3 * interval '1 second')`,
      [challenge, userId, challengeAge],
    );
    reply.header('Set-Cookie', this.auth.setCookie(this.challengeCookie(userId), challenge, challengeAge));
  }

  private async consumeChallenge(request: FastifyRequest, userId: string | null): Promise<string> {
    const challenge = cookie(request, this.challengeCookie(userId));
    if (!challenge) throw new UnauthorizedException('Passkey challenge expired');
    const result = await this.db.connection.query(
      `DELETE FROM app_passkey_challenges
       WHERE challenge = $1 AND user_id IS NOT DISTINCT FROM $2::uuid AND expires_at > now()`,
      [challenge, userId],
    );
    if (!result.rowCount) throw new UnauthorizedException('Passkey challenge expired');
    return challenge;
  }
}
