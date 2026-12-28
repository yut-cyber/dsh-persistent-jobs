import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'node:path'

import {
  atomicWriteText,
  errorMessage,
} from './io.js'

import {
  createManagedBackend,
} from './managed-backend.js'

const execFileAsync = promisify(execFile)

const LAUNCHCTL = '/bin/launchctl'

const RUNNER = fileURLToPath(
  new URL('../runner.js', import.meta.url),
)

function domain() {
  if (
    process.platform !== 'darwin' ||
    typeof process.getuid !== 'function' ||
    process.getuid() === 0
  ) {
    throw new Error('A non-root macOS user is required')
  }

  return `gui/${process.getuid()}`
}

function handle(id) {
  return `io.dsh.pjob.${id}`
}

function target(record) {
  return `${domain()}/${record.handle}`
}

async function control(args, signal, timeout = 15000) {
  signal?.throwIfAborted()

  return execFileAsync(
    LAUNCHCTL,
    args,
    {
      encoding: 'utf8',
      timeout,
      signal,
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
    },
  )
}

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

function makePlist(record, directory) {
  const args = [
    process.execPath,
    RUNNER,
    directory,
  ]

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
"http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${xml(record.handle)}</string>

  <key>ProgramArguments</key>
  <array>
    ${args.map(
      (arg) => `<string>${xml(arg)}</string>`,
    ).join('\n    ')}
  </array>

  <key>WorkingDirectory</key>
  <string>${xml(directory)}</string>

  <key>RunAtLoad</key>
  <true/>

  <key>KeepAlive</key>
  <false/>

  <key>AbandonProcessGroup</key>
  <false/>

  <key>ExitTimeOut</key>
  <integer>30</integer>

  <key>Umask</key>
  <integer>63</integer>

  <key>StandardOutPath</key>
  <string>${xml(join(directory, 'output.log'))}</string>

  <key>StandardErrorPath</key>
  <string>${xml(join(directory, 'output.log'))}</string>
</dict>
</plist>
`
}

async function probe(signal) {
  try {
    const activeDomain = domain()

    await control(
      ['print', activeDomain],
      signal,
    )

    return {
      available: true,
      backend: 'launchd-user',
      domain: activeDomain,
      survivesDshExit: true,
      survivesLogout: false,
      survivesReboot: false,
      autoRestart: false,
    }
  } catch (error) {
    signal?.throwIfAborted()

    return {
      available: false,
      backend: 'launchd-user',
      reason: errorMessage(error),
    }
  }
}

async function submit(record, directory, signal) {
  const filename = join(directory, 'job.plist')

  await atomicWriteText(
    filename,
    makePlist(record, directory),
  )

  await control(
    [
      'bootstrap',
      domain(),
      filename,
    ],
    signal,
  )
}

async function inspect(record, directory, signal) {
  try {
    const { stdout } = await control(
      ['print', target(record)],
      signal,
    )

    const rawState = stdout.match(
      /^\s*state\s*=\s*(.+)$/m,
    )?.[1]?.trim()

    const rawPath = stdout.match(
      /^\s*path\s*=\s*(.+)$/m,
    )?.[1]?.trim()?.replace(/^"|"$/g, '')

    const expectedPath = join(
      directory,
      'job.plist',
    )

    const owned =
      typeof rawPath === 'string' &&
      normalize(rawPath) === normalize(expectedPath)

    const pid = stdout.match(
      /^\s*pid\s*=\s*(\d+)/m,
    )?.[1]

    let status = 'unknown'

    if (rawState === 'running' && pid) {
      status = 'running'
    } else if (
      rawState === 'spawn scheduled' ||
      rawState === 'spawned'
    ) {
      status = 'starting'
    }

    return {
      available: true,
      found: true,
      owned,
      status: owned ? status : 'unknown',
      state: rawState ?? null,
      pid: pid ? Number(pid) : null,
    }
  } catch (error) {
    signal?.throwIfAborted()

    const capabilities = await probe(signal)

    return {
      available: capabilities.available,
      found: false,
      owned: false,
      status: 'unknown',
      reason: errorMessage(error),
    }
  }
}

async function terminate(record, directory, signal) {
  const before = await inspect(
    record,
    directory,
    signal,
  )

  if (
    !before.available ||
    !before.found ||
    !before.owned
  ) {
    throw new Error(
      'Cannot verify launchd job ownership',
    )
  }

  const active =
    before.status === 'running' ||
    before.status === 'starting'

  await control(
    [
      'bootout',
      target(record),
    ],
    signal,
    45000,
  )

  return {
    confirmed: active,
  }
}

export const macosBackend = createManagedBackend({
  id: 'launchd-user',
  handle,
  probe,
  submit,
  inspect,
  terminate,
})
