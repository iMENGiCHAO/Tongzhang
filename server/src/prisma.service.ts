import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { buildDatabaseUrl, resolvePoolSize } from './prisma-pool';

/**
 * Prisma 客户端。
 *
 * 连接池必须显式配置:Prisma 默认只有 5 个连接,容量实测中 20 并发请求报表
 * 会把它占满并导致 P2024 超时(59/100 请求 500)。
 * 这里在构造时把 connection_limit 注入 DATABASE_URL,部署可用 DB_POOL_SIZE 覆盖。
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit {
  constructor() {
    const rawUrl = process.env.DATABASE_URL;
    if (rawUrl) {
      const poolSize = resolvePoolSize(process.env.DB_POOL_SIZE);
      super({ datasources: { db: { url: buildDatabaseUrl(rawUrl, poolSize) } } });
    } else {
      super();
    }
  }

  async onModuleInit() {
    await this.$connect();
  }
}