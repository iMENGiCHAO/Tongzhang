#!/bin/sh
# 容器入口(A27):等库连通 → 结构迁移 → 可选演示种子 → 起 API
set -eu

# 1. 等待 Postgres 可接受 TCP 连接(只探测连通性,不在循环里跑迁移;迁移只跑一次,失败即退出。
#    库未就绪属正常启动时序,最多等 120s,超时退出交给编排层按重启策略重试。)
node -e '
const net = require("net");
const u = new URL(process.env.DATABASE_URL);
const host = u.hostname || "127.0.0.1";
const port = Number(u.port) || 5432;
const deadline = Date.now() + 120000;
(function probe() {
  const s = net.connect({ host, port, timeout: 3000 });
  s.on("connect", () => { s.destroy(); console.log("[entrypoint] postgres " + host + ":" + port + " reachable"); process.exit(0); });
  s.on("error", () => {
    if (Date.now() > deadline) { console.error("[entrypoint] postgres " + host + ":" + port + " unreachable after 120s"); process.exit(1); }
    setTimeout(probe, 2000);
  });
})();
'

# 2. 结构迁移:基线 0_init + 后续迁移;失败立即退出(不再无限重试、不吞错)
node ./node_modules/prisma/build/index.js migrate deploy

# 3. 可选:演示模式灌种子(镜像内 NODE_ENV=production,演示账号门控默认关闭,
#    DEMO_MODE=1 时须同时显式 SEED_DEMO_ACCOUNTS=true;种子失败同样立即退出)
if [ "x${DEMO_MODE:-}" = "x1" ]; then
  echo "[entrypoint] DEMO_MODE=1, seeding demo data"
  SEED_DEMO_ACCOUNTS=true pnpm run db:seed
fi

# 4. exec 起 API:PID 1 交给 node,SIGTERM 直达进程,停机时优雅退出
exec node dist/main.js