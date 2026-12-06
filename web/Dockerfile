# LedgerFlow 前端:Vite 构建 + Nginx 托管(反代 /api → server)
FROM node:22-slim AS build
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY . .
RUN pnpm build

# A34:改用非 root 的 nginx-unprivileged(内置非 root 用户 nginx,默认监听 8080),
# 避免容器内进程是 root(RCE 即拿到 root);并补 HEALTHCHECK 供编排器区分「进程活着但服务不可用」。
FROM nginxinc/nginx-unprivileged:alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-qO-", "http://127.0.0.1:8080/"]
