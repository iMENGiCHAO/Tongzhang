import { CanActivate, ExecutionContext, Injectable, UnauthorizedException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ERR } from './errors';
import { IS_PUBLIC_KEY, PERM_KEY, SessionUser } from './decorators';
import { TokenBlacklist } from './token-blacklist';
import { UserStateCache } from './user-state';

/**
 * 关键设计:tsx 运行时的 constructor 依赖注入(基于 reflect-metadata)存在不稳定性,
 * 表现为 Guard 构造时拿到的依赖为 undefined。因此 Guard 不使用 NestJS DI,
 * 而是由 main.ts 在 app.listen() 之前调用 attachAuthGuardDeps(jwt, reflector),
 * 把依赖注入到模块级单例,Guard 直接读取这些单例。
 * 这是当前最稳定的写法,请勿改回 constructor 注入。
 */
let _jwt: JwtService | null = null;
let _reflector: Reflector | null = null;

export function attachAuthGuardDeps(jwt: JwtService, reflector: Reflector): void {
  _jwt = jwt;
  _reflector = reflector;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const reflector = _reflector;
    if (!reflector) throw new Error('JwtAuthGuard: 依赖未初始化,请检查 main.ts');
    const jwt = _jwt;
    if (!jwt) throw new Error('JwtAuthGuard: JwtService 未初始化,请检查 main.ts');

    const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<Request & { user?: SessionUser }>();
    const header = req.headers['authorization'] || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new UnauthorizedException({ code: ERR.UNAUTHORIZED, message: '未登录或令牌缺失', data: null });
    try {
      const payload = await jwt.verifyAsync(token);
      // 令牌用途检查:refresh token 不得作为访问凭证
      if ((payload as { typ?: string }).typ !== 'access') {
        throw new Error('wrong token type');
      }
      // 黑名单检查:已主动登出(jti 已被 revoke)的 token 一律拒绝
      const jti = (payload as { jti?: string }).jti;
      if (jti && TokenBlacklist.isRevoked(jti)) {
        throw new Error('token revoked');
      }
      // A8:实时校验用户态(30s 缓存)。禁用用户立即踢下线;
      // 权限和超管身份都用缓存里的最新值覆盖 token 快照。
      // 查库失败必须 fail-closed;用户不存在与查询异常分别返回 401/503。
      const uid = (payload as { uid?: number }).uid;
      if (typeof uid === 'number') {
        let st;
        try {
          st = await UserStateCache.get(uid);
        } catch {
          throw new ServiceUnavailableException('用户状态暂时不可用,请稍后重试');
        }
        if (st === null) {
          throw new UnauthorizedException({ code: ERR.UNAUTHORIZED, message: '账号不存在或已被删除', data: null });
        }
        if (st.status !== 1) {
          throw new UnauthorizedException({ code: ERR.UNAUTHORIZED, message: '账号已被禁用,请联系管理员', data: null });
        }
        (payload as SessionUser).perms = st.perms;
        (payload as SessionUser).isSuper = st.isSuper;
        // 账套成员撤销立即生效:令牌里的 tid 必须仍在当前授权范围内
        const tid = (payload as { tid?: number }).tid;
        if (!st.isSuper && typeof tid === 'number' && !st.tenantIds.includes(tid)) {
          throw new UnauthorizedException({
            code: ERR.UNAUTHORIZED,
            message: '当前账套的访问权限已被撤销,请重新登录',
            data: null,
          });
        }
      }
      req.user = payload as SessionUser;
      return true;
    } catch (e) {
      if (e instanceof UnauthorizedException || e instanceof ServiceUnavailableException) throw e;
      throw new UnauthorizedException({ code: ERR.UNAUTHORIZED, message: '登录已过期,请重新登录', data: null });
    }
  }
}

@Injectable()
export class PermsGuard implements CanActivate {
  canActivate(ctx: ExecutionContext): boolean {
    const reflector = _reflector;
    if (!reflector) throw new Error('PermsGuard: 依赖未初始化,请检查 main.ts');

    const required = reflector.getAllAndOverride<string[] | undefined>(PERM_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (!required || required.length === 0) return true;
    const req = ctx.switchToHttp().getRequest<Request & { user?: SessionUser }>();
    const user = req.user;
    if (!user) throw new UnauthorizedException({ code: ERR.UNAUTHORIZED, message: '未登录', data: null });
    if (user.isSuper) return true;
    const owned = new Set(user.perms || []);
    // any-of 语义:用户拥有任一所需权限即可(对齐前端 hasPerm 的 some 语义)
    const has = required.some((code) => owned.has(code));
    if (!has) {
      throw new ForbiddenException({
        code: ERR.FORBIDDEN,
        message: `无操作权限(需要其中之一:${required.join('/')}),请联系管理员分配角色`,
        data: null,
      });
    }
    return true;
  }
}
