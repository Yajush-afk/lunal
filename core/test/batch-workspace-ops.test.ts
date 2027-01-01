import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { discardScript, stageScript } from '../src/services/git-service.js'
import { IN_SANDBOX_REPLACE_SCRIPT } from '../src/services/search-service.js'

const dirs: string[] = []
const makeTemp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('batched git stageScript and discardScript', () => {
  const initRepo = () => {
    const dir = makeTemp('lunal-git-test-')
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir })
    return dir
  }

  const runScript = (cwd: string, lines: string[], paths: string[]) =>
    execFileSync('bash', ['-c', lines.join('\n')], { cwd, env: { ...process.env, LUNAL_PATHS: paths.join('\n') }, stdio: 'pipe' })

  it.each(['.', './', 'sub', 'sub/'])('restores tracked edits under %s without deleting a new file', (path) => {
    const dir = initRepo()
    mkdirSync(join(dir, 'sub'))
    const tracked = join(dir, 'sub/tracked.txt')
    const draft = join(dir, 'sub/draft.txt')
    writeFileSync(tracked, 'staged')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    writeFileSync(tracked, 'edit')
    writeFileSync(draft, 'unsaved work')
    runScript(dir, discardScript(), [path])
    expect(readFileSync(tracked, 'utf8')).toBe('staged')
    expect(readFileSync(draft, 'utf8')).toBe('unsaved work')
  })

  it('treats brackets literally when staging, unstaging and discarding', () => {
    const dir = initRepo()
    const target = '[id].tsx'
    for (const name of [target, 'i.tsx']) writeFileSync(join(dir, name), 'base')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['commit', '-qm', 'init'], { cwd: dir })
    for (const name of [target, 'i.tsx']) writeFileSync(join(dir, name), 'edit')
    const staged = () => execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }).trim()
    runScript(dir, stageScript(true), [target])
    expect(staged()).toBe(target)
    runScript(dir, stageScript(true), ['i.tsx'])
    runScript(dir, stageScript(false), [target])
    expect(staged()).toBe('i.tsx')
    runScript(dir, stageScript(false), ['i.tsx'])
    runScript(dir, discardScript(), [target])
    expect(readFileSync(join(dir, target), 'utf8')).toBe('base')
    expect(readFileSync(join(dir, 'i.tsx'), 'utf8')).toBe('edit')
  })

  it('never cleans files if Git could not list the index', () => {
    const dir = initRepo()
    const draft = join(dir, 'draft.txt')
    writeFileSync(draft, 'keep me')
    const bin = join(dir, 'test-bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nif [ "$1" = ls-files ]; then exit 1; fi\nexec "$REAL_GIT" "$@"\n', { mode: 0o755 })
    const script = ['export REAL_GIT=$(command -v git)', 'export PATH="$PWD/test-bin:$PATH"', ...discardScript()]
    expect(() => runScript(dir, script, ['draft.txt'])).toThrow()
    expect(readFileSync(draft, 'utf8')).toBe('keep me')
  })

  it('stages, unstages, and discards tracked, untracked, and special-character paths in bulk', () => {
    const dir = initRepo()
    mkdirSync(join(dir, 'sub'), { recursive: true })
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    writeFileSync(join(dir, 'sub/with space.txt'), 'two\n')
    writeFileSync(join(dir, 'sub/back\\slash.txt'), 'three\n')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })

    writeFileSync(join(dir, 'a.txt'), 'modified\n')
    writeFileSync(join(dir, 'sub/with space.txt'), 'changed\n')
    writeFileSync(join(dir, 'new file.txt'), 'untracked\n')

    const paths = ['a.txt', 'sub/with space.txt', 'new file.txt']
    runScript(dir, stageScript(true), paths)
    const staged = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' })
    expect(staged).toContain('a.txt')
    expect(staged).toContain('sub/with space.txt')
    expect(staged).toContain('new file.txt')

    runScript(dir, stageScript(false), paths)
    expect(execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('')

    runScript(dir, discardScript(), paths)
    expect(readFileSync(join(dir, 'a.txt'), 'utf8')).toBe('one\n')
    expect(readFileSync(join(dir, 'sub/with space.txt'), 'utf8')).toBe('two\n')
    expect(existsSync(join(dir, 'new file.txt'))).toBe(false)
  })

  it('handles discarding when only untracked files are passed (empty tracked list)', () => {
    const dir = initRepo()
    writeFileSync(join(dir, 'base.txt'), 'base\n')
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
    writeFileSync(join(dir, 'only-untracked.txt'), 'temp\n')

    execFileSync('bash', ['-c', discardScript().join('\n')], {
      cwd: dir,
      env: { ...process.env, LUNAL_PATHS: 'only-untracked.txt' },
    })
    expect(existsSync(join(dir, 'only-untracked.txt'))).toBe(false)
  })

  it('unstages files on an unborn repository (no HEAD commit yet)', () => {
    const dir = initRepo()
    writeFileSync(join(dir, 'first.txt'), 'hello\n')
    execFileSync('git', ['add', 'first.txt'], { cwd: dir })
    execFileSync('bash', ['-c', stageScript(false).join('\n')], {
      cwd: dir,
      env: { ...process.env, LUNAL_PATHS: 'first.txt' },
    })
    expect(execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' }).trim()).toBe('')
  })
})

describe('in-sandbox replaceInFiles script', () => {
  it('keeps whitespace in confirmed paths and leaves similarly named files alone', () => {
    const dir = makeTemp('lunal-replace-test-')
    const selected = [' note.txt', 'tail.txt ', 'line\nbreak.txt']
    const others = ['note.txt', 'tail.txt', 'line', 'break.txt']
    for (const name of [...selected, ...others]) writeFileSync(join(dir, name), 'cat')

    execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      env: { LUNAL_ROOT: dir, LUNAL_SOURCE: 'cat', LUNAL_REPLACE: 'dog', LUNAL_PATHS: JSON.stringify(selected) },
    })

    for (const name of selected) expect(readFileSync(join(dir, name), 'utf8')).toBe('dog')
    for (const name of others) expect(readFileSync(join(dir, name), 'utf8')).toBe('cat')
  })

  it('replaces matches locally, handles regex groups, skips binaries, and blocks escapes', () => {
    const dir = makeTemp('lunal-replace-test-')
    const outside = makeTemp('lunal-outside-')
    writeFileSync(join(outside, 'secret.txt'), 'foo_123')
    writeFileSync(join(dir, 'a.ts'), 'const x = foo_123 + foo_456\n')
    writeFileSync(join(dir, 'bin.dat'), Buffer.from([0x66, 0x6f, 0x6f, 0x00, 0x31, 0x32, 0x33]))

    const stdout = execFileSync(process.execPath, ['-e', IN_SANDBOX_REPLACE_SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        LUNAL_ROOT: dir,
        LUNAL_SOURCE: 'foo_(\\d+)',
        LUNAL_FLAGS: 'gm',
        LUNAL_REGEX: '1',
        LUNAL_REPLACE: 'bar_$1',
        LUNAL_MAX_BYTES: '1048576',
        LUNAL_MAX_FILES: '500',
        LUNAL_PATHS: JSON.stringify(['a.ts', 'bin.dat', '../secret.txt']),
      },
    })
    expect(stdout).toBe('\n__LUNAL_REPLACE__\n0:2\n1:-\n2:-\n')
    expect(readFileSync(join(dir, 'a.ts'), 'utf8')).toBe('const x = bar_123 + bar_456\n')
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('foo_123')
  })
})
