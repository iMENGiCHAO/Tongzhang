import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SystemService } from './system.service'

/**
 * 备份产物命名回归:
 * 交互备份用 pg_dump -Fc(custom format,非 gzip),却命名 .sql.gz 并标 application/gzip,
 * 运维按扩展名 gunzip 会直接失败。命名必须与真实格式一致。
 */

test('交互备份产物扩展名必须与 pg_dump custom format 一致', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-bkfmt-'))
  const prevDir = process.env.BACKUP_DIR
  const prevUrl = process.env.DATABASE_URL
  process.env.BACKUP_DIR = dir
  process.env.DATABASE_URL = 'postgresql://nobody:nopass@127.0.0.1:1/nonexistent'
  try {
    const prisma = { $queryRawUnsafe: async () => [{ server_version: '17.11' }] }
    const svc = new SystemService(prisma as any, {} as any)
    // 连接失败会抛错,但文件名在调用前即已确定,可从未清理的临时目录反推不成立,
    // 因此这里直接断言源码级契约:产物名不得声称 gzip。
    const name = (svc as any).buildBackupFileName(new Date('2026-12-08T10:00:00.000Z'))
    assert.equal(name, 'fm-backup-2026-12-08T10-00-00.dump', 'custom format 产物应为 .dump,不是 .sql.gz')
  } finally {
    if (prevDir === undefined) delete process.env.BACKUP_DIR
    else process.env.BACKUP_DIR = prevDir
    if (prevUrl === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = prevUrl
    rmSync(dir, { recursive: true, force: true })
  }
})

test('备份列表同时识别 .dump 与历史 .sql.gz 产物', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tz-bklist-'))
  const prevDir = process.env.BACKUP_DIR
  process.env.BACKUP_DIR = dir
  try {
    writeFileSync(join(dir, 'fm-backup-a.dump'), Buffer.alloc(512))
    writeFileSync(join(dir, 'fm-backup-b.sql.gz'), Buffer.alloc(512))
    writeFileSync(join(dir, 'fm-backup-c.dump.gz'), Buffer.alloc(512))
    writeFileSync(join(dir, 'ignore-me.txt'), Buffer.alloc(8))
    const prisma = { $queryRawUnsafe: async () => [{ server_version: '17.11' }] }
    const svc = new SystemService(prisma as any, {} as any)
    const names = svc.listBackups().map((b) => b.fileName).sort()
    assert.deepEqual(names, ['fm-backup-a.dump', 'fm-backup-b.sql.gz', 'fm-backup-c.dump.gz'])
  } finally {
    if (prevDir === undefined) delete process.env.BACKUP_DIR
    else process.env.BACKUP_DIR = prevDir
    rmSync(dir, { recursive: true, force: true })
  }
})
