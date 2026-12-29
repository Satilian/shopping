import {
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Injectable,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import * as oidc from 'openid-client';
import { DatabaseService } from './database.service';

const sessionCookie = 'shopping_session';
const flowCookie = 'shopping_oidc';
const sessionAge = 30 * 60;
const refreshAge = 30 * 24 * 60 * 60;

export function cookie(request: FastifyRequest, name: string): string | undefined {
  return request.headers.cookie
    ?.split(/;\s*/)
    .find((value) => value.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

@Injectable()
export class AuthService {
  private client?: oidc.Configuration;

  constructor(private readonly db: DatabaseService) {}

  get origin(): string {
    const url = process.env.PUBLIC_URL;
    if (!url) throw new ServiceUnavailableException('Public URL is not configured');
    return new URL(url).origin;
  }

  async configuration(): Promise<oidc.Configuration> {
    const { OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET } = process.env;
    if (!OIDC_ISSUER || !OIDC_CLIENT_ID || !OIDC_CLIENT_SECRET) {
      throw new ServiceUnavailableException('OIDC is not configured');
    }
    const issuer = new URL(OIDC_ISSUER);
    const allowHttp =
      issuer.protocol === 'http:' &&
      process.env.NODE_ENV !== 'production' &&
      process.env.OIDC_ALLOW_INSECURE_HTTP === 'true';
    this.client ??= await oidc.discovery(
      issuer,
      OIDC_CLIENT_ID,
      OIDC_CLIENT_SECRET,
      undefined,
      allowHttp ? { execute: [oidc.allowInsecureRequests] } : undefined,
    );
    return this.client;
  }

  setCookie(name: string, value: string, age: number): string {
    const secure = this.origin.startsWith('https:') ? '; Secure' : '';
    return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${secure}`;
  }

  assertOrigin(request: FastifyRequest): void {
    if (request.headers.origin !== this.origin) throw new ForbiddenException('Invalid request origin');
  }

  async user(request: FastifyRequest): Promise<{ id: string; name: string }> {
    const token = cookie(request, sessionCookie);
    if (!token) throw new UnauthorizedException();
    const result = await this.db.connection.query<{ id: string; name: string }>(
      `SELECT u.id, u.display_name AS name FROM app_sessions s
       JOIN app_users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
      [hash(token)],
    );
    if (!result.rows[0]) throw new UnauthorizedException();
    return result.rows[0];
  }

  async createSession(claims: oidc.IDToken, reply: FastifyReply): Promise<void> {
    const account = await this.db.connection.query<{ id: string }>(
      `INSERT INTO app_users (issuer, subject, display_name) VALUES ($1, $2, $3)
       ON CONFLICT (issuer, subject) DO UPDATE SET display_name = EXCLUDED.display_name
       RETURNING id`,
      [claims.iss, claims.sub, claims.name ?? claims.preferred_username ?? claims.sub],
    );
    await this.startSessionForUser(account.rows[0].id, reply);
  }

  async endSession(request: FastifyRequest): Promise<void> {
    const token = cookie(request, sessionCookie);
    const refresh = cookie(request, this.refreshCookie);
    if (!token && !refresh) return;
    await this.db.connection.query(
      `DELETE FROM app_sessions
       WHERE token_hash = $1 OR refresh_token_hash = $2 OR previous_refresh_token_hash = $2`,
      [token ? hash(token) : null, refresh ? hash(refresh) : null],
    );
  }

  get refreshCookie(): string {
    return this.origin.startsWith('https:') ? '__Host-shopping_refresh' : 'shopping_refresh';
  }

  private writeSessionCookies(reply: FastifyReply, token: string, refresh: string, remaining: number): void {
    reply.header('Set-Cookie', [
      this.setCookie(sessionCookie, token, Math.min(sessionAge, remaining)),
      this.setCookie(this.refreshCookie, refresh, remaining),
    ]);
  }

  async startSessionForUser(userId: string, reply: FastifyReply): Promise<void> {
    const token = randomBytes(32).toString('base64url');
    const refresh = randomBytes(32).toString('base64url');
    await this.db.connection.query(
      `WITH expired AS (
         DELETE FROM app_sessions WHERE COALESCE(refresh_expires_at, expires_at) <= now()
       )
       INSERT INTO app_sessions (token_hash, user_id, expires_at, refresh_token_hash, refresh_expires_at)
       VALUES ($1, $2, now() + $3 * interval '1 second', $4, now() + $5 * interval '1 second')`,
      [hash(token), userId, sessionAge, hash(refresh), refreshAge],
    );
    this.writeSessionCookies(reply, token, refresh, refreshAge);
  }

  async refreshSession(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const current = cookie(request, this.refreshCookie);
    if (!current) throw new UnauthorizedException();
    const token = randomBytes(32).toString('base64url');
    const refresh = randomBytes(32).toString('base64url');
    const result = await this.db.connection.query<{ remaining: number }>(
      `UPDATE app_sessions
       SET token_hash = $1,
           expires_at = LEAST(refresh_expires_at, now() + $2 * interval '1 second'),
           previous_refresh_token_hash = refresh_token_hash,
           refresh_token_hash = $3
       WHERE refresh_token_hash = $4 AND refresh_expires_at >= now() + interval '1 second'
       RETURNING floor(extract(epoch FROM refresh_expires_at - now()))::integer AS remaining`,
      [hash(token), sessionAge, hash(refresh), hash(current)],
    );
    if (!result.rows[0]) throw new UnauthorizedException();
    this.writeSessionCookies(reply, token, refresh, result.rows[0].remaining);
  }
}

@Controller('api/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Get('login')
  async login(@Query('switch') switchAccount: string | undefined, @Res() reply: FastifyReply): Promise<void> {
    const config = await this.auth.configuration();
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri: new URL('/api/auth/callback', this.auth.origin).href,
      scope: 'openid profile',
      ...(switchAccount === '1' ? { prompt: 'login' } : {}),
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state,
    });
    reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', this.auth.setCookie(flowCookie, `${state}.${verifier}`, 600))
      .redirect(url.href, 302);
  }

  @Get('callback')
  async callback(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    const [state, verifier] = cookie(request, flowCookie)?.split('.') ?? [];
    reply.header('Cache-Control', 'no-store').header('Set-Cookie', this.auth.setCookie(flowCookie, '', 0));
    if (!state || !verifier) throw new UnauthorizedException('Login session expired');
    const config = await this.auth.configuration();
    const url = new URL('/api/auth/callback', this.auth.origin);
    url.search = new URL(request.url, this.auth.origin).search;
    const tokens = await oidc.authorizationCodeGrant(config, url, {
      expectedState: state,
      pkceCodeVerifier: verifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims) throw new UnauthorizedException('Missing identity token');
    await this.auth.createSession(claims, reply);
    reply.redirect('/', 302);
  }

  @Get('session')
  async session(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply) {
    reply.header('Cache-Control', 'no-store');
    if (!process.env.OIDC_ISSUER) return { mode: 'local' };
    return this.auth.user(request);
  }

  @Post('refresh')
  @HttpCode(204)
  async refresh(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {
    reply.header('Cache-Control', 'no-store');
    this.auth.assertOrigin(request);
    await this.auth.refreshSession(request, reply);
  }

  @Post('logout')
  async logout(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    this.auth.assertOrigin(request);
    await this.auth.endSession(request);
    reply
      .header('Cache-Control', 'no-store')
      .header('Set-Cookie', [
        this.auth.setCookie(sessionCookie, '', 0),
        this.auth.setCookie(this.auth.refreshCookie, '', 0),
      ])
      .code(204)
      .send();
  }
}
