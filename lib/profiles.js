import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import {
  access,
  realpath,
  stat,
} from 'node:fs/promises'

import { constants } from 'node:fs'

import { PROFILES_FILE } from './paths.js'

import {
  readPrivateJson,
  assertWindowsPrivate,
} from './io.js'

export { PROFILES_FILE }

const ALLOWED_ENV = new Set([
  'PATH',
  'LANG',
  'LC_ALL',
  'CUDA_VISIBLE_DEVICES',
  'OMP_NUM_THREADS',
  'MKL_NUM_THREADS',
  'OPENBLAS_NUM_THREADS',
  'PYTHONUNBUFFERED',
  'HF_HOME',
  'HF_HUB_CACHE',
  'TRANSFORMERS_CACHE',
])

function baseEnvironment() {
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows'

    return {
      SystemRoot: root,
      WINDIR: root,
      USERPROFILE: homedir(),
      TEMP: process.env.TEMP || join(root, 'Temp'),
      TMP: process.env.TMP || join(root, 'Temp'),
      PATH: [
        join(root, 'System32'),
        root,
      ].join(';'),
      PYTHONUNBUFFERED: '1',
    }
  }

  return {
    HOME: homedir(),
    PATH: process.platform === 'darwin'
      ? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
      : '/usr/local/bin:/usr/bin:/bin',
    PYTHONUNBUFFERED: '1',
    LANG: process.platform === 'darwin'
      ? 'en_US.UTF-8'
      : 'C.UTF-8',
  }
}

async function loadConfig() {
  await assertWindowsPrivate(PROFILES_FILE)

  const config = await readPrivateJson(PROFILES_FILE)

  if (config.allowHostExecution !== true) {
    throw new Error('Host execution is disabled')
  }

  return config
}

function validateString(value, label) {
  if (
    typeof value !== 'string' ||
    value.length > 8192 ||
    value.includes('\0')
  ) {
    throw new Error(`Invalid ${label}`)
  }

  return value
}

export async function loadProfile(name) {
  if (
    typeof name !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(name)
  ) {
    throw new Error('Invalid profile name')
  }

  const config = await loadConfig()

  if (!Object.hasOwn(config.profiles ?? {}, name)) {
    throw new Error(`Unknown profile: ${name}`)
  }

  const source = config.profiles[name]

  if (
    !source ||
    !Array.isArray(source.argv) ||
    source.argv.length < 1 ||
    source.argv.length > 128
  ) {
    throw new Error('Invalid profile argv')
  }

  const argv = source.argv.map(
    (value, index) => validateString(value, `argv[${index}]`),
  )

  if (!isAbsolute(argv[0])) {
    throw new Error('Executable must be absolute')
  }

  argv[0] = await realpath(argv[0])

  await access(argv[0], constants.X_OK)

  if (!(await stat(argv[0])).isFile()) {
    throw new Error('Executable is not a regular file')
  }

  if (
    typeof source.cwd !== 'string' ||
    !isAbsolute(source.cwd)
  ) {
    throw new Error('Working directory must be absolute')
  }

  const cwd = await realpath(source.cwd)

  if (!(await stat(cwd)).isDirectory()) {
    throw new Error('Working directory is invalid')
  }

  const env = baseEnvironment()

  const custom = source.env ?? {}

  if (
    typeof custom !== 'object' ||
    custom === null ||
    Array.isArray(custom)
  ) {
    throw new Error('Profile env must be an object')
  }

  for (const [key, value] of Object.entries(custom)) {
    if (!ALLOWED_ENV.has(key)) {
      throw new Error(`Environment variable not allowed: ${key}`)
    }

    env[key] = validateString(value, `env.${key}`)
  }

  return {
    profile: name,
    argv,
    cwd,
    env,
  }
}

export async function listProfiles() {
  const config = await loadConfig()

  return Object.keys(config.profiles ?? {})
    .filter(
      (name) => /^[a-zA-Z0-9_-]{1,64}$/.test(name),
    )
    .sort()
}
