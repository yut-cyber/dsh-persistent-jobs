import { homedir } from 'node:os'
import { join } from 'node:path'

const home = homedir()

const windowsBase = join(
  process.env.LOCALAPPDATA ||
    join(home, 'AppData', 'Local'),
  'dsh-persistent-jobs',
)

export const CONFIG_DIR =
  process.platform === 'win32'
    ? join(windowsBase, 'config')
    : join(home, '.config', 'dsh-persistent-jobs')

export const STATE_DIR =
  process.platform === 'win32'
    ? join(windowsBase, 'state')
    : join(home, '.local', 'state', 'dsh-persistent-jobs')

export const JOBS_DIR = join(STATE_DIR, 'jobs')

export const PROFILES_FILE = join(
  CONFIG_DIR,
  'profiles.json',
)

export const POWERSHELL = join(
  process.env.SystemRoot || 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
)
