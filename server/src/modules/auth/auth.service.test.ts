import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { TokenBlacklist } from '../../common/token-blacklist';

type StoredSession = {
  id: number;
  userId: number;
  jti: string;
  familyId: string;
  expAt: Date;
  revokedAt: Date | null;
};

/**
 * S3 回归夹具:模拟数据库条件更新的原子语义。
 * 两次 refresh 必须先同时读到未吊销的旧 session,随后只有一次 updateMany 能命中。
 */
function makeConcurrentRefreshHarness() {
  const sessions: StoredSession[] = [
    {
      id: 1,
      userId: 7,
      jti: 'old-refresh-jti',
      familyId: 'family-1',
      expAt: new Date(Date.now() + 60_000),
      revokedAt: null,
    },
  ];
  const creates: StoredSession[] = [];
  let sessionReads = 0;
  let releaseReads!: () => void;
  const bothReadersArrived = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });

  const prisma = {
    user: {
      findUnique: async ({ select }: any) => (select ? { status: 1 } : null),
      findUniqueOrThrow: async () => ({
        id: 7,
        username: 'alice',
        realName: 'Alice',
        isSuper: false,
        userRoles: [],
        userTenants: [],
      }),
    },
    tenant: {
      findMany: async () => [],
    },
    refreshSession: {
      findUnique: async ({ where }: any) => {
        const session = sessions.find((item) => item.jti === where.jti);
        if (session?.jti === 'old-refresh-jti') {
          sessionReads += 1;
          if (sessionReads === 2) releaseReads();
          await bothReadersArrived;
        }
        return session ? { ...session } : null;
      },
      findMany: async ({ where }: any) =>
        sessions
          .filter(
            (item) =>
              item.familyId === where.familyId &&
              (where.revokedAt === null ? item.revokedAt === null : true),
          )
          .map((item) => ({ ...item })),
      update: async ({ where, data }: any) => {
        const session = sessions.find((item) => item.id === where.id);
        if (session) session.revokedAt = data.revokedAt;
        return session ? { ...session } : null;
      },
      updateMany: async ({ where, data }: any) => {
        const session = sessions.find((item) => item.id === where.id);
        if (!session) return { count: 0 };
        if (where.revokedAt === null && session.revokedAt !== null) return { count: 0 };
        session.revokedAt = data.revokedAt;
        return { count: 1 };
      },
      create: async ({ data }: any) => {
        const session: StoredSession = {
          id: sessions.length + 1,
          userId: data.userId,
          jti: data.jti,
          familyId: data.familyId,
          expAt: data.expAt,
          revokedAt: null,
        };
        sessions.push(session);
        creates.push({ ...session });
        return { ...session };
      },
    },
  };

  const jwt = {
    verifyAsync: async () => ({ uid: 7, tid: 3, jti: 'old-refresh-jti', typ: 'refresh' }),
    sign: async (payload: any) => JSON.stringify(payload),
  };

  return {
    service: new AuthService(prisma as any, jwt as any),
    sessions,
    creates,
  };
}

test('S3:同一 refresh token 并发刷新两次,只有一个后继成功', async () => {
  const { service, creates } = makeConcurrentRefreshHarness();

  const results = await Promise.allSettled([
    service.refresh('old-refresh-token'),
    service.refresh('old-refresh-token'),
  ]);

  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  const rejected = results.filter((result) => result.status === 'rejected');
  assert.equal(fulfilled.length, 1, '并发刷新只能成功一个请求');
  assert.equal(rejected.length, 1, '另一个并发请求必须失败');
  assert.equal(creates.length, 1, '同一旧 refresh token 只能创建一个后继 session');
});

