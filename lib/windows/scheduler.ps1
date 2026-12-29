param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("probe", "start", "status", "stop")]
    [string]$Operation,

    [string]$Id,

    [string]$Node,

    [string]$Runner,

    [string]$Worker,

    [string]$Directory
)

$ErrorActionPreference = "Stop"

function Emit-Json($value) {
    $value | ConvertTo-Json -Depth 8 -Compress
}

function Quote-PathArgument([string]$value) {
    if (
        [string]::IsNullOrEmpty($value) -or
        $value.Contains('"') -or
        $value.Contains("`r") -or
        $value.Contains("`n") -or
        $value.EndsWith('\')
    ) {
        throw "Unsupported launcher path"
    }

    return '"' + $value + '"'
}

$service = New-Object -ComObject "Schedule.Service"

$service.Connect()

$folder = $service.GetFolder("\")

if ($Operation -eq "probe") {
    Emit-Json @{
        available = $true
        backend = "windows-task-scheduler"
        currentUser = (
            [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        )
    }

    exit 0
}

if (
    $Id -notmatch `
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
) {
    throw "Invalid job ID"
}

$taskName = "DSH-PJOB-$Id"

$description = "DSH Persistent Job $Id"

$currentUser = `
    [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$powerShellPath = Join-Path `
    $env:SystemRoot `
    "System32\WindowsPowerShell\v1.0\powershell.exe"

function Get-RegisteredTask {
    try {
        return $folder.GetTask($taskName)
    }
    catch {
        # HRESULT 0x80070002: file/task not found.
        if ($_.Exception.HResult -eq -2147024894) {
            return $null
        }

        throw
    }
}

function Test-Ownership($task) {
    $definition = $task.Definition

    return (
        $definition.RegistrationInfo.Description -eq $description -and
        $definition.Triggers.Count -eq 0 -and
        $definition.Actions.Count -eq 1 -and
        $definition.Principal.LogonType -eq 3 -and
        $definition.Principal.RunLevel -eq 0 -and
        $definition.Actions.Item(1).Path -ieq $powerShellPath
    )
}

if ($Operation -eq "start") {
    if (
        -not $Node -or
        -not $Runner -or
        -not $Worker -or
        -not $Directory
    ) {
        throw "Missing task launcher parameters"
    }

    $definition = $service.NewTask(0)

    $definition.RegistrationInfo.Description = $description

    $definition.Principal.UserId = $currentUser

    # TASK_LOGON_INTERACTIVE_TOKEN
    $definition.Principal.LogonType = 3

    # TASK_RUNLEVEL_LUA
    $definition.Principal.RunLevel = 0

    $settings = $definition.Settings

    $settings.Enabled = $true
    $settings.Hidden = $false
    $settings.AllowDemandStart = $true
    $settings.AllowHardTerminate = $true
    $settings.RunOnlyIfIdle = $false
    $settings.DisallowStartIfOnBatteries = $false
    $settings.StopIfGoingOnBatteries = $false
    $settings.StartWhenAvailable = $false
    $settings.WakeToRun = $false

    # No automatic timeout imposed by Task Scheduler.
    $settings.ExecutionTimeLimit = "PT0S"

    # TASK_INSTANCES_IGNORE_NEW
    $settings.MultipleInstances = 2

    # TASK_ACTION_EXEC
    $action = $definition.Actions.Create(0)

    $action.Path = $powerShellPath

    $action.WorkingDirectory = $Directory

    $action.Arguments = (
        "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File " +
        (Quote-PathArgument $Worker) +
        " -Node " +
        (Quote-PathArgument $Node) +
        " -Runner " +
        (Quote-PathArgument $Runner) +
        " -Directory " +
        (Quote-PathArgument $Directory)
    )

    # TASK_CREATE = 2.
    # Do not overwrite an existing registered task.
    $task = $folder.RegisterTaskDefinition(
        $taskName,
        $definition,
        2,
        $currentUser,
        $null,
        3,
        $null
    )

    $running = $task.Run($null)

    Emit-Json @{
        submitted = $true
        taskName = $taskName
        instanceGuid = [string]$running.InstanceGuid
    }

    exit 0
}

$task = Get-RegisteredTask

if ($null -eq $task) {
    Emit-Json @{
        available = $true
        found = $false
        owned = $false
    }

    exit 0
}

$owned = Test-Ownership $task

if ($Operation -eq "status") {
    Emit-Json @{
        available = $true
        found = $true
        owned = $owned
        state = [int]$task.State
        lastTaskResult = [long]$task.LastTaskResult
    }

    exit 0
}

if ($Operation -eq "stop") {
    if (-not $owned) {
        throw "Task identity could not be verified"
    }

    $initialState = [int]$task.State

    # 2 = TASK_STATE_QUEUED
    # 4 = TASK_STATE_RUNNING
    if ($initialState -ne 2 -and $initialState -ne 4) {
        Emit-Json @{
            confirmed = $false
            reason = "Task is not active"
        }

        exit 0
    }

    $task.Stop(0)

    $deadline = (Get-Date).AddSeconds(30)

    do {
        Start-Sleep -Milliseconds 250

        $task = Get-RegisteredTask

        if ($null -eq $task) {
            throw "Task disappeared during stop confirmation"
        }

        $state = [int]$task.State

        if ($state -ne 2 -and $state -ne 4) {
            Emit-Json @{
                confirmed = $true
                state = $state
            }

            exit 0
        }
    } while ((Get-Date) -lt $deadline)

    throw "Timed out waiting for Scheduler stop"
}

throw "Unsupported operation"
