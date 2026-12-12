// 开发启动器:NestJS 开发模式的正确打开方式。
//
// 为什么不用 tsx watch:tsx 走 esbuild,不发射 design:paramtypes 装饰器元数据,
// Nest 因此把构造器依赖当成「无依赖」,注入字段全是 undefined —— 启动不报错,
// 但任何用到依赖的接口都会 500(实测登录报 Cannot read properties of undefined)。
// 这里改成 tsc --watch 编译 + node --watch 运行,保证元数据正确且仍有热重载。
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(root, 'dist/main.js');
const useShell = process.platform === 'win32';

const tsc = spawn('pnpm', ['exec', 'tsc', '-p', 'tsconfig.json', '--watch', '--preserveWatchOutput'], {
  cwd: root,
  stdio: 'inherit',
  shell: useShell,
});

let server = null;
let stopping = false;

function startServer() {
  if (stopping) return;
  if (!existsSync(entry)) {
    // 首次编译还没产出入口文件,稍后再试
    setTimeout(startServer, 300);
    return;
  }
  server = spawn('node', ['--watch', entry], {
    cwd: root,
    stdio: 'inherit',
    shell: useShell,
  });
}

function shutdown() {
  stopping = true;
  tsc.kill('SIGTERM');
  if (server) server.kill('SIGTERM');
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startServer();
