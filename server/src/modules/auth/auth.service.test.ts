import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthService } from './auth.service';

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
    verifyAsync: async () => ({ uid: 7, tid: 3, jti: 'old-refresh-jti' }),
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
