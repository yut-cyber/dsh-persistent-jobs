param(
    [Parameter(Mandatory = $true)]
    [string]$Node,

    [Parameter(Mandatory = $true)]
    [string]$Runner,

    [Parameter(Mandatory = $true)]
    [string]$Directory
)

$ErrorActionPreference = "Stop"

$log = Join-Path $Directory "output.log"

try {
    Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;

public static class DshManagedJob
{
    private static IntPtr retainedHandle = IntPtr.Zero;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits
    {
        public BasicLimits BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    [DllImport(
        "kernel32.dll",
        CharSet = CharSet.Unicode,
        SetLastError = true
    )]
    private static extern IntPtr CreateJobObject(
        IntPtr attributes,
        string name
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(
        IntPtr job,
        int infoClass,
        ref ExtendedLimits info,
        uint infoLength
    );

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(
        IntPtr job,
        IntPtr process
    );

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(
        IntPtr handle
    );

    public static void AttachCurrentProcess()
    {
        if (retainedHandle != IntPtr.Zero)
        {
            throw new InvalidOperationException(
                "Job Object already initialized"
            );
        }

        IntPtr job = CreateJobObject(
            IntPtr.Zero,
            null
        );

        if (job == IntPtr.Zero)
        {
            throw new Win32Exception(
                Marshal.GetLastWin32Error()
            );
        }

        ExtendedLimits limits = new ExtendedLimits();

        // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        limits.BasicLimitInformation.LimitFlags = 0x00002000;

        bool configured = SetInformationJobObject(
            job,
            9, // JobObjectExtendedLimitInformation
            ref limits,
            (uint)Marshal.SizeOf(typeof(ExtendedLimits))
        );

        if (!configured)
        {
            int error = Marshal.GetLastWin32Error();

            CloseHandle(job);

            throw new Win32Exception(error);
        }

        bool attached = AssignProcessToJobObject(
            job,
            GetCurrentProcess()
        );

        if (!attached)
        {
            int error = Marshal.GetLastWin32Error();

            CloseHandle(job);

            throw new Win32Exception(error);
        }

        // Keep the handle alive throughout the worker lifetime.
        // Windows closes it when the worker process terminates.
        retainedHandle = job;
    }
}
'@

    [DshManagedJob]::AttachCurrentProcess()

    Add-Content -LiteralPath $log -Value `
        "[windows-worker] Managed Job Object established"

    & $Node $Runner $Directory

    $code = $LASTEXITCODE

    exit $code
}
catch {
    Add-Content -LiteralPath $log -Value `
        "[windows-worker] Startup refused: $($_.Exception.Message)"

    exit 1
}
