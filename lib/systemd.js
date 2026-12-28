import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  mkdir,
  readdir,
} from 'node:fs/promises'

import {
  atomicWriteJson,
  readPrivateJson,
  readOptionalJson,
  readLogTail,
  ensurePrivateDir,
  validateJobId,
  errorMessage,
} from './io.js'

const execFileAsync = promisify(execFile)

const SYSTEMD_RUN = '/usr/bin/systemd-run'
const SYSTEMCTL = '/usr/bin/systemctl'

const RUNNER = fileURLToPath(
  new URL('../runner.js', import.meta.url),
)

export const STATE_DIR = join(
  homedir(),
  '.local',
  'state',
  'dsh-persistent-jobs',
)

export const JOBS_DIR = join(STATE_DIR, 'jobs')

function unitName(id) {
  return `dsh-pjob-${validateJobId(id)}.service`
}

function unitDescription(id) {
  return `DSH Persistent Job ${validateJobId(id)}`
}

function jobDirectory(id) {
  return join(JOBS_DIR, validateJobId(id))
}

function checkPlatform() {
  if (process.platform !== 'linux') {
    throw new Error('This backend requires Linux')
  }

  if (
    typeof process.getuid === 'function' &&
    process.getuid() === 0
  ) {
    throw new Error(
      'Running persistent jobs as root is not supported',
    )
  }
}

async function initialize() {
  checkPlatform()

  await ensurePrivateDir(STATE_DIR)
  await ensurePrivateDir(JOBS_DIR)
}

async function runControlCommand(
  executable,
  args,
  signal,
  timeout = 15000,
) {
  signal?.throwIfAborted()

  return execFileAsync(executable, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer: 1024 * 1024,
    signal,
    shell: false,
    windowsHide: true,
  })
}

function parseProperties(text) {
  const result = {}

  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf('=')

    if (index !== -1) {
      result[line.slice(0, index)] =
        line.slice(index + 1)
    }
  }

  return result
}

function publicJob(job) {
  return {
    id: job.id,
    name: job.name,
    profile: job.profile,
    cwd: job.cwd,
    unit: job.unit,
    createdAt: job.createdAt,
    backend: 'systemd-user',
    survivesDshExit: true,
    survivesReboot: false,
    autoRestart: false,
  }
}

async function inspectUnit(id, signal) {
  const args = [
    '--user',
    '--no-pager',
    'show',
    unitName(id),
    '--property=LoadState',
    '--property=ActiveState',
    '--property=SubState',
    '--property=Description',
    '--property=Transient',
    '--property=Result',
    '--property=ExecMainStatus',
  ]

  let properties

  try {
    const { stdout } = await runControlCommand(
      SYSTEMCTL,
      args,
      signal,
    )

    properties = parseProperties(stdout)
  } catch (error) {
    signal?.throwIfAborted()

    properties = parseProperties(error.stdout)

    if (properties.LoadState !== 'not-found') {
      return {
        available: false,
        found: false,
        matches: false,
        error: errorMessage(error),
      }
    }
  }

  if (properties.LoadState === 'not-found') {
    return {
      available: true,
      found: false,
      matches: false,
      properties,
    }
  }

  const matches =
    properties.Description === unitDescription(id) &&
    properties.Transient === 'yes'

  return {
    available: true,
    found: true,
    matches,
    properties,
  }
}

function checkSystemdArgument(value) {
  if (
    typeof value !== 'string' ||
    /[\0\r\n$%]/.test(value)
  ) {
    throw new Error(
      'Unsupported character in systemd launcher path',
    )
  }

  return value
}

export async function loadJob(id) {
  await initialize()

  const directory = jobDirectory(id)

  await ensurePrivateDir(directory)

  const job = await readPrivateJson(
    join(directory, 'job.json'),
  )

  if (
    job.id !== id ||
    job.unit !== unitName(id)
  ) {
    throw new Error('Job registry identity mismatch')
  }

  return job
}

