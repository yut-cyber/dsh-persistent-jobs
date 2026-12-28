import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import * as linux from './systemd.js'

import { macosBackend } from './macos.js'
import { windowsBackend } from './windows.js'

import { errorMessage } from './io.js'

const execFileAsync = promisify(execFile)

/**
 * @typedef {Object} PersistentJobBackend
 *
 * @property {string} id
 * @property {Function} probe
 * @property {Function} start
 * @property {Function} status
 * @property {Function} logs
 * @property {Function} stop
 * @property {Function} list
 * @property {Function} load
 */

const linuxBackend = {
  id: 'systemd-user',

  async probe(signal) {
    try {
      if (process.getuid?.() === 0) {
        throw new Error('Root execution is not supported')
      }

      await execFileAsync(
        '/usr/bin/systemctl',
        [
          '--user',
          '--no-pager',
          '--no-legend',
          'list-units',
          '--type=service',
        ],
        {
          signal,
          timeout: 15000,
          maxBuffer: 4 * 1024 * 1024,
        },
      )

      return {
        available: true,
        backend: 'systemd-user',
        survivesDshExit: true,
        survivesLogout: 'depends-on-linger',
        survivesReboot: false,
        autoRestart: false,
      }
    } catch (error) {
      signal?.throwIfAborted()

      return {
        available: false,
        backend: 'systemd-user',
        reason: errorMessage(error),
      }
    }
  },

  start: linux.startJob,
  status: linux.getJobStatus,
  logs: linux.getJobLogs,
  stop: linux.stopJob,
  list: linux.listJobs,
  load: linux.loadJob,
}

/**
 * @returns {PersistentJobBackend}
 */
export function getBackend(platform = process.platform) {
  switch (platform) {
    case 'linux':
      return linuxBackend

    case 'darwin':
      return macosBackend

    case 'win32':
      return windowsBackend

    default:
      throw new Error(
        `Unsupported persistent job platform: ${platform}`,
      )
  }
}

export function probeBackend(signal) {
  return getBackend().probe(signal)
}

export function startJob(profile, name, signal) {
  return getBackend().start(
    profile,
    name,
    signal,
  )
}

export function getJobStatus(id, signal) {
  return getBackend().status(id, signal)
}

export function getJobLogs(id, bytes, signal) {
  return getBackend().logs(id, bytes, signal)
}

export function stopJob(id, signal) {
  return getBackend().stop(id, signal)
}

export function listJobs(signal, limit) {
  return getBackend().list(signal, limit)
}

export function loadJob(id) {
  return getBackend().load(id)
}
