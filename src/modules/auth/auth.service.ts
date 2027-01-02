import { avatarUrl } from '../users/avatar';
import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OtpPurpose, User } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { RequestMeta } from '../../common/context';
import { hashPassword, otpCode, otpHash, randomToken, safeEqual, sha256, verifyPassword } from '../../common/crypto';
import { AppError, Errors } from '../../common/errors';
import { RateLimiter } from '../../common/rate-limit';
import { PrismaService, Tx } from '../../database/prisma.service';
import { JobsService } from '../../jobs/jobs.service';
import { AuditService } from '../audit/audit.service';
import { GoogleLoginDto, LoginDto, RegisterDto } from './auth.dto';
import { AuthRepository } from './auth.repository';
import { GoogleIdentity, GoogleVerifier } from './google.verifier';

const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;
const SESSION_DAYS = 30;

const badOtp = () => new AppError(422, 'OTP_INVALID', 'The code is invalid or has expired');

@Injectable()
export class AuthService {
  private readonly dummyHash = hashPassword(randomToken());

  constructor(
    private readonly db: PrismaService,
    private readonly repo: AuthRepository,
    private readonly jobs: JobsService,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimiter,
    private readonly google: GoogleVerifier,
  ) {}

  publicUser(u: User) {
    return {
      id: u.id, name: u.name, email: u.email, phone: u.phone, status: u.status,
      verified: !!u.verifiedAt, avatarUrl: avatarUrl(u), preferences: u.preferences, createdAt: u.createdAt,
    };
  }

  private async sendOtp(
    purpose: OtpPurpose,
    email: string,
    extra: { userId?: string; pendingPasswordHash?: string; pendingName?: string; pendingPhone?: string } = {},
  ) {
    // Caps how often a mailbox can be spammed, and therefore how many guesses an attacker gets.
    await this.limiter.hit(`otp:${purpose}:${email}`, 5, 3600);
    const id = randomUUID();
    const code = otpCode();
    await this.db.$transaction(async (tx) => {
      await this.repo.createChallenge(
        { id, purpose, email, codeHash: otpHash(id, code), expiresAt: new Date(Date.now() + OTP_TTL_MIN * 60_000), ...extra },
        tx,
      );
      await this.jobs.mail({ to: email, subject: 'Your verification code', text: `Your code is ${code}. It expires in ${OTP_TTL_MIN} minutes.` }, tx);
    });
    return { challengeId: id, expiresInSeconds: OTP_TTL_MIN * 60 };
  }

  private async checkOtp(challengeId: string, code: string, purpose: OtpPurpose) {
    const challenge = await this.repo.spendAttempt(challengeId, purpose, OTP_MAX_ATTEMPTS);
    if (!challenge || !safeEqual(challenge.codeHash, otpHash(challengeId, code))) throw badOtp();
    return challenge;
  }

  /** The response never reveals whether the email already has an account. */
  async register(dto: RegisterDto) {
    const passwordHash = await hashPassword(dto.password);
    const existing = await this.repo.findUserByEmail(dto.email);
    if (existing && existing.status !== 'PENDING') {
      // Same budget as the new-account path, so the limit cannot be used to probe which emails exist.
      await this.limiter.hit(`otp:VERIFY_EMAIL:${dto.email}`, 5, 3600);
      await this.jobs.mail({ to: dto.email, subject: 'You already have an account', text: 'Someone tried to register with your email. Sign in or reset your password.' });
      return { challengeId: randomUUID(), expiresInSeconds: OTP_TTL_MIN * 60, verificationRequired: true };
    }
    const user =
      existing ??
      (await this.db.user.create({
        data: { email: dto.email, name: dto.name, phone: dto.phone, passwordHash, termsAcceptedAt: new Date(), termsVersion: dto.termsVersion },
      }));
    // The password travels with the challenge, so a later registrant cannot plant their password on this verification.
    const challenge = await this.sendOtp('VERIFY_EMAIL', dto.email, {
      userId: user.id, pendingPasswordHash: passwordHash, pendingName: dto.name, pendingPhone: dto.phone,
    });
    return { ...challenge, verificationRequired: true };
  }

