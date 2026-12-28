import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { join, basename } from 'node:path'

import {
  readPrivateJson,
  atomicWriteJson,
  validateJobId,
  errorMessage,
} from './lib/io.js'

process.umask(0o077)

async function main() {
  const directory = process.argv[2]

  if (!directory) {
    throw new Error('Missing job directory')
  }

  const id = validateJobId(basename(directory))

  const record = await readPrivateJson(
    join(directory, 'job.json'),
  )

  if (record.id !== id) {
    throw new Error('Job identity mismatch')
  }

  if (
    !Array.isArray(record.argv) ||
    record.argv.length === 0
  ) {
    throw new Error('Invalid job command')
  }

  // Never execute the same job twice.
  let claim

  try {
    claim = await open(
      join(directory, 'started.flag'),
      'wx',
      0o600,
    )

    await claim.writeFile(
      new Date().toISOString(),
      'utf8',
    )

    await claim.sync()
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new Error('Job has already been started')
    }

    throw error
  } finally {
    if (claim) {
      await claim.close()
    }
  }

  const startedAt = new Date().toISOString()

  let child
  let logHandle
  let requestedSignal = null
  let result

  function forwardSignal(signal) {
    requestedSignal ??= signal

    if (child && child.exitCode === null) {
      try {
        child.kill(signal)
      } catch {
        // The platform backend owns final process cleanup.
      }
    }
  }

  const onTerm = () => forwardSignal('SIGTERM')
  const onInt = () => forwardSignal('SIGINT')

  process.on('SIGTERM', onTerm)
  process.on('SIGINT', onInt)

  try {
    logHandle = await open(
      join(directory, 'output.log'),
      'a',
      0o600,
    )

    await logHandle.write(
      `[persistent-job] started ${startedAt}\n`,
    )

    child = spawn(
      record.argv[0],
      record.argv.slice(1),
      {
        cwd: record.cwd,
        env: record.env,
        shell: false,
        detached: false,
        windowsHide: true,
        stdio: [
          'ignore',
          logHandle.fd,
          logHandle.fd,
        ],
      },
    )

    if (requestedSignal) {
      child.kill(requestedSignal)
    }

    const outcome = await new Promise((resolve) => {
      let settled = false

      function finish(value) {
        if (!settled) {
          settled = true
          resolve(value)
        }
      }

      child.once('error', (error) => {
        finish({
          exitCode: null,
          signal: null,
          error: errorMessage(error),
        })
      })

      child.once('close', (code, signal) => {
        finish({
          exitCode: code,
          signal,
          error: null,
        })
      })
    })

    const status = requestedSignal
      ? 'stopped'
      : outcome.exitCode === 0 && !outcome.error
        ? 'completed'
        : 'failed'

    result = {
      id,
      status,
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      requestedSignal,
      error: outcome.error,
    }

    await logHandle.write(
      `\n[persistent-job] finished: ${status}\n`,
    )
  } catch (error) {
    result = {
      id,
      status: 'failed',
      startedAt,
      finishedAt: new Date().toISOString(),
      exitCode: null,
      signal: null,
      error: errorMessage(error),
      requestedSignal,
    }
  } finally {
    if (logHandle) {
      await logHandle.close().catch(() => {})
    }

    process.removeListener('SIGTERM', onTerm)
    process.removeListener('SIGINT', onInt)
  }

  await atomicWriteJson(
    join(directory, 'result.json'),
    result,
  )

  process.exitCode =
    result.status === 'completed' ? 0 : 1
}

main().catch((error) => {
  console.error('[persistent-job runner]', error)
  process.exitCode = 1
})
