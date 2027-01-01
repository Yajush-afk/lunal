import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { access, lstat, mkdir, open, opendir, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { MAX_DAEMON_FILE_BYTES, type FsEntry } from '@lunal/shared'
import * as p from './params.ts'
import { MethodError, type Rpc } from './rpc.ts'

/*
 * Files on the sandbox's disk. Core decides which paths a user may reach;
 * these just do the work, as the sandbox's user.
 */

const MAX_ENTRIES = 5000

const code = (error: unknown) => (error as NodeJS.ErrnoException)?.code

const typeOf = (entry: { isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean }): FsEntry['type'] =>
  entry.isDirectory() ? 'dir' : entry.isSymbolicLink() ? 'symlink' : entry.isFile() ? 'file' : 'other'

export const registerFiles = (rpc: Rpc) => {
  rpc.on('fs.list', async (raw) => {
    const params = p.object(raw)
    const path = p.path(params)
    const limit = p.int(params, 'limit', 1, MAX_ENTRIES)

    let dir
    try {
      dir = await opendir(path)
    } catch (error) {
      if (code(error) === 'ENOENT') throw new MethodError('not_found', 'That folder doesn’t exist.')
      if (code(error) === 'ENOTDIR') throw new MethodError('not_a_dir', 'That’s not a folder.')
      throw error
    }
    const entries: FsEntry[] = []
    let truncated = false
    for await (const entry of dir) {
      if (entries.length >= limit) {
        truncated = true
        break
      }
      const type = typeOf(entry)
      // Sizes only matter for files; a vanished entry is skipped.
      const size =
        type === 'file'
          ? await lstat(join(path, entry.name)).then(
              (s) => s.size,
              () => -1,
            )
          : 0
      if (size >= 0) entries.push({ name: entry.name, type, size })
    }
    if (truncated) await dir.close().catch(() => {})
    return { entries, truncated }
  })

  rpc.on('fs.read', async (raw) => {
    const params = p.object(raw)
    const path = p.path(params)
    // Older cores ask for up to 12 MiB when saving a snapshot.
    const maxBytes = Math.min(p.int(params, 'maxBytes', 0, Number.MAX_SAFE_INTEGER), MAX_DAEMON_FILE_BYTES)

    let info
    try {
      // Follows symlinks: the file a link points to is what you open.
      info = await stat(path)
    } catch (error) {
      if (code(error) === 'ENOENT' || code(error) === 'ENOTDIR') return { type: 'missing' as const }
      throw error
    }
    if (info.isDirectory()) return { type: 'dir' as const }
    if (!info.isFile()) return { type: 'other' as const }
    if (info.size > maxBytes) return { type: 'file' as const, size: info.size, tooLarge: true as const, base64: null }
    // A file can grow after stat, and /proc files often report zero. The inclusive end lets us detect one extra byte.
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of createReadStream(path, { end: maxBytes })) {
      size += chunk.length
      if (size > maxBytes) return { type: 'file' as const, size, tooLarge: true as const, base64: null }
      chunks.push(chunk)
    }
    return { type: 'file' as const, size, tooLarge: false as const, base64: Buffer.concat(chunks, size).toString('base64') }
  })

  rpc.on('fs.write', async (raw) => {
    const params = p.object(raw)
    const path = p.path(params)
    const bytes = Buffer.from(p.string(params, 'base64', Math.ceil(MAX_DAEMON_FILE_BYTES / 3) * 4), 'base64')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, bytes)
    return { size: bytes.length }
  })

  // A separate method keeps an older daemon from silently truncating the original via fs.write.
  rpc.on('fs.replace', async (raw) => {
    const params = p.object(raw)
    const root = p.path(params, 'root')
    const path = p.path(params)
    const name = relative(root, path)
    if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep)) {
      throw new MethodError('invalid_path', 'Expected a file under the repo root.')
    }
    const info = await lstat(path)
    if (!info.isFile() || info.nlink > 1 || (await realpath(path)) !== join(await realpath(root), name)) {
      throw new MethodError('invalid_path', 'Cannot replace through a link.')
    }
    await access(path, constants.W_OK)
    // The file may have been edited while waiting for an earlier regex to finish.
    const originalHash = p.string(params, 'originalHash', 64)
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path, { end: MAX_DAEMON_FILE_BYTES })) hash.update(chunk)
    if (hash.digest('hex') !== originalHash) throw new MethodError('file_changed', 'The file changed since it was read.')
    const bytes = Buffer.from(p.string(params, 'base64', Math.ceil(MAX_DAEMON_FILE_BYTES / 3) * 4), 'base64')
    const temp = join(dirname(path), `.lunal-${randomUUID()}.tmp`)
    const file = await open(temp, 'wx', 0o600)
    try {
      try {
        await file.writeFile(bytes)
        if (process.platform !== 'win32') {
          const { uid, gid } = await file.stat()
          if (uid !== info.uid || gid !== info.gid) await file.chown(info.uid, info.gid)
        }
        await file.chmod(info.mode & 0o777)
        await file.sync()
      } finally {
        await file.close()
      }
      const current = await lstat(path)
      if (current.ino !== info.ino || current.ctimeMs !== info.ctimeMs || current.nlink > 1 || current.size !== info.size) {
        throw new MethodError('file_changed', 'The file changed while saving.')
      }
      await rename(temp, path)
    } catch (error) {
      await unlink(temp).catch(() => {})
      throw error
    }
    return { size: bytes.length }
  })
}