  /** Re-sends the code for the caller's own registration attempt, never for "the latest" one. */
  async resendVerification(email: string, challengeId: string) {
    await this.limiter.hit(`resend:${email}`, 4, 3600);
    const user = await this.repo.findUserByEmail(email);
    const previous = user?.status === 'PENDING'
      ? await this.db.otpChallenge.findFirst({ where: { id: challengeId, email, purpose: 'VERIFY_EMAIL', consumedAt: null } })
      : null;
    if (!previous) {
      // Same budget as the real path, so limits do not reveal whether the account exists.
      await this.limiter.hit(`otp:VERIFY_EMAIL:${email}`, 5, 3600);
      return { challengeId: randomUUID(), expiresInSeconds: OTP_TTL_MIN * 60 };
    }
    return this.sendOtp('VERIFY_EMAIL', email, {
      userId: user!.id,
      pendingPasswordHash: previous.pendingPasswordHash ?? undefined,
      pendingName: previous.pendingName ?? undefined,
      pendingPhone: previous.pendingPhone ?? undefined,
    });
  }

  async verifyEmail(challengeId: string, code: string, meta: RequestMeta) {
    const c = await this.checkOtp(challengeId, code, 'VERIFY_EMAIL');
    const user = await this.db.$transaction(async (tx) => {
      if (!(await this.repo.consumeChallenge(c.id, tx))) throw badOtp();
      const current = await tx.user.findUnique({ where: { id: c.userId! } });
      if (!current || current.status !== 'PENDING') throw badOtp();
      const updated = await tx.user.update({
        where: { id: current.id },
        data: {
          status: 'ACTIVE', verifiedAt: new Date(),
          passwordHash: c.pendingPasswordHash ?? undefined, name: c.pendingName ?? undefined, phone: c.pendingPhone,
        },
      });
      await this.repo.invalidateChallenges(c.email, 'VERIFY_EMAIL', tx);
      await this.audit.log({ actorUserId: updated.id, action: 'auth.email_verified', entity: 'user', entityId: updated.id }, meta, tx);
      return updated;
    });
    return this.startSession(user, meta);
  }

  async login(dto: LoginDto, meta: RequestMeta) {
    const throttle = `login:${dto.email}:${meta.ip}`;
    await this.limiter.hit(throttle, 5, 900);
    await this.limiter.hit(`login-email:${dto.email}`, 30, 900);
    const user = await this.repo.findUserByEmail(dto.email);
    const ok = await verifyPassword(user?.passwordHash ?? (await this.dummyHash), dto.password);
    if (!user || !ok) {
      await this.audit.log({ actorUserId: user?.id, action: 'auth.login_failed', entity: 'user', entityId: user?.id }, meta);
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password');
    }
    if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
    if (user.status === 'PENDING') throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email first');
    await this.limiter.clear(throttle);
    if (user.isPlatformAdmin) {
      const c = await this.sendOtp('ADMIN_LOGIN', user.email, { userId: user.id });
      return { secondFactorRequired: true, ...c };
    }
    return this.startSession(user, meta);
  }

  /**
   * Signs in, links or creates the account behind a Google ID token. Platform admins are refused, so
   * Google cannot be used to skip their second factor.
   */
  async googleLogin(dto: GoogleLoginDto, meta: RequestMeta) {
    const g = await this.google.verify(dto.idToken);
    const user = (await this.db.user.findUnique({ where: { googleSub: g.sub } })) ?? (await this.linkGoogle(g, dto, meta));
    if (user.isPlatformAdmin) throw new AppError(403, 'GOOGLE_NOT_ALLOWED', 'Sign in with your password');
    if (user.status === 'SUSPENDED') throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account is suspended');
    if (user.status !== 'ACTIVE') throw Errors.unauthenticated();
    return this.startSession(user, meta);
  }