test('令牌用途:access token 不能用于刷新', async () => {
  const prisma = {
    user: { findUnique: async () => ({ status: 1 }) },
    refreshSession: {
      findUnique: async () => ({ id: 1, userId: 7, jti: 'access-jti', familyId: 'f', expAt: new Date(Date.now() + 60000), revokedAt: null }),
      updateMany: async () => ({ count: 1 }),
      findMany: async () => [],
      update: async () => ({}),
    },
  };
  const jwt = { verifyAsync: async () => ({ uid: 7, tid: 3, jti: 'access-jti', typ: 'access' }), sign: async (p: any) => JSON.stringify(p) };
  const service = new AuthService(prisma as any, jwt as any);
  await assert.rejects(() => service.refresh('access-token'), /刷新令牌无效或已过期/, '访问令牌不得用于刷新');
});

type LogoutSession = StoredSession & { userId: number };

function makeLogoutHarness(sessionUserId = 7) {
  const sessions: LogoutSession[] = [
    {
      id: 11,
      userId: sessionUserId,
      jti: 'refresh-jti',
      familyId: 'family-1',
      expAt: new Date(Date.now() + 60_000),
      revokedAt: null,
    },
  ];
  const familyUpdates: any[] = [];
  const prisma = {
    refreshSession: {
      findUnique: async ({ where }: any) => {
        const session = sessions.find((item) => item.jti === where.jti);
        return session ? { ...session } : null;
      },
      findMany: async ({ where }: any) =>
        sessions
          .filter(
            (item) =>
              item.familyId === where.familyId &&
              (where.userId === undefined || item.userId === where.userId) &&
              (where.revokedAt === null ? item.revokedAt === null : true),
          )
          .map((item) => ({ ...item })),
      updateMany: async ({ where, data }: any) => {
        familyUpdates.push({ where, data });
        let count = 0;
        for (const session of sessions) {
          if (
            session.familyId === where.familyId &&
            (where.userId === undefined || session.userId === where.userId) &&
            (where.revokedAt === null ? session.revokedAt === null : true)
          ) {
            session.revokedAt = data.revokedAt;
            count += 1;
          }
        }
        return { count };
      },
    },
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const jwt = {
    verifyAsync: async (token: string) =>
      token === 'access-token'
        ? { uid: 7, jti: 'access-jti', exp: nowSec + 900, typ: 'access' }
        : { uid: 7, jti: 'refresh-jti', exp: nowSec + 3600, typ: 'refresh' },
  };
  return {
    service: new AuthService(prisma as any, jwt as any),
    sessions,
    familyUpdates,
  };
}

test('M8:logout 后当前已校验 access token 立即失效', async () => {
  const { service, familyUpdates } = makeLogoutHarness();

  await (service as any).logout(7, 'access-token', 'refresh-token');

  assert.equal(TokenBlacklist.isRevoked('access-jti'), true, '当前 access token 必须进入黑名单');
  assert.equal(familyUpdates.length, 1, '当前用户自己的 refresh family 应被吊销');
});

test('M8:logout 不能吊销其他用户的 refresh family', async () => {
  const { service, sessions, familyUpdates } = makeLogoutHarness(99);

  await assert.rejects(
    () => (service as any).logout(7, 'access-token', 'refresh-token'),
    /刷新令牌不属于当前用户/,
  );

  assert.equal(sessions[0].revokedAt, null, '他人 family 不得被吊销');
  assert.equal(familyUpdates.length, 0, '不得对他人 family 执行更新');
});

test('M8:控制器只把请求头 access token 和 refresh token 交给服务端', async () => {
  let captured: any;
  const controller = new AuthController({
    logout: async (...args: any[]) => {
      captured = args;
      return { ok: true };
    },
  } as any);
  const req: any = {
    headers: { authorization: 'Bearer signed-access-token' },
    socket: { remoteAddress: '127.0.0.1' },
  };

  await (controller as any).logout(
    { uid: 7 },
    req,
    { refreshToken: 'signed-refresh-token', jti: 'forged-jti', accessExp: 0 },
  );

  assert.equal(captured[1], 'signed-access-token', '服务端必须读取请求头中的 access token');
  assert.equal(captured[2], 'signed-refresh-token', '服务端必须校验 refresh token');
});
test('L2:非法 JWT_REFRESH_EXPIRES_IN 在认证配置解析时立即拒绝启动', () => {
  const saved = process.env.JWT_REFRESH_EXPIRES_IN;
  process.env.JWT_REFRESH_EXPIRES_IN = 'not-a-duration';
  try {
    assert.throws(
      () => require('../../common/jwt-config').resolveJwtRefreshExpiresIn(),
      /JWT_REFRESH_EXPIRES_IN/,
    );
  } finally {
    if (saved === undefined) delete process.env.JWT_REFRESH_EXPIRES_IN;
    else process.env.JWT_REFRESH_EXPIRES_IN = saved;
  }
});

test('L2:启动配置解析会同时校验 refresh token TTL', () => {
  const savedAccess = process.env.JWT_EXPIRES_IN;
  const savedRefresh = process.env.JWT_REFRESH_EXPIRES_IN;
  process.env.JWT_EXPIRES_IN = '15m';
  process.env.JWT_REFRESH_EXPIRES_IN = 'not-a-duration';
  try {
    assert.throws(
      () => require('../../common/jwt-config').resolveJwtRuntimeConfig(),
      /JWT_REFRESH_EXPIRES_IN/,
    );
  } finally {
    if (savedAccess === undefined) delete process.env.JWT_EXPIRES_IN;
    else process.env.JWT_EXPIRES_IN = savedAccess;
    if (savedRefresh === undefined) delete process.env.JWT_REFRESH_EXPIRES_IN;
    else process.env.JWT_REFRESH_EXPIRES_IN = savedRefresh;
  }
});
test('L3:复用检测抛错前必须等待整族吊销写入完成', async () => {
  let resolveRevocation!: () => void;
  const revocationDone = new Promise<void>((resolve) => {
    resolveRevocation = resolve;
  });
  const prisma = {
    user: {
      findUnique: async () => ({ status: 1 }),
    },
    refreshSession: {
      findUnique: async () => ({
        id: 1,
        userId: 7,
        jti: 'reused-jti',
        familyId: 'family-1',
        expAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(),
      }),
      findMany: async () => [
        { id: 2, jti: 'family-jti', expAt: new Date(Date.now() + 60_000) },
      ],
      update: async () => {
        await revocationDone;
        return {};
      },
    },
  };
  const jwt = {
    verifyAsync: async () => ({ uid: 7, tid: 3, jti: 'reused-jti', typ: 'refresh' }),
  };
  const service = new AuthService(prisma as any, jwt as any);

  const pending = service.refresh('reused-token');
  let settled = false;
  void pending.catch(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, '整族吊销尚未完成时不得提前拒绝请求');

  resolveRevocation();
  await assert.rejects(() => pending, /刷新令牌无效或已过期/);
});

test('L3:竞争失败分支抛错前必须等待整族吊销写入完成', async () => {
  let resolveRevocation!: () => void;
  const revocationDone = new Promise<void>((resolve) => {
    resolveRevocation = resolve;
  });
  const prisma = {
    user: {
      findUnique: async () => ({ status: 1 }),
    },
    refreshSession: {
      findUnique: async () => ({
        id: 1,
        userId: 7,
        jti: 'contested-jti',
        familyId: 'family-1',
        expAt: new Date(Date.now() + 60_000),
        revokedAt: null,
      }),
      findMany: async () => [
        { id: 2, jti: 'family-jti', expAt: new Date(Date.now() + 60_000) },
      ],
      updateMany: async () => ({ count: 0 }),
      update: async () => {
        await revocationDone;
        return {};
      },
    },
  };
  const jwt = {
    verifyAsync: async () => ({ uid: 7, tid: 3, jti: 'contested-jti', typ: 'refresh' }),
  };
  const service = new AuthService(prisma as any, jwt as any);

  const pending = service.refresh('contested-token');
  let settled = false;
  void pending.catch(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, '竞争失败分支整族吊销未完成时不得提前拒绝请求');

  resolveRevocation();
  await assert.rejects(() => pending, /刷新令牌无效或已过期/);
});
