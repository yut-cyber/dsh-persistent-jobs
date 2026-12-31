![dsh-persistent-jobs — Close DSH. Your jobs keep running.](assets/banner.png)

# dsh-persistent-jobs

**Close DSH. Your jobs keep running.**

Run model training, data pipelines, and other long-running tasks from
DeepSeek Harness without keeping DSH open. Approved jobs are handed off
to the operating system, so you can close DSH, come back later, and
check their status, logs, and exit results.

> 中文简介：让长任务在关闭 DSH 后继续运行。任务由操作系统独立托管，
> 重新打开 DSH 即可查看状态、日志和退出结果，也可以手动停止任务。

DSH runs local commands inside its own managed process scope, so when
DSH exits, jobs it started exit with it — including background jobs
started with `nohup`, `setsid`, or `Start-Process`. This plugin hands
a job you explicitly approve to the operating system instead. Ordinary
commands are never intercepted; only jobs you start through this plugin
become persistent.

## Features

- **Persistent execution** — Keep long-running jobs alive after closing DSH.
- **Native OS backends** — Integrates with systemd, Task Scheduler, and launchd.
- **Session-independent tracking** — Check job status, logs, and exit results across DSH sessions.
- **Live job panel** — Monitor and manage jobs directly in the DSH web client.
- **Process tree cleanup** — Stop a job together with its child processes.
- **Approval-based execution** — Only configured profiles can run, with explicit user approval.
- **No privilege escalation** — Runs under your normal user account.

## How it works

![How it works: start a job with your approval, close DSH while it keeps running under the OS, reopen DSH to check results](assets/how-it-works.png)

## Installation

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

Start with a minimal demo profile to verify persistence works
(Linux / macOS):

```json
{
  "allowHostExecution": true,
  "profiles": {
    "demo": {
      "cwd": "/tmp",
      "argv": ["/bin/sleep", "300"]
    }
  }
}
```

Rules that matter:

- `allowHostExecution` must be `true`, otherwise nothing runs.
- The executable (`argv[0]`) and `cwd` must be absolute paths.
- No implicit shell invocation: no pipes, redirects, or variable
  expansion. Write the command as an argument list, as above.
- Only a small allow-list of environment variables can be set
  (`PATH`, `LANG`, `CUDA_VISIBLE_DEVICES`, thread counts, Hugging Face
  cache paths, and a few others). Do not put API keys or passwords in
  `argv` or `env` — and remember job logs can contain sensitive output
  too.
- On Linux/macOS keep the file private (`chmod 600`, directory `700`).
  On Windows the file's ACL is checked and never modified for you.

### 2. Start a job

Ask the agent in plain language:

> Start the `demo` profile as a persistent job.

DSH shows an approval prompt with the exact command and directory.
Nothing starts until you approve. You can give the job a display name
so it is easy to recognise later.

### 3. Close DSH, come back, check

Close DSH completely, reopen it, and ask:

> List my persistent jobs. / Show the logs of that job. / Stop it.

The demo job should still be running. Once that works, replace the demo
profile with a real one (see Example profiles below).

### Example profiles

Linux / macOS training job:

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

Windows training job:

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

## Live panel

A small floating panel in the bottom-right of the DSH web client shows
each job's status and elapsed time. Click a job to see its latest log
lines. Stopping from the panel asks for a second confirmation click,
and the panel only ever touches jobs in this plugin's own registry.

## Platform support

| Capability | Linux | Windows | macOS |
|---|---|---|---|
| Native backend | systemd user service | Task Scheduler + Job Object | launchd user agent |
| Survives closing DSH | Yes | Yes* | Yes* |
| Survives logout | Only with `Linger=yes` | Not guaranteed | Not guaranteed |
| Survives reboot | No | No | No |
| Auto-restart on crash | No | No | No |
| Runtime verification | Verified | Pending | Pending |

\* Implemented and syntax-checked; real-machine verification is still
pending. If you try it on Windows or macOS, the test checklist below is
the fastest way to confirm your setup, and issue reports are very
welcome (see Reporting issues).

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
`%LOCALAPPDATA%\dsh-persistent-jobs\state\jobs\` on Windows.

## Safety model

- **You define what can run.** Only profiles in your `profiles.json`.
- **You approve every start and stop.** The approval shows the exact
  command before anything happens.
- **No privilege escalation.** Jobs run as your normal user account.
  No sudo/admin, no stored passwords, no automatic `Linger`.
- **Nothing starts by itself.** No logon/boot triggers, no restart
  after a crash or reboot. If the machine reboots, job execution is
  interrupted, but its record is kept and says so honestly.
- **Stopping reclaims the whole process tree**, not just the parent
  (verified on Linux; design goal on Windows/macOS pending
  real-machine verification).

## Limitations

- Persistent jobs survive closing DSH, not shutting down or rebooting
  the machine.
- Logging out may terminate jobs, depending on the operating system
  and session configuration.
- Jobs are not automatically restarted after a crash.
- Only predefined profiles can be launched. Arbitrary agent-generated
  commands are not supported.
- Shell expansion, pipes, and redirects are not supported directly.
- Job logs are not currently rotated and may consume significant disk
  space. Clean up old job records under the state directory manually.
- Windows and macOS runtime verification is still pending.

## Test checklist

Before trusting it with a real overnight job, run through this once
with the demo profile (or any harmless profile that prints a line every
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

## Reporting issues

Please include:

- Operating system and version
- DSH version
- Plugin version
- Node.js version
- Backend status (from `persistent_list`)
- Error messages, with sensitive information removed

## License

[MIT](LICENSE) © 2026 田宇 (yut-cyber)