  /** First Google sign-in: matches by email only when Google owns that mailbox. */
  private async linkGoogle(g: GoogleIdentity, dto: GoogleLoginDto, meta: RequestMeta): Promise<User> {
    const existing = await this.repo.findUserByEmail(g.email);
    if (!g.authoritative || existing?.isPlatformAdmin || existing?.googleSub) {
      throw new AppError(403, 'GOOGLE_NOT_ALLOWED', 'Sign in with your email and password');
    }
    if (existing?.status === 'SUSPENDED') return existing;
    const needsTerms = !existing || existing.status === 'PENDING';
    if (needsTerms && !(dto.acceptTerms && dto.termsVersion)) {
      throw new AppError(422, 'TERMS_REQUIRED', 'Accept the terms to create your account');
    }
    // A new or never-verified account gets an unusable password: whoever pre-registered the email cannot sign in.
    const fresh = needsTerms
      ? {
          passwordHash: await hashPassword(randomToken()), name: g.name, status: 'ACTIVE' as const, verifiedAt: new Date(),
          termsAcceptedAt: new Date(), termsVersion: dto.termsVersion,
        }
      : null;
    return this.db.$transaction(async (tx) => {
      const user = existing
        ? await tx.user.update({ where: { id: existing.id }, data: { googleSub: g.sub, ...(fresh ? { ...fresh, phone: null } : {}) } })
        : await tx.user.create({ data: { email: g.email, googleSub: g.sub, ...fresh! } });
      await this.repo.invalidateChallenges(g.email, 'VERIFY_EMAIL', tx);
      await this.audit.log({ actorUserId: user.id, action: 'auth.google_linked', entity: 'user', entityId: user.id }, meta, tx);
      if (existing && !fresh) {
        await this.jobs.mail({ to: g.email, subject: 'Google sign-in was added', text: 'If this was not you, reset your password and contact support.' }, tx);
      }
      return user;
    });
  }

  async adminSecondFactor(challengeId: string, code: string, meta: RequestMeta) {
    const c = await this.checkOtp(challengeId, code, 'ADMIN_LOGIN');
    if (!(await this.db.$transaction((tx) => this.repo.consumeChallenge(c.id, tx)))) throw badOtp();
    const user = await this.repo.findUser(c.userId!);
    if (user.status !== 'ACTIVE' || !user.isPlatformAdmin) throw Errors.unauthenticated();
    return this.startSession(user, meta);
  }

  private async issueTokens(userId: string, sessionId: string, tx: Tx) {
    const refreshToken = randomToken();
    await tx.refreshToken.create({ data: { sessionId, tokenHash: sha256(refreshToken) } });
    return { accessToken: await this.jwt.signAsync({ sub: userId, sid: sessionId }), refreshToken, tokenType: 'Bearer', expiresInSeconds: 900 };
  }

  private async startSession(user: User, meta: RequestMeta) {
    return this.db.$transaction(async (tx) => {
      const session = await tx.session.create({
        data: { userId: user.id, ip: meta.ip, userAgent: meta.userAgent, expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) },
      });
      await this.audit.log({ actorUserId: user.id, action: 'auth.login', entity: 'session', entityId: session.id }, meta, tx);
      const memberships = await tx.membership.findMany({
        where: { userId: user.id, status: 'ACTIVE', organization: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
        select: { organizationId: true, organization: { select: { name: true, status: true } }, role: { select: { name: true, key: true } } },
      });
      return { ...(await this.issueTokens(user.id, session.id, tx)), user: this.publicUser(user), memberships };
    });
  }

  /** Rotation with reuse detection: replaying a spent refresh token kills the whole session. */
  async refresh(refreshToken: string) {
    const token = await this.db.refreshToken.findUnique({ where: { tokenHash: sha256(refreshToken) }, include: { session: { include: { user: true } } } });
    if (!token) throw Errors.unauthenticated();
    const { session } = token;
    if (session.revokedAt || session.expiresAt < new Date() || session.user.status !== 'ACTIVE') throw Errors.unauthenticated();
    const result = await this.db.$transaction(async (tx) => {
      const spent = await tx.refreshToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
      return spent.count ? this.issueTokens(session.userId, session.id, tx) : null;
    });
    if (!result) {
      await this.db.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
      await this.audit.log({ actorUserId: session.userId, action: 'auth.refresh_reuse_detected', entity: 'session', entityId: session.id });
      throw Errors.unauthenticated();
    }
    return result;
  }

