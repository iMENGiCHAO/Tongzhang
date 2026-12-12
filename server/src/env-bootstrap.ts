/**
 * 环境变量引导。
 *
 * 必须作为 main.ts 的**第一个 import**:它要在 PrismaService 等其它模块的
 * 构造函数执行前,把 .env 里的配置放进 process.env。
 *
 * 背景(审查 I2):PrismaService 在构造函数里读 DATABASE_URL 来注入 connection_limit,
 * 而 .env 是 Prisma Client 在 super() 内部才加载的 —— 构造时读不到,于是走
 * 不带连接池配置的默认分支,connection_limit 静默回落到 5。
 * 结果是「连接池修复在 .env 部署下完全不生效」,且不报错。
 *
 * 约定:已存在的环境变量优先(docker/k8s 注入 > .env 文件)。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyEnvDefaults, parseEnvFile } from './prisma-pool';

export function loadEnvFile(explicitPath?: string): string | null {
  const candidates = [
    explicitPath,
    process.env.ENV_FILE,
    // 源码运行时:server/src -> server/.env;
    // 编译后运行时:server/dist -> server/.env(两者都在上一级)
    join(__dirname, '..', '.env'),
    join(process.cwd(), '.env'),
  ].filter((p): p is string => typeof p === 'string' && p.length > 0);

  for (const path of candidates) {
    if (!existsSync(path)) continue;
    const parsed = parseEnvFile(readFileSync(path, 'utf8'));
    applyEnvDefaults(parsed, process.env as Record<string, string | undefined>);
    return path;
  }
  return null;
}

// 作为模块被 import 时立即生效(顺序保证见文件头说明)
export const ENV_FILE_LOADED = loadEnvFile();