import {
  mkdir,
  readdir,
  lstat,
} from 'node:fs/promises'

import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import {
  validateJobId,
  ensurePrivateDir,
  assertWindowsPrivate,
  atomicWriteJson,
  readPrivateJson,
  readOptionalJson,
  readLogTail,
  errorMessage,
} from './io.js'

import {
  STATE_DIR,
  JOBS_DIR,
} from './paths.js'

export function createManagedBackend(driver) {
  async function initialize() {
    await ensurePrivateDir(STATE_DIR)
    await assertWindowsPrivate(STATE_DIR)

    await ensurePrivateDir(JOBS_DIR)
  }

  function directory(id) {
    return join(JOBS_DIR, validateJobId(id))
  }

  function publicRecord(record) {
    return {
      id: record.id,
      name: record.name,
      profile: record.profile,
      cwd: record.cwd,
      backend: record.backend,
      handle: record.handle,
      createdAt: record.createdAt,
      survivesDshExit: true,
      survivesReboot: false,
      autoRestart: false,
    }
  }

  async function load(id) {
    await initialize()

    const dir = directory(id)

    const info = await lstat(dir)

    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error('Invalid job directory')
    }

    const record = await readPrivateJson(
      join(dir, 'job.json'),
    )

    if (
      record.id !== id ||
      record.backend !== driver.id ||
      record.handle !== driver.handle(id)
    ) {
      throw new Error('Job identity mismatch')
    }

    return record
  }

  async function probe(signal) {
    return driver.probe(signal)
  }

  async function status(id, signal) {
    const record = await load(id)

    const dir = directory(id)

    const result = await readOptionalJson(
      join(dir, 'result.json'),
    )

    if (result) {
      if (result.id !== id) {
        throw new Error('Result identity mismatch')
      }

      return {
        ...publicRecord(record),
        status: result.status,
        result,
      }
    }

    const stopped = await readOptionalJson(
      join(dir, 'stop.json'),
    )

    if (stopped?.id === id && stopped.confirmed === true) {
      return {
        ...publicRecord(record),
        status: 'stopped',
        result: {
          status: 'stopped',
          finishedAt: stopped.finishedAt,
          exitCode: null,
          signal: null,
          stopConfirmedByBackend: true,
        },
      }
    }

    const inspection = await driver.inspect(
      record,
      dir,
      signal,
    )

    if (
      !inspection.available ||
      !inspection.found ||
      !inspection.owned
    ) {
      return {
        ...publicRecord(record),
        status: 'unknown',
        inspection,
      }
    }

    return {
      ...publicRecord(record),
      status: inspection.status,
      inspection,
    }
  }

  async function start(profile, name, signal) {
    await initialize()

    signal?.throwIfAborted()

    const capabilities = await probe(signal)

    if (!capabilities.available) {
      throw new Error(
        capabilities.reason || 'Backend unavailable',
      )
    }

    const id = randomUUID()
    const dir = directory(id)

    await mkdir(dir, { mode: 0o700 })

    const record = {
      schemaVersion: 2,
      id,
      backend: driver.id,
      handle: driver.handle(id),
      profile: profile.profile,
      name: name || profile.profile,
      argv: [...profile.argv],
      cwd: profile.cwd,
      env: { ...profile.env },
      createdAt: new Date().toISOString(),
    }

    await atomicWriteJson(
      join(dir, 'job.json'),
      record,
    )

    try {
      await driver.submit(record, dir, signal)

      await atomicWriteJson(
        join(dir, 'launch.json'),
        {
          status: 'submitted',
          timestamp: new Date().toISOString(),
        },
      )
    } catch (error) {
      await atomicWriteJson(
        join(dir, 'launch.json'),
        {
          status: 'uncertain',
          timestamp: new Date().toISOString(),
          error: errorMessage(error),
        },
      )

      signal?.throwIfAborted()

      return {
        ...publicRecord(record),
        status: 'unknown',
        reason: errorMessage(error),
        message:
          'Submission uncertain. Query this job before retrying.',
      }
    }

    return status(id, signal)
  }

  async function logs(id, bytes, signal) {
    const record = await load(id)

    signal?.throwIfAborted()

    return {
      id,
      name: record.name,
      ...await readLogTail(
        join(directory(id), 'output.log'),
        bytes,
      ),
    }
  }

  async function stop(id, signal) {
    const record = await load(id)

    const current = await status(id, signal)

    if (
      ['completed', 'failed', 'stopped'].includes(
        current.status,
      )
    ) {
      return current
    }

    const outcome = await driver.terminate(
      record,
      directory(id),
      signal,
    )

    if (outcome.confirmed === true) {
      await atomicWriteJson(
        join(directory(id), 'stop.json'),
        {
          id,
          confirmed: true,
          finishedAt: new Date().toISOString(),
        },
      )
    }

    return status(id, signal)
  }

  async function list(signal, limit = 20) {
    await initialize()

    const entries = await readdir(
      JOBS_DIR,
      { withFileTypes: true },
    )

    const records = []

    for (const entry of entries) {
      signal?.throwIfAborted()

      if (!entry.isDirectory()) {
        continue
      }

      try {
        records.push(await load(entry.name))
      } catch {
        // Ignore unrelated or invalid records.
      }
    }

    records.sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt),
    )

    const count = Math.max(
      1,
      Math.min(
        50,
        Math.floor(Number(limit) || 20),
      ),
    )

    const jobs = []

    for (const record of records.slice(0, count)) {
      jobs.push(
        await status(record.id, signal),
      )
    }

    return {
      total: records.length,
      returned: jobs.length,
      jobs,
    }
  }

  return {
    id: driver.id,
    probe,
    start,
    status,
    logs,
    stop,
    list,
    load,
  }
}
