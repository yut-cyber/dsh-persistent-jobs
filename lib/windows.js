import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

import { POWERSHELL } from './paths.js'

import { errorMessage } from './io.js'

import {
  createManagedBackend,
} from './managed-backend.js'

const execFileAsync = promisify(execFile)

const SCHEDULER = fileURLToPath(
  new URL('./windows/scheduler.ps1', import.meta.url),
)

const WORKER = fileURLToPath(
  new URL('./windows/worker.ps1', import.meta.url),
)

const RUNNER = fileURLToPath(
  new URL('../runner.js', import.meta.url),
)

function handle(id) {
  return `DSH-PJOB-${id}`
}

async function scheduler(
  operation,
  parameters,
  signal,
  timeout = 20000,
) {
  if (process.platform !== 'win32') {
    throw new Error('Windows backend requires Windows')
  }

  signal?.throwIfAborted()

  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    SCHEDULER,
    '-Operation',
    operation,
  ]

  for (const [key, value] of Object.entries(parameters)) {
    args.push(`-${key}`, String(value))
  }

  const { stdout } = await execFileAsync(
    POWERSHELL,
    args,
    {
      encoding: 'utf8',
      windowsHide: true,
      timeout,
      signal,
      maxBuffer: 1024 * 1024,
    },
  )

  return JSON.parse(stdout.trim())
}

async function probe(signal) {
  try {
    const result = await scheduler(
      'probe',
      {},
      signal,
    )

    return {
      ...result,
      survivesDshExit: true,
      survivesLogout: false,
      survivesReboot: false,
      autoRestart: false,
    }
  } catch (error) {
    signal?.throwIfAborted()

    return {
      available: false,
      backend: 'windows-task-scheduler',
      reason: errorMessage(error),
    }
  }
}

async function submit(record, directory, signal) {
  await scheduler(
    'start',
    {
      Id: record.id,
      Node: process.execPath,
      Runner: RUNNER,
      Worker: WORKER,
      Directory: directory,
    },
    signal,
  )
}

async function inspect(record, _directory, signal) {
  try {
    const inspection = await scheduler(
      'status',
      { Id: record.id },
      signal,
    )

    let status = 'unknown'

    if (inspection.owned) {
      switch (inspection.state) {
        case 2:
          status = 'starting'
          break

        case 4:
          status = 'running'
          break
      }
    }

    return {
      ...inspection,
      status,
    }
  } catch (error) {
    signal?.throwIfAborted()

    return {
      available: false,
      found: false,
      owned: false,
      status: 'unknown',
      reason: errorMessage(error),
    }
  }
}

async function terminate(record, _directory, signal) {
  const current = await inspect(
    record,
    _directory,
    signal,
  )

  if (
    !current.available ||
    !current.found ||
    !current.owned
  ) {
    throw new Error(
      'Cannot verify scheduled task ownership',
    )
  }

  return scheduler(
    'stop',
    { Id: record.id },
    signal,
    45000,
  )
}

export const windowsBackend = createManagedBackend({
  id: 'windows-task-scheduler',
  handle,
  probe,
  submit,
  inspect,
  terminate,
})
