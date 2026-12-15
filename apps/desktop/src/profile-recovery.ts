/** Healthy Desktop profile snapshots and manual rollback. */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Files that make up the Desktop-owned profile composition (not sessions or credentials). */
export const DESKTOP_PROFILE_SNAPSHOT_FILES = ['package.json', 'cordis.patch.yml'] as const
type ProfileFile = (typeof DESKTOP_PROFILE_SNAPSHOT_FILES)[number]

/** At most this many healthy snapshots are kept. */
const MAX_HEALTHY_SNAPSHOTS = 5

/** Public metadata of one restorable profile snapshot. */
export interface DesktopProfileSnapshot {
  /** Directory name under the recovery root. */
  readonly id: string
  /** ISO timestamp when the snapshot was recorded. */
  readonly createdAt: string
  /** Snapshot files that were present and restorable. */
  readonly files: readonly string[]
}

interface SnapshotManifest {
  readonly version: 1
  readonly createdAt: string
  readonly files: Record<ProfileFile, string | null>
  readonly digest: string
}

function digestFiles(files: ReadonlyMap<ProfileFile, Buffer | undefined>): string {
  const hash = createHash('sha256')
  for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
    hash.update(name)
    hash.update('\0')
    const value = files.get(name)
    if (value === undefined) hash.update('<missing>')
    else hash.update(value)
    hash.update('\0')
  }
  return hash.digest('hex')
}

function sha256(value: Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isManifest(value: unknown): value is SnapshotManifest {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<SnapshotManifest>
  if (candidate.version !== 1 || typeof candidate.createdAt !== 'string' || typeof candidate.digest !== 'string') return false
  if (typeof candidate.files !== 'object' || candidate.files === null) return false
  for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
    const entry = candidate.files[name]
    if (entry !== null && (typeof entry !== 'string' || !/^[a-f0-9]{64}$/u.test(entry))) return false
  }
  return true
}

/**
 * Stores the last config that reached a ready Host and can put it back on demand.
 * Snapshots live outside the DSH home so a temporary safe-mode home never rewrites them.
 */
export class DesktopProfileRecovery {
  /**
   * @param root - recovery root, normally under Electron userData.
   * @param profile - active Desktop profile directory.
   */
  constructor(private readonly root: string, private readonly profile: string) {}

  /** @returns the latest healthy snapshot metadata, if any. */
  latest(): DesktopProfileSnapshot | undefined {
    const snapshot = this.latestHealthy()
    if (snapshot === undefined) return undefined
    return { id: snapshot.id, createdAt: snapshot.manifest.createdAt,
      files: DESKTOP_PROFILE_SNAPSHOT_FILES.filter(name => snapshot.manifest.files[name] !== null) }
  }

  /** @returns all healthy snapshots, newest first. */
  list(): DesktopProfileSnapshot[] {
    const result: DesktopProfileSnapshot[] = []
    for (const snapshot of this.healthySnapshots()) {
      result.push({ id: snapshot.id, createdAt: snapshot.manifest.createdAt,
        files: DESKTOP_PROFILE_SNAPSHOT_FILES.filter(name => snapshot.manifest.files[name] !== null) })
    }
    return result
  }

  /**
   * Save the current profile after the Host reached ready. Identical configs are not duplicated.
   * @param now - timestamp for the snapshot id and metadata (injectable for tests).
   * @returns the new snapshot id, or undefined when the latest snapshot already matches.
   */
  recordHealthy(now: Date = new Date()): string | undefined {
    const current = this.readCurrent()
    const digest = digestFiles(current)
    const latest = this.latestHealthy()
    if (latest?.manifest.digest === digest) return undefined
    const id = this.writeSnapshot(now, 'healthy', current, digest)
    this.pruneHealthy()
    return id
  }