  async logout(sessionId: string) {
    await this.db.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
    return { loggedOut: true };
  }

  async logoutAll(userId: string) {
    await this.repo.revokeSessions(userId);
    return { loggedOut: true };
  }

  async forgotPassword(email: string) {
    await this.limiter.hit(`forgot:${email}`, 5, 3600);
    const user = await this.repo.findUserByEmail(email);
    const challenge = user?.status === 'ACTIVE'
      ? await this.sendOtp('RESET_PASSWORD', email, { userId: user.id })
      : { challengeId: randomUUID(), expiresInSeconds: OTP_TTL_MIN * 60 };
    return { ...challenge, notice: 'If the account exists, a code has been sent' };
  }

  async resetPassword(challengeId: string, code: string, newPassword: string, meta: RequestMeta) {
    const c = await this.checkOtp(challengeId, code, 'RESET_PASSWORD');
    const passwordHash = await hashPassword(newPassword);
    await this.db.$transaction(async (tx) => {
      if (!(await this.repo.consumeChallenge(c.id, tx))) throw badOtp();
      await tx.user.update({ where: { id: c.userId! }, data: { passwordHash } });
      await this.repo.invalidateChallenges(c.email, 'RESET_PASSWORD', tx);
      await this.repo.revokeSessions(c.userId!, undefined, tx);
      await this.audit.log({ actorUserId: c.userId, action: 'auth.password_reset', entity: 'user', entityId: c.userId! }, meta, tx);
    });
    return { passwordUpdated: true };
  }

  async confirmPassword(userId: string, password: string) {
    await this.limiter.hit(`reauth:${userId}`, 10, 900);
    const user = await this.repo.findUser(userId);
    if (!(await verifyPassword(user.passwordHash, password))) throw Errors.invalid('WRONG_PASSWORD', 'The current password is incorrect');
    return user;
  }

  async changePassword(userId: string, sessionId: string, current: string, next: string, meta: RequestMeta) {
    const user = await this.confirmPassword(userId, current);
    const passwordHash = await hashPassword(next);
    await this.db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordHash } });
      await this.repo.revokeSessions(userId, sessionId, tx);
      await this.audit.log({ actorUserId: userId, action: 'auth.password_changed', entity: 'user', entityId: userId }, meta, tx);
      await this.jobs.mail({ to: user.email, subject: 'Your password was changed', text: 'If this was not you, reset your password now.' }, tx);
    });
    return { passwordUpdated: true };
  }

  async requestEmailChange(userId: string, newEmail: string, password: string) {
    await this.confirmPassword(userId, password);
    if (await this.repo.findUserByEmail(newEmail)) return { challengeId: randomUUID(), expiresInSeconds: OTP_TTL_MIN * 60 };
    return this.sendOtp('CHANGE_EMAIL', newEmail, { userId });
  }

  async confirmEmailChange(userId: string, sessionId: string, challengeId: string, code: string, meta: RequestMeta) {
    const c = await this.checkOtp(challengeId, code, 'CHANGE_EMAIL');
    if (c.userId !== userId) throw badOtp();
    await this.db.$transaction(async (tx) => {
      if (!(await this.repo.consumeChallenge(c.id, tx))) throw badOtp();
      const before = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      await tx.user.update({ where: { id: userId }, data: { email: c.email } });
      await this.repo.revokeSessions(userId, sessionId, tx);
      await this.audit.log({ actorUserId: userId, action: 'auth.email_changed', entity: 'user', entityId: userId }, meta, tx);
      await this.jobs.mail({ to: before.email, subject: 'Your sign-in email was changed', text: 'If this was not you, contact support.' }, tx);
    });
    return this.publicUser(await this.repo.findUser(userId));
  }
}
