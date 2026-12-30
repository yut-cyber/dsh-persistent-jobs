![dsh-persistent-jobs — Long tasks that survive closing DSH](assets/banner.png)

# dsh-persistent-jobs

**Long tasks that survive closing DSH.**

Start a training job, a data pipeline, or any long-running command from
DeepSeek Harness, close DSH, come back tomorrow, and ask the agent how it
went. The job keeps running in the background, and its status, logs, and
exit result are still there when you return.

> 中文简介：让长任务在关闭 DSH 后继续运行。任务由操作系统托管，
> 重新打开 DSH 后可以查看状态、日志，也可以手动停止。

## Why this exists

DSH runs local commands inside its own managed process scope. When DSH
exits, everything it started exits with it — including background jobs
started with `nohup`, `setsid`, or `Start-Process`. That is fine for
short commands, but painful for model training and other jobs that run
for hours.

This plugin hands a job you explicitly approve to the operating system
instead:

| | Linux | Windows | macOS |
|---|---|---|---|
| Managed by | systemd user service | Task Scheduler + Job Object | launchd user agent |
| Survives closing DSH | Yes | Yes | Yes |
| Survives logout | Only with `Linger=yes` | Not promised | Not promised |
| Survives reboot | No | No | No |
| Auto-restart on crash | No | No | No |

Ordinary commands are never intercepted. Only jobs you start through
this plugin become persistent.

## Install

Requires Node.js 22 or newer and a DSH build with tool approval support.

```bash
dsh plugin --profile web add github:yut-cyber/dsh-persistent-jobs
dsh --profile web --dump-config
```

The second command should list `dsh-persistent-jobs`. Restart DSH after
installing so the tools and the live panel load.

## Quick start

Persistent jobs are defined by **profiles** — commands you write down in
advance. The agent can only start a profile you configured; it cannot
invent a host command on its own. Starting and stopping a job always
asks for your approval first.

### 1. Create the profile file

| Platform | File |
|---|---|
| Linux / macOS | `~/.config/dsh-persistent-jobs/profiles.json` |
| Windows | `%LOCALAPPDATA%\dsh-persistent-jobs\config\profiles.json` |

Linux / macOS example:

```json
{
  "allowHostExecution": true,
  "profiles": {
    "train-model": {
      "cwd": "/home/alice/project",
      "argv": [
        "/home/alice/project/.venv/bin/python",
        "/home/alice/project/train.py",
        "--epochs", "100"
      ],
      "env": {
        "CUDA_VISIBLE_DEVICES": "0",
        "PYTHONUNBUFFERED": "1"
      }
    }
  }
}
```

Windows example:

```json
{
  "allowHostExecution": true,
  "profiles": {
    "train-model": {
      "cwd": "C:\\Users\\alice\\project",
      "argv": [
        "C:\\Users\\alice\\project\\.venv\\Scripts\\python.exe",
        "C:\\Users\\alice\\project\\train.py",
        "--epochs", "100"
      ],
      "env": {
        "PYTHONUNBUFFERED": "1"
      }
    }
  }
}
```

Rules that matter:

- `allowHostExecution` must be `true`, otherwise nothing runs.
- The executable (`argv[0]`) and `cwd` must be absolute paths.
- There is no shell: no pipes, redirects, or variable expansion.
  Write the command as an argument list, as above.
- Only a small allow-list of environment variables can be set
  (`PATH`, `LANG`, `CUDA_VISIBLE_DEVICES`, thread counts, Hugging Face
  cache paths, and a few others). Do not put API keys or passwords in
  `argv` or `env`.
- On Linux/macOS keep the file private (`chmod 600`, directory `700`).
  On Windows the file's ACL is checked and never modified for you.

### 2. Start a job

Ask the agent in plain language, for example:

> Start the `train-model` profile as a persistent job.

DSH shows an approval prompt with the exact command and directory.
Nothing starts until you approve. You can give the job a display name
so it is easy to recognise later.

### 3. Close DSH, come back, check

The job keeps running. In any later DSH session you can ask:

> List my persistent jobs. / Show the logs of that job. / Stop it.

Or use the **live panel**: a small floating panel in the bottom-right
of the DSH web client showing each job's status and elapsed time.
Click a job to see its latest log lines. Stopping from the panel asks
for a second confirmation click, and the panel only ever touches jobs
in this plugin's own registry.

## Tools

| Tool | What it does | Approval |
|---|---|---|
| `persistent_run` | Start a configured profile | Required |
| `persistent_list` | List jobs, backend status, and profiles | — |
| `persistent_status` | Status and exit result of one job | — |
| `persistent_logs` | Latest log output of one job | — |
| `persistent_stop` | Stop a job and its child processes | Required |

Job states: `starting`, `running`, `stopping`, `completed`, `failed`,
`stopped`, `unknown`. `unknown` means there is no verified final result
(for example after a power loss) — it is neither success nor failure.

Job records and logs are kept under
`~/.local/state/dsh-persistent-jobs/jobs/` on Linux/macOS and
`%LOCALAPPDATA%\dsh-persistent-jobs\state\jobs\` on Windows. Logs are
not rotated yet, so very chatty jobs can use real disk space.

## Safety model

- **You define what can run.** Only profiles in your `profiles.json`.
- **You approve every start and stop.** The approval shows the exact
  command before anything happens.
- **No privilege escalation.** Jobs run as your normal user account.
  No sudo/admin, no stored passwords, no automatic `Linger`.
- **Nothing starts by itself.** No logon/boot triggers, no restart
  after a crash or reboot. If the machine reboots, the job is gone and
  its record says so honestly.
- **Stopping reclaims the whole process tree**, not just the parent.

## Platform status

Honest status as of v0.2.3:

- **Linux** — mechanism verified end to end.
- **Windows / macOS** — implemented and syntax-checked, still being
  verified on real machines. If you try it, the checklist below is the
  fastest way to confirm your setup, and issue reports with your DSH
  version and the exact error are very welcome.

## Test checklist

Before trusting it with a real overnight job, run through this once
with a harmless profile (for example a script that prints a line every
few seconds and spawns a child process):

1. `dsh --profile web --dump-config` lists `dsh-persistent-jobs`.
2. `persistent_list` shows your profile and a healthy backend.
3. Rejecting the start approval creates no job.
4. Approving starts the job; logs grow in `persistent_logs` and in
   the live panel.
5. Close DSH completely. The job keeps running. Reopen DSH and find
   it again with `persistent_list`.
6. Stop it from the panel (two clicks) or with `persistent_stop`;
   confirm the child processes are gone too.
7. A job that finishes on its own records `completed` with exit code
   `0`; a failing one records `failed` with its exit code.

## License

[MIT](LICENSE) © 2026 田宇 (yut-cyber)
