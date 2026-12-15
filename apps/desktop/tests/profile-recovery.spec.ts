import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopProfileRecovery } from '../src/profile-recovery.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'dsh-profile-recovery-'))
  roots.push(root)
  const profile = join(root, 'profiles', 'desktop')
  const snapshots = join(root, 'recovery')
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'package.json'), '{"dsh":{"profile":{"bundles":["a"]}}}\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), '- id: a\n  name: a\n')
  return { profile, snapshots, recovery: new DesktopProfileRecovery(snapshots, profile) }
}

describe('DesktopProfileRecovery', () => {
  it('records a healthy snapshot once and skips identical configs', () => {
    const { profile, snapshots, recovery } = fixture()
    expect(recovery.recordHealthy(new Date('2026-12-16T00:01:00.000Z'))).toBe('healthy-2026-12-16T00-01-00-000Z')
    expect(recovery.recordHealthy(new Date('2026-12-16T00:02:00.000Z'))).toBeUndefined()
    expect(readdirSync(snapshots)).toEqual(['healthy-2026-12-16T00-01-00-000Z'])
    writeFileSync(join(profile, 'cordis.patch.yml'), '- id: b\n  name: b\n')
    expect(recovery.recordHealthy(new Date('2026-12-16T00:03:00.000Z'))).toBe('healthy-2026-12-16T00-03-00-000Z')
    expect(recovery.list().map(item => item.id)).toEqual([
      'healthy-2026-12-16T00-03-00-000Z', 'healthy-2026-12-16T00-01-00-000Z',
    ])
  })

  it('restores the newest healthy profile and backs up the replaced config', () => {
    const { profile, snapshots, recovery } = fixture()
    recovery.recordHealthy(new Date('2026-12-16T00:01:00.000Z'))
    const healthyPatch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
    writeFileSync(join(profile, 'cordis.patch.yml'), 'broken\n')
    unlinkSync(join(profile, 'package.json'))
    const restored = recovery.restoreLatest(new Date('2026-12-16T00:04:00.000Z'))
    expect(restored.id).toBe('healthy-2026-12-16T00-01-00-000Z')
    expect(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')).toBe(healthyPatch)
    expect(JSON.parse(readFileSync(join(profile, 'package.json'), 'utf8'))).toEqual({ dsh: { profile: { bundles: ['a'] } } })
    expect(readdirSync(snapshots)).toContain('before-rollback-2026-12-16T00-04-00-000Z')
  })

  it('rejects a corrupted snapshot without touching the profile', () => {
    const { profile, snapshots, recovery } = fixture()
    recovery.recordHealthy(new Date('2026-12-16T00:01:00.000Z'))
    writeFileSync(join(snapshots, 'healthy-2026-12-16T00-01-00-000Z', 'cordis.patch.yml'), 'tampered\n')
    const current = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')
    expect(() => recovery.restoreLatest()).toThrow('回滚快照校验失败')
    expect(readFileSync(join(profile, 'cordis.patch.yml'), 'utf8')).toBe(current)
  })
})
