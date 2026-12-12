// ⚠️ 必须最先执行:在 PrismaService 等模块构造函数运行前加载 .env,
// 否则 .env 里的 DATABASE_URL / DB_POOL_SIZE 读不到,连接池配置静默失效。
import './env-bootstrap';
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { AppModule } from './app.module';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { attachAuthGuardDeps } from './common/guards';
import { attachOpLogDeps } from './common/interceptors';
import { PrismaService } from './prisma.service';
import { resolveJwtRuntimeConfig, resolveJwtSecret } from './common/jwt-config';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error', 'warn', 'log'] });

  // A29:仅信任一层反向代理。Express 会据此从代理链右侧选择可信地址并写入 req.ip。
  app.set('trust proxy', 1);

  // 生产硬化:JWT 密钥强度校验(与 app.module 同一份逻辑,避免两处实现漂移)
  // 生产环境密钥不合规 → 抛错拒绝启动;非生产 → 改用一次性随机密钥
  resolveJwtSecret();
  resolveJwtRuntimeConfig();

  // 关键:绕过 tsx 运行时的 constructor 依赖注入失效问题,
  // 在 app.listen() 之前显式把 JwtService / Reflector / PrismaService
  // 注入到 Guard / Interceptor 的模块级单例。
  // 详见 common/guards.ts 顶部说明。
  attachAuthGuardDeps(
    app.get(JwtService, { strict: false }),
    app.get(Reflector, { strict: false }),
  );
  attachOpLogDeps(
    app.get(PrismaService, { strict: false }),
    app.get(Reflector, { strict: false }),
  );

  // 令牌黑名单:启动时从数据库加载未过期吊销记录(重启后已注销 token 仍失效)
  const { TokenBlacklist } = await import('./common/token-blacklist');
  await TokenBlacklist.init(app.get(PrismaService, { strict: false }));

  // A8:用户态缓存(禁用用户 30s 内踢下线;管理员操作后 invalidate 立即生效)
  const { UserStateCache } = await import('./common/user-state');
  UserStateCache.init(app.get(PrismaService, { strict: false }));

  // A30:清理已过期的刷新会话(表会随每次轮换新增记录),并按小时定期清理
  const { pruneRefreshSessions } = await import('./common/refresh-session');
  const prismaForPrune = app.get(PrismaService, { strict: false });
  await pruneRefreshSessions(prismaForPrune);
  const pruneTimer = setInterval(() => {
    void pruneRefreshSessions(prismaForPrune);
  }, 60 * 60 * 1000);
  pruneTimer.unref?.();

  // 结构化访问日志:一行 JSON(method/path/status/耗时;>1s 标 slow;health 静默)
  const { metrics } = await import('./common/metrics');
  app.use((req: any, res: any, next: any) => {
    if (req.url?.includes('/api/v1/health')) return next();
    metrics.requestsTotal += 1;
    metrics.inFlight += 1;
    const t0 = Date.now();
    res.on('finish', () => {
      metrics.inFlight -= 1;
      const ms = Date.now() - t0;
      if (ms > 1000) metrics.requestsSlow += 1;
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          t: new Date().toISOString(),
          m: req.method,
          p: req.originalUrl || req.url,
          s: res.statusCode,
          ms,
          ...(ms > 1000 ? { slow: 1 } : {}),
        }),
      );
    });
    next();
  });

  app.setGlobalPrefix('api/v1');
  // CORS:默认仅同源(开发态由 Vite 代理 /api,无跨域);需要跨域时用 CORS_ORIGIN 显式放开
  const corsOrigin = (process.env.CORS_ORIGIN ?? '').trim();
  app.enableCors(
    corsOrigin
      ? { origin: corsOrigin.split(',').map((s) => s.trim()), credentials: true }
      : { origin: false },
  );
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      stopAtFirstError: true,
      exceptionFactory: (errors) => {
        const messages = errors.map((e) => Object.values(e.constraints ?? {}).join(',')).filter(Boolean);
        return new BadRequestException(messages.join(';') || '参数校验失败');
      },
    }),
  );
  const port = Number(process.env.PORT || 3000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`[FM-Server] 财务管理系统后端已启动: http://127.0.0.1:${port}/api/v1`);
}

void bootstrap();
