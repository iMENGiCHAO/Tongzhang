import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SystemService } from './system.service'

/**
 * 备份可靠性回归测试(A7 延伸):
 *  - pg_dump 连接失败时会先创建 0 字节文件,失败后必须清理,不能留坏备份
 *  - 列表不得把 0 字节坏文件当成可下载备份
 */

function withBackupDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'tz-bkdir-'))
  const prev = process.env.BACKUP_DIR
  process.env.BACKUP_DIR = dir
  return Promise.resolve(fn(dir)).finally(() => {
    if (prev === undefined) delete process.env.BACKUP_DIR
    else process.env.BACKUP_DIR = prev
    rmSync(dir, { recursive: true, force: true })
  })
}

test('备份失败(数据库不可达)时不留下 0 字节残留文件', async () => {
  await withBackupDir(async (dir) => {
    const prisma = {
      $queryRawUnsafe: async () => [{ server_version: '17.11' }],
    }
    const svc = new SystemService(prisma as any, {} as any)
    const prevUrl = process.env.DATABASE_URL
    // 指向一个必然连不上的端口,模拟 pg_dump 失败
    process.env.DATABASE_URL = 'postgresql://nobody:nopass@127.0.0.1:1/nonexistent'
    try {
      await assert.rejects(() => svc.runBackup(), '备份应当失败')
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL
      else process.env.DATABASE_URL = prevUrl
    }
    const left = readdirSync(dir)
    assert.deepEqual(left, [], `失败后不应残留任何文件,实际: ${left.join(',')}`)
  })
})

test('备份列表不包含 0 字节坏文件', async () => {
  await withBackupDir(async (dir) => {
    writeFileSync(join(dir, 'fm-backup-bad.sql.gz'), Buffer.alloc(0))
    writeFileSync(join(dir, 'fm-backup-good.sql.gz'), Buffer.alloc(1024))
    const prisma = { $queryRawUnsafe: async () => [{ server_version: '17.11' }] }
    const svc = new SystemService(prisma as any, {} as any)
    const list = svc.listBackups()
    assert.equal(list.length, 1, '只应列出有效备份')
    assert.equal(list[0].fileName, 'fm-backup-good.sql.gz')
  })
})
