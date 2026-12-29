# dsh-persistent-jobs

**Cross-session persistent jobs for DeepSeek Harness: start a long task today, close DSH, come back tomorrow and let the agent check on it.**

DSH runs local commands inside its own managed subprocess scope (a systemd
transient scope on Linux, a Job Object on Windows). `setsid`/`nohup`/
`Start-Process` cannot reliably escape that management, so closing DSH kills
every descendant — including background training jobs. This plugin hands
explicitly-chosen long tasks to an independent OS-managed service instead, and
keeps a persistent registry so later sessions can discover, inspect, and stop
them.

## How is this different from background mode?

| Mode | Lifecycle |
|---|---|
| Foreground | Current tool call |
| Background (`run_in_background`) | DSH host / session — dies when DSH exits |
| **Persistent (this plugin)** | Independent OS-managed service — survives DSH exit |

Ordinary bash is never intercepted. Persistent execution is explicit,
confirmation-gated, and only runs operator-configured task profiles
(`profiles.json`) — never arbitrary model-generated host commands. Detaching
from the DSH lifecycle does not detach from sandbox policy: no sudo/admin, no
automatic Linger, no credential inheritance.

## Platforms

One unified backend interface (`probe/start/status/logs/stop/list/load`),
dispatched by platform in `lib/backend.js`:

| | Linux | Windows | macOS |
|---|---|---|---|
| Backend | systemd user transient service | Task Scheduler on-demand task + worker Job Object | launchd user GUI-domain agent |
| Survives DSH exit | yes (mechanism verified) | designed, **pending real-machine test** | designed, **pending real-machine test** |
| Process-tree reclaim | cgroup (`KillMode=control-group`) | worker Job Object (`KILL_ON_JOB_CLOSE`); refuses to start if it cannot be established | launchd process group |
| Survives logout | only with `Linger=yes` (never enabled automatically) | not promised (InteractiveToken, no stored password) | not promised (GUI session) |
| Survives reboot / auto-restart / checkpoint resume | no | no | no |

Windows does not use `CREATE_BREAKAWAY_FROM_JOB` and does not modify DSH's own
Job Object: the Task Scheduler service starts the task independently, then the
worker (`lib/windows/worker.ps1`) creates its own Job Object to manage the
process tree. If that management scope cannot be established, the job refuses
to start rather than running unmanaged. No triggers are created, so nothing
starts at logon or boot.

## Tools

- `persistent_run` — start a configured profile (`profile`, optional `name`); requires human approval
- `persistent_list` — list jobs across sessions + configured profiles
- `persistent_status` — status and durable exit result by job id
- `persistent_logs` — bounded tail of a job log
- `persistent_stop` — stop the whole managed process range; requires human approval

Job states: `starting / running / stopping / completed / failed / stopped /
unknown`. `unknown` means no verified final result exists (e.g. SIGKILL,
crash, power loss) and must not be read as success or failure.


## Live panel (0.2.1)

The web client registers a floating panel in the `shell.overlay` slot
(bottom-right, collapsible). It polls the host bridge
`/api/dsh-persistent-jobs` (registered on `ctx.webServer` when present;
headless profiles simply skip it) every 2s while expanded / 5s collapsed
and shows each job's status, elapsed duration, and — on click — a live
log tail. Stopping from the panel is a two-step confirmation
(Stop → Confirm stop) and only ever stops jobs in this plugin's own
registry; starting jobs still goes through `persistent_run` with its
approval flow. The panel follows the DSH theme via `--dsw-alias-*`
tokens. If the bridge is unavailable the panel says so instead of
showing stale data.

## Configuration

Profiles are trusted, operator-managed configuration. The plugin only runs
profiles listed here, with absolute executable and working-directory paths,
no shell expansion, and a minimal allow-listed environment.

| Platform | `profiles.json` location |
|---|---|
| Linux / macOS | `~/.config/dsh-persistent-jobs/profiles.json` (mode `0600`, dir `0700`) |
| Windows | `%LOCALAPPDATA%\dsh-persistent-jobs\config\profiles.json` (ACL checked, never auto-modified) |

```json
{
  "allowHostExecution": true,
  "profiles": {
    "train-model": {
      "cwd": "/home/alice/project",
      "argv": ["/home/alice/project/.venv/bin/python", "/home/alice/project/train.py", "--epochs", "100"],
      "env": { "CUDA_VISIBLE_DEVICES": "0", "PYTHONUNBUFFERED": "1" }
    }
  }
}
```

Job records, submission record, exit result, and output log live under
`~/.local/state/dsh-persistent-jobs/jobs/<job-id>/` (Linux/macOS) or
`%LOCALAPPDATA%\dsh-persistent-jobs\state\jobs\<job-id>\` (Windows). JSON
records are written atomically (temp file + fsync + rename), one directory per
job. Logs are not rotated in 0.2.x — watch disk space on long jobs. Do not put
API keys or passwords in `argv` or profile `env`.

## Install

```bash
dsh plugin --profile web add github:yut-cyber/dsh-persistent-jobs
dsh --profile web --dump-config   # should list the dsh-persistent-jobs entry
```

Requirements: Node.js ≥ 22, DSH with `defineTool` + `tools/pre-execute`
approval support, a non-root/non-admin user account, and a running systemd
user manager (Linux) / Task Scheduler (Windows) / launchd GUI domain (macOS).

## Acceptance checklist

Run these on each platform before trusting it with real training. Windows and
macOS backends are **not yet verified on real machines** — the three
highest-risk checks are Task Scheduler registration permission for the current
user, worker Job Object creation + full process-tree reclaim on stop, and
`launchctl print` output parsing on the target macOS version.

1. All JS files pass `npm run check`; plugin appears in `dsh --dump-config`.
2. `persistent_list` returns jobs and configured profiles.
3. Rejecting the approval creates no service/task/agent.
4. A smoke profile (prints ticks, spawns a child process) starts and logs grow.
5. Closing DSH leaves the job running; reopening DSH rediscovers it via
   `persistent_list` and `persistent_logs` shows new output.
6. `persistent_stop` terminates the job **and its child processes**
   (Linux: `systemctl --user status dsh-pjob-<id>.service`;
   Windows: `Get-ScheduledTask -TaskName "DSH-PJOB-*"` and no orphan child;
   macOS: `launchctl print gui/$(id -u)/<label>` gone).
7. A success profile records `{"status":"completed","exitCode":0}` and a
   failure profile records a non-zero exit code, readable after the OS unit
   itself has been collected.
8. Nothing auto-starts at logon/boot; no auto-restart after a crash.
9. Panel: badge counts running jobs, durations tick, log tail updates, Stop requires the second confirmation click.

## License

[MIT](LICENSE) © 2026 田宇 (yut-cyber)
