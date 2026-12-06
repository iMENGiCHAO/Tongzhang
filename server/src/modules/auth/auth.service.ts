import { Injectable, UnauthorizedException, BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { PrismaService } from '../../prisma.service';
import { TokenBlacklist } from '../../common/token-blacklist';
import { resolveJwtExpiresIn, resolveJwtRefreshExpiresIn } from '../../common/jwt-config';
import { LoginThrottle, LOGIN_FAILED_MESSAGE, LOGIN_USER_LOCK_MESSAGE } from '../../common/login-throttle';
import { validatePassword, passwordPolicyMessage } from '../../common/password-policy';

export interface TenantBrief {
  id: number;
  name: string;
  status: number;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  user: { id: number; username: string; realName: string; isSuper: boolean; perms: string[] };
  tenants: TenantBrief[];
  currentTenantId: number | null;
}

/** 解析 '3d'/'12h'/'30m' 或纯秒数字符串为毫秒(默认 3 天) */
export function parseDurationMs(v: string | undefined, fallbackMs: number): number {
  if (!v) return fallbackMs;
  const m = /^(\d+)([dhms]?)$/.exec(v.trim());
  if (!m) return fallbackMs;
  const n = Number(m[1]);
  const unit = m[2] || 's';
  const mul = unit === 'd' ? 86400000 : unit === 'h' ? 3600000 : unit === 'm' ? 60000 : 1000;
  return n * mul;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  private async buildAuth(userId: number, tenantId?: number | null, familyId?: string): Promise<AuthResult> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        userRoles: { include: { role: true } },
        userTenants: { include: { tenant: true }, orderBy: { tenantId: 'asc' } },
      },
    });
    const perms = [...new Set(user.userRoles.flatMap((ur) => ur.role.permissions))];
    const tenants: TenantBrief[] = user.isSuper
      ? await this.prisma.tenant.findMany({ select: { id: true, name: true, status: true }, orderBy: { id: 'asc' } })
      : user.userTenants.map((ut) => ({ id: ut.tenantId, name: ut.tenant.name, status: ut.tenant.status }));
    const tid = tenantId ?? user.userTenants.find((ut) => ut.isDefault)?.tenantId ?? tenants[0]?.id ?? null;

    const jti = randomUUID();
    const refreshJti = randomUUID();
    // A30:refresh 会话入族(rotation 与复用检测的基础);同一次登录链路共用 familyId
    const fam = familyId ?? randomUUID();
    const refreshExpiresIn = resolveJwtRefreshExpiresIn();
    const refreshTtlMs = parseDurationMs(refreshExpiresIn, 3 * 86400000);
    await this.prisma.refreshSession.create({
      data: { userId: user.id, jti: refreshJti, familyId: fam, expAt: new Date(Date.now() + refreshTtlMs) },
    });
    const payload = {
      uid: user.id,
      tid,
      jti,
      username: user.username,
      realName: user.realName,
      isSuper: user.isSuper,
      perms,
    };
    const accessToken = this.jwt.sign(payload, { expiresIn: resolveJwtExpiresIn() });
    const refreshToken = this.jwt.sign({ ...payload, jti: refreshJti }, { expiresIn: refreshExpiresIn });
    return {
      accessToken,
      refreshToken,
      user: { id: user.id, username: user.username, realName: user.realName, isSuper: user.isSuper, perms },
      tenants,
      currentTenantId: tid,
    };
  }

  async login(username: string, password: string, ip = 'unknown'): Promise<AuthResult> {
    // A29:限流键 = IP + 用户名;失败文案统一,不泄露剩余次数/账号存在性
    const now = Date.now();
    const lockedSec = LoginThrottle.checkLocked(ip, username, now);
    if (lockedSec !== null) throw new UnauthorizedException(LOGIN_USER_LOCK_MESSAGE);
    const user = await this.prisma.user.findUnique({ where: { username } });
    if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
      LoginThrottle.recordFailure(ip, username, now);
      throw new UnauthorizedException(LOGIN_FAILED_MESSAGE);
    }
    if (user.status !== 1) throw new UnauthorizedException('账号已被禁用,请联系管理员');
    // 登录成功清零该组合的失败计数
    LoginThrottle.clear(ip, username);
    return this.buildAuth(user.id);
  }

  async refresh(refreshToken: string): Promise<AuthResult> {
    try {
      const payload = await this.jwt.verifyAsync(refreshToken);
      if (!payload?.uid) throw new Error('bad token');
      if (TokenBlacklist.isRevoked(payload.jti)) throw new Error('revoked');
      // 校验用户仍启用
      const u = await this.prisma.user.findUnique({ where: { id: payload.uid }, select: { status: true } });
      if (u?.status !== 1) throw new Error('disabled');
      // A30:一次性轮换——每个 refresh jti 只能用一次
      const session = await this.prisma.refreshSession.findUnique({ where: { jti: payload.jti } });
      if (!session) throw new Error('no-session');
      if (session.revokedAt) {
        // 复用检测:已轮换的令牌再次出现 → 判定泄露,吊销整个令牌族
        const family = await this.prisma.refreshSession.findMany({
          where: { familyId: session.familyId, revokedAt: null },
          select: { id: true, jti: true, expAt: true },
        });
        for (const s of family) {
          this.prisma.refreshSession
            .update({ where: { id: s.id }, data: { revokedAt: new Date() } })
            .catch(() => undefined);
          TokenBlacklist.add(s.jti, s.expAt.getTime());
        }
        throw new Error('reuse-detected');
      }
      // S3:条件原子轮换。并发请求中只有一个能把 revokedAt 从 null 改为时间戳。
      const rotated = await this.prisma.refreshSession.updateMany({
        where: { id: session.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (rotated.count !== 1) {
        // 另一个并发请求已消费本令牌;按复用处理并吊销整个令牌族。
        const family = await this.prisma.refreshSession.findMany({
          where: { familyId: session.familyId, revokedAt: null },
          select: { id: true, jti: true, expAt: true },
        });
        for (const s of family) {
          this.prisma.refreshSession
            .update({ where: { id: s.id }, data: { revokedAt: new Date() } })
            .catch(() => undefined);
          TokenBlacklist.add(s.jti, s.expAt.getTime());
        }
        throw new Error('reuse-detected');
      }
      return this.buildAuth(payload.uid, payload.tid ?? null, session.familyId);
    } catch (e) {
      if (e instanceof UnauthorizedException) throw e;
      throw new UnauthorizedException('刷新令牌无效或已过期');
    }
  }

  async switchTenant(userId: number, tenantId: number): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { userTenants: true },
    });
    if (!user) throw new UnauthorizedException();
    if (!user.isSuper && !user.userTenants.some((ut) => ut.tenantId === tenantId)) {
      throw new BadRequestException('无权访问该账套');
    }
    // 切账套签发新令牌对(新会话族);原 refresh 不受影响(多设备/多页签场景友好)
    return this.buildAuth(userId, tenantId);
  }

  async changePassword(userId: number, oldPassword: string, newPassword: string): Promise<void> {
    // A31:与创建/重置共用同一套密码策略
    const pol = validatePassword(newPassword);
    if (!pol.ok) throw new BadRequestException(passwordPolicyMessage(pol.errors));
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!bcrypt.compareSync(oldPassword, user.passwordHash)) {
      throw new BadRequestException('原密码不正确');
    }
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: bcrypt.hashSync(newPassword, 10) },
    });
  }

  /**
   * 退出登录:从请求中的 access token 提取 jti/exp 并加入黑名单;
   * 从 refresh token 推导 session,校验归属后吊销该用户自己的令牌族。
   */
  async logout(userId: number, accessToken: string, refreshToken?: string): Promise<void> {
    let accessPayload: any;
    try {
      accessPayload = await this.jwt.verifyAsync(accessToken);
    } catch {
      throw new UnauthorizedException('无效的访问令牌');
    }
    if (Number(accessPayload?.uid) !== userId || !accessPayload?.jti || typeof accessPayload.exp !== 'number') {
      throw new UnauthorizedException('无效的访问令牌');
    }
    TokenBlacklist.add(accessPayload.jti, accessPayload.exp * 1000);

    if (!refreshToken) return;

    let refreshPayload: any;
    try {
      refreshPayload = await this.jwt.verifyAsync(refreshToken);
    } catch {
      throw new UnauthorizedException('无效的刷新令牌');
    }
    if (Number(refreshPayload?.uid) !== userId || !refreshPayload?.jti) {
      throw new UnauthorizedException('刷新令牌不属于当前用户');
    }
    if (typeof refreshPayload.exp === 'number') {
      TokenBlacklist.add(refreshPayload.jti, refreshPayload.exp * 1000);
    }

    const session = await this.prisma.refreshSession.findUnique({ where: { jti: refreshPayload.jti } });
    if (!session) return;
    if (session.userId !== userId) {
      throw new UnauthorizedException('刷新令牌不属于当前用户');
    }
    await this.prisma.refreshSession.updateMany({
      where: { familyId: session.familyId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
