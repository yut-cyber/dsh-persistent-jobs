import { defineTool } from '@deepseek-ai/dsh-tools'

import {
  loadProfile,
  listProfiles,
} from './lib/profiles.js'

import {
  probeBackend,
  startJob,
  loadJob,
  listJobs,
  getJobStatus,
  getJobLogs,
  stopJob,
} from './lib/backend.js'

import { registerPanelApi } from './lib/panel-api.js'

import {
  errorMessage,
  validateJobId,
} from './lib/io.js'

export const name = 'dsh-persistent-jobs'

export const inject = ['tools']

const MUTATING = new Set([
  'persistent_run',
  'persistent_stop',
])

const TTL = 15 * 60 * 1000

function output() {
  return {
    schema: {
      type: 'object',
      additionalProperties: true,
    },
    render: (_args, value) => [
      {
        type: 'text',
        text: JSON.stringify(value, null, 2),
      },
    ],
  }
}

function validateName(value) {
  if (value === undefined) {
    return undefined
  }

  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 100 ||
    /[\r\n\0]/.test(value)
  ) {
    throw new Error('Invalid job name')
  }

  return value.trim()
}

export function apply(ctx) {
  if (
    !['linux', 'darwin', 'win32'].includes(
      process.platform,
    )
  ) {
    return
  }

  registerPanelApi(ctx)

  const pending = new Map()

  function take(exec, name) {
    const entry = pending.get(exec.token)

    pending.delete(exec.token)

    if (
      !entry ||
      entry.tool !== name ||
      entry.expiresAt < Date.now()
    ) {
      throw new Error('Approval preparation missing or expired')
    }

    exec.signal?.throwIfAborted()

    return entry
  }

  ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      if (!MUTATING.has(exec.name)) {
        return next()
      }

      for (const [token, item] of pending) {
        if (item.expiresAt < Date.now()) {
          pending.delete(token)
        }
      }

      const decision = await next()

      if (
        decision.kind === 'deny' ||
        decision.kind === 'cancel'
      ) {
        return decision
      }

      if (
        decision.kind !== 'allow' &&
        decision.kind !== 'ask'
      ) {
        return {
          kind: 'deny',
          reason: 'Unknown upstream policy decision',
        }
      }

      try {
        exec.signal?.throwIfAborted()

        if (exec.name === 'persistent_run') {
          const profile = await loadProfile(
            exec.arguments.profile,
          )

          const jobName = validateName(
            exec.arguments.name,
          )

          const capabilities = await probeBackend(
            exec.signal,
          )

          if (!capabilities.available) {
            throw new Error(
              capabilities.reason || 'Backend unavailable',
            )
          }

          pending.set(exec.token, {
            tool: exec.name,
            profile,
            jobName,
            expiresAt: Date.now() + TTL,
          })

          return {
            kind: 'ask',
            reason: [
              'Start an independent persistent job?',
              `Backend: ${capabilities.backend}`,
              `Profile: ${profile.profile}`,
              `Command: ${JSON.stringify(profile.argv)}`,
              `Directory: ${profile.cwd}`,
              'The task uses the host OS execution context.',
              'It may continue after DSH exits.',
              'It does not automatically resume after reboot.',
              'No automatic restart or privilege elevation.',
              decision.reason
                ? `Upstream policy: ${decision.reason}`
                : '',
            ].filter(Boolean).join('\n'),
          }
        }

        const id = validateJobId(exec.arguments.id)
        const job = await loadJob(id)

        pending.set(exec.token, {
          tool: exec.name,
          id,
          expiresAt: Date.now() + TTL,
        })

        return {
          kind: 'ask',
          reason: [
            `Stop persistent job "${job.name}"?`,
            `Job ID: ${job.id}`,
            'Managed task processes may be terminated.',
            'Unsaved progress may be lost.',
            decision.reason
              ? `Upstream policy: ${decision.reason}`
              : '',
          ].filter(Boolean).join('\n'),
        }
      } catch (error) {
        pending.delete(exec.token)

        exec.signal?.throwIfAborted()

        return {
          kind: 'deny',
          reason: errorMessage(error),
        }
      }
    },
  )

  ctx.tools.guard((exec) => {
    if (!MUTATING.has(exec.name)) {
      return undefined
    }

    const item = pending.get(exec.token)

    if (
      !item ||
      item.tool !== exec.name ||
      item.expiresAt < Date.now()
    ) {
      return 'Persistent job approval preparation missing'
    }

    return undefined
  })

  ctx.on('tools/result', (exec) => {
    pending.delete(exec.token)
  })

  ctx.tools.register(
    defineTool({
      name: 'persistent_run',
      description:
        'Start an operator-configured persistent job with separate human approval.',

      host: 'independent',

      parameters: {
        profile: {
          type: 'string',
          required: true,
          description: 'Configured profile name',
        },
        name: {
          type: 'string',
          description: 'Optional display name',
        },
      },

      output: output(),

      async execute(_args, exec) {
        const item = take(exec, 'persistent_run')

        return startJob(
          item.profile,
          item.jobName,
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'persistent_list',
      description:
        'List persistent jobs, backend capabilities and configured profiles.',

      host: 'independent',

      parameters: {
        limit: {
          type: 'number',
          description: 'Maximum returned jobs, up to 50',
        },
      },

      output: output(),

      async execute(args, exec) {
        const capabilities = await probeBackend(
          exec.signal,
        )

        const jobs = await listJobs(
          exec.signal,
          args.limit ?? 20,
        )

        let profiles = []
        let profileError = null

        try {
          profiles = await listProfiles()
        } catch (error) {
          profileError = errorMessage(error)
        }

        return {
          ...jobs,
          capabilities,
          profiles,
          profileError,
        }
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'persistent_status',
      description:
        'Query a persistent job status and retained exit result.',

      host: 'independent',

      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'Registered job UUID',
        },
      },

      output: output(),

      async execute(args, exec) {
        return getJobStatus(
          validateJobId(args.id),
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'persistent_logs',
      description:
        'Read the bounded log tail of a registered persistent job.',

      host: 'independent',

      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'Registered job UUID',
        },
        bytes: {
          type: 'number',
          description: 'Maximum bytes, up to 262144',
        },
      },

      output: output(),

      async execute(args, exec) {
        return getJobLogs(
          validateJobId(args.id),
          args.bytes ?? 65536,
          exec.signal,
        )
      },
    }),
  )

  ctx.tools.register(
    defineTool({
      name: 'persistent_stop',
      description:
        'Stop a registered persistent job with human approval.',

      host: 'independent',

      parameters: {
        id: {
          type: 'string',
          required: true,
          description: 'Registered job UUID',
        },
      },

      output: output(),

      async execute(_args, exec) {
        const item = take(exec, 'persistent_stop')

        return stopJob(
          item.id,
          exec.signal,
        )
      },
    }),
  )
}