  /**
   * Restore the newest healthy profile. The current files are first saved under a
   * `before-rollback-…` directory; the caller must stop the Host and restart afterwards.
   * @param now - timestamp for the pre-restore backup.
   * @returns metadata of the snapshot that was restored.
   */
  restoreLatest(now: Date = new Date()): DesktopProfileSnapshot {
    const latest = this.latestHealthy()
    if (latest === undefined) throw new Error('没有可回滚的正常启动配置。')
    const restored: Record<ProfileFile, Buffer | undefined> = {} as Record<ProfileFile, Buffer | undefined>
    for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
      const expected = latest.manifest.files[name]
      if (expected === null) {
        if (existsSync(join(latest.directory, name))) throw new Error(`回滚快照不完整：${name}`)
        restored[name] = undefined
        continue
      }
      let bytes: Buffer
      try {
        bytes = readFileSync(join(latest.directory, name))
      } catch (error) {
        throw new Error(`无法读取回滚快照中的 ${name}：${message(error)}`)
      }
      if (sha256(bytes) !== expected) throw new Error(`回滚快照校验失败：${name}`)
      restored[name] = bytes
    }
    const current = this.readCurrent()
    this.writeSnapshot(now, 'before-rollback', current, digestFiles(current))
    for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
      const destination = join(this.profile, name)
      const bytes = restored[name]
      if (bytes === undefined) {
        if (existsSync(destination)) rmSync(destination, { force: true })
        continue
      }
      const temporary = `${destination}.recovery-${String(process.pid)}`
      writeFileSync(temporary, bytes, { mode: 0o600 })
      renameSync(temporary, destination)
    }
    return { id: latest.id, createdAt: latest.manifest.createdAt,
      files: DESKTOP_PROFILE_SNAPSHOT_FILES.filter(name => restored[name] !== undefined) }
  }

  private readCurrent(): Map<ProfileFile, Buffer | undefined> {
    const files = new Map<ProfileFile, Buffer | undefined>()
    for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
      const path = join(this.profile, name)
      try {
        files.set(name, existsSync(path) ? readFileSync(path) : undefined)
      } catch (error) {
        throw new Error(`无法读取当前 profile 的 ${name}：${message(error)}`)
      }
    }
    return files
  }

  private healthySnapshots(): Array<{ id: string; directory: string; manifest: SnapshotManifest }> {
    let names: string[]
    try {
      names = readdirSync(this.root, { withFileTypes: true })
        .filter(entry => entry.isDirectory() && entry.name !== '.' && !entry.name.startsWith('before-rollback-'))
        .map(entry => entry.name).sort().reverse()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const result: Array<{ id: string; directory: string; manifest: SnapshotManifest }> = []
    for (const id of names) {
      const directory = join(this.root, id)
      try {
        const manifest: unknown = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'))
        if (!isManifest(manifest)) continue
        result.push({ id, directory, manifest })
      } catch {
        // A partial or foreign directory is not a restore target.
      }
    }
    return result
  }

  private latestHealthy(): { id: string; directory: string; manifest: SnapshotManifest } | undefined {
    return this.healthySnapshots()[0]
  }

  private writeSnapshot(now: Date, prefix: 'healthy' | 'before-rollback',
    files: ReadonlyMap<ProfileFile, Buffer | undefined>, digest: string): string {
    mkdirSync(this.root, { recursive: true, mode: 0o700 })
    const stamp = now.toISOString().replaceAll(/[:.]/gu, '-')
    let id = `${prefix}-${stamp}`
    let suffix = 1
    while (existsSync(join(this.root, id))) id = `${prefix}-${stamp}-${String(suffix++)}`
    const directory = join(this.root, id)
    mkdirSync(directory, { mode: 0o700 })
    const hashes = {} as Record<ProfileFile, string | null>
    for (const name of DESKTOP_PROFILE_SNAPSHOT_FILES) {
      const value = files.get(name)
      if (value === undefined) { hashes[name] = null; continue }
      writeFileSync(join(directory, name), value, { mode: 0o600 })
      hashes[name] = sha256(value)
    }
    const manifest: SnapshotManifest = { version: 1, createdAt: now.toISOString(), files: hashes, digest }
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify(manifest, undefined, 2), { mode: 0o600 })
    return id
  }

  private pruneHealthy(): void {
    for (const snapshot of this.healthySnapshots().slice(MAX_HEALTHY_SNAPSHOTS)) {
      rmSync(snapshot.directory, { recursive: true, force: true })
    }
  }
}
