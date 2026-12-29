import {
  mkdir,
  open,
  rename,
  unlink,
  lstat,
} from 'node:fs/promises'

import { constants } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { POWERSHELL } from './paths.js'

const execFileAsync = promisify(execFile)

const ACL_SCRIPT = fileURLToPath(
  new URL('./windows/acl.ps1', import.meta.url),
)

export function validateJobId(id) {
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
  ) {
    throw new Error('Invalid job ID')
  }

  return id
}

export function errorMessage(error) {
  return error instanceof Error
    ? error.message
    : String(error)
}

const aclVerified = new Set()

export async function assertWindowsPrivate(filename) {
  if (process.platform !== 'win32') {
    return
  }

  // Panel polling lists jobs every few seconds; spawning
  // PowerShell for the same directory each time is wasteful.
  if (aclVerified.has(filename)) {
    return
  }

  await execFileAsync(
    POWERSHELL,
    [
      '-NoProfile',
      '-NonInteractive',
      // Windows client default policy (Restricted) refuses
      // unsigned .ps1 files; Bypass is per-process only.
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      ACL_SCRIPT,
      '-LiteralPath',
      filename,
    ],
    {
      timeout: 15000,
      windowsHide: true,
      maxBuffer: 256 * 1024,
    },
  )

  aclVerified.add(filename)
}

function checkPosixPermissions(info, filename) {
  if (process.platform === 'win32') {
    return
  }

  if (
    typeof process.getuid === 'function' &&
    info.uid !== process.getuid()
  ) {
    throw new Error(`Owner mismatch: ${filename}`)
  }

  if ((info.mode & 0o077) !== 0) {
    throw new Error(`Path must be private: ${filename}`)
  }
}

export async function ensurePrivateDir(directory) {
  await mkdir(directory, {
    recursive: true,
    mode: 0o700,
  })

  const info = await lstat(directory)

  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`Unsafe directory: ${directory}`)
  }

  checkPosixPermissions(info, directory)

  return directory
}

export async function atomicWriteText(filename, content) {
  const directory = dirname(filename)

  const temporary = join(
    directory,
    `.tmp-${randomUUID()}`,
  )

  let handle

  try {
    handle = await open(temporary, 'wx', 0o600)

    await handle.writeFile(content, 'utf8')
    await handle.sync()
    await handle.close()

    handle = undefined

    await rename(temporary, filename)

    // Directory fsync is not generally available via Node
    // on Windows. File contents are still flushed.
    if (process.platform !== 'win32') {
      const directoryHandle = await open(directory, 'r')

      try {
        await directoryHandle.sync()
      } finally {
        await directoryHandle.close()
      }
    }
  } finally {
    if (handle) {
      await handle.close().catch(() => {})
    }

    await unlink(temporary).catch(() => {})
  }
}

export function atomicWriteJson(filename, value) {
  return atomicWriteText(
    filename,
    `${JSON.stringify(value, null, 2)}\n`,
  )
}

async function openPrivateRegularFile(filename) {
  const before = await lstat(filename)

  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`Unsafe file: ${filename}`)
  }

  const flags =
    constants.O_RDONLY |
    (
      process.platform === 'win32'
        ? 0
        : constants.O_NOFOLLOW || 0
    )

  const handle = await open(filename, flags)

  try {
    const info = await handle.stat()

    if (!info.isFile()) {
      throw new Error(`Not a regular file: ${filename}`)
    }

    checkPosixPermissions(info, filename)

    return handle
  } catch (error) {
    await handle.close()
    throw error
  }
}

export async function readPrivateJson(filename) {
  const handle = await openPrivateRegularFile(filename)

  try {
    const info = await handle.stat()

    if (info.size > 1024 * 1024) {
      throw new Error(`JSON file too large: ${filename}`)
    }

    return JSON.parse(
      await handle.readFile('utf8'),
    )
  } finally {
    await handle.close()
  }
}

export async function readOptionalJson(filename) {
  try {
    return await readPrivateJson(filename)
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }

    throw error
  }
}

export async function readLogTail(filename, limit = 65536) {
  const maxBytes = Math.max(
    1,
    Math.min(
      262144,
      Math.floor(Number(limit) || 65536),
    ),
  )

  let handle

  try {
    handle = await openPrivateRegularFile(filename)

    const info = await handle.stat()
    const start = Math.max(0, info.size - maxBytes)

    const buffer = Buffer.alloc(info.size - start)

    const { bytesRead } = await handle.read(
      buffer,
      0,
      buffer.length,
      start,
    )

    return {
      available: true,
      size: info.size,
      offset: start,
      truncated: start > 0,
      text: buffer.subarray(0, bytesRead).toString('utf8'),
    }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return {
        available: false,
        size: 0,
        offset: 0,
        truncated: false,
        text: '',
      }
    }

    throw error
  } finally {
    if (handle) {
      await handle.close()
    }
  }
}