export async function startJob(profile, name, signal) {
  await initialize()

  signal?.throwIfAborted()

  const id = randomUUID()

  const directory = jobDirectory(id)

  await mkdir(directory, {
    mode: 0o700,
  })

  const record = {
    schemaVersion: 1,
    id,
    unit: unitName(id),
    name: name || profile.profile,
    profile: profile.profile,
    argv: [...profile.argv],
    cwd: profile.cwd,
    env: { ...profile.env },
    createdAt: new Date().toISOString(),
  }

  await atomicWriteJson(
    join(directory, 'job.json'),
    record,
  )

  const command = [
    '--user',
    `--unit=${record.unit}`,
    `--description=${unitDescription(id)}`,
    '--service-type=exec',
    '--property=Restart=no',
    '--property=KillMode=control-group',
    '--property=TimeoutStopSec=30s',
    '--property=NoNewPrivileges=yes',
    '--property=UMask=0077',
    '--',
    checkSystemdArgument(process.execPath),
    checkSystemdArgument(RUNNER),
    checkSystemdArgument(directory),
  ]

  try {
    await runControlCommand(
      SYSTEMD_RUN,
      command,
      signal,
    )

    await atomicWriteJson(
      join(directory, 'launch.json'),
      {
        status: 'submitted',
        submittedAt: new Date().toISOString(),
        error: null,
      },
    )
  } catch (error) {
    // A failed or interrupted submission is not proof
    // that systemd never started the unit.
    await atomicWriteJson(
      join(directory, 'launch.json'),
      {
        status: 'uncertain',
        submittedAt: new Date().toISOString(),
        error: errorMessage(error),
      },
    )

    signal?.throwIfAborted()

    return {
      ...publicJob(record),
      status: 'unknown',
      error: errorMessage(error),
      message:
        'Submission outcome is uncertain. Query this job ID before retrying.',
    }
  }

  return getJobStatus(id, signal)
}

export async function getJobStatus(id, signal) {
  const job = await loadJob(id)

  const directory = jobDirectory(id)

  const result = await readOptionalJson(
    join(directory, 'result.json'),
  )

  const launch = await readOptionalJson(
    join(directory, 'launch.json'),
  )

  if (result) {
    if (result.id !== id) {
      throw new Error('Job result identity mismatch')
    }

    return {
      ...publicJob(job),
      status: result.status,
      result,
      launch,
    }
  }

  const unit = await inspectUnit(id, signal)

  if (!unit.available) {
    return {
      ...publicJob(job),
      status: 'unknown',
      reason: 'systemd user manager unavailable',
      launch,
    }
  }

  if (!unit.found) {
    return {
      ...publicJob(job),
      status: 'unknown',
      reason: 'Unit is absent and no exit result exists',
      launch,
    }
  }

  if (!unit.matches) {
    return {
      ...publicJob(job),
      status: 'unknown',
      reason: 'Unit identity could not be verified',
      launch,
    }
  }

  let status = 'unknown'

  switch (unit.properties.ActiveState) {
    case 'active':
      status = 'running'
      break

    case 'activating':
      status = 'starting'
      break

    case 'deactivating':
      status = 'stopping'
      break
  }

  return {
    ...publicJob(job),
    status,
    systemd: unit.properties,
    launch,
  }
}

export async function listJobs(
  signal,
  requestedLimit = 20,
) {
  await initialize()

  signal?.throwIfAborted()

  const limit = Math.max(
    1,
    Math.min(50, Math.floor(Number(requestedLimit) || 20)),
  )

  const entries = await readdir(JOBS_DIR, {
    withFileTypes: true,
  })

  const records = []

  for (const entry of entries) {
    signal?.throwIfAborted()

    if (!entry.isDirectory()) {
      continue
    }

    try {
      validateJobId(entry.name)

      const record = await loadJob(entry.name)

      records.push(record)
    } catch {
      // Ignore entries that are not valid job records.
    }
  }

  records.sort(
    (a, b) => b.createdAt.localeCompare(a.createdAt),
  )

  const jobs = []

  for (const record of records.slice(0, limit)) {
    signal?.throwIfAborted()

    jobs.push(
      await getJobStatus(record.id, signal),
    )
  }

  return {
    total: records.length,
    returned: jobs.length,
    jobs,
  }
}

export async function getJobLogs(
  id,
  bytes = 65536,
  signal,
) {
  const job = await loadJob(id)

  signal?.throwIfAborted()

  const log = await readLogTail(
    join(jobDirectory(id), 'output.log'),
    bytes,
  )

  return {
    id,
    name: job.name,
    ...log,
  }
}

export async function stopJob(id, signal) {
  await loadJob(id)

  const current = await getJobStatus(id, signal)

  if (
    current.status === 'completed' ||
    current.status === 'failed' ||
    current.status === 'stopped'
  ) {
    return current
  }

  const unit = await inspectUnit(id, signal)

  if (!unit.available || !unit.found) {
    throw new Error(
      'Cannot stop job: systemd unit is unavailable',
    )
  }

  if (!unit.matches) {
    throw new Error(
      'Cannot stop job: systemd unit identity mismatch',
    )
  }

  await runControlCommand(
    SYSTEMCTL,
    [
      '--user',
      'stop',
      unitName(id),
    ],
    signal,
    45000,
  )

  return getJobStatus(id, signal)
}
