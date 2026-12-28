param(
    [Parameter(Mandatory = $true)]
    [string]$LiteralPath
)

$ErrorActionPreference = "Stop"

$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()

$currentSid = $identity.User.Value

$allowed = @(
    $currentSid,
    "S-1-5-18",
    "S-1-5-32-544"
)

$acl = Get-Acl -LiteralPath $LiteralPath

$owner = $acl.GetOwner(
    [System.Security.Principal.SecurityIdentifier]
).Value

if ($owner -ne $currentSid) {
    throw "Path owner does not match current user: $LiteralPath"
}

$rules = $acl.GetAccessRules(
    $true,
    $true,
    [System.Security.Principal.SecurityIdentifier]
)

foreach ($rule in $rules) {
    if (
        $rule.AccessControlType -ne
        [System.Security.AccessControl.AccessControlType]::Allow
    ) {
        continue
    }

    $inheritOnly = (
        $rule.PropagationFlags -band
        [System.Security.AccessControl.PropagationFlags]::InheritOnly
    )

    if ($inheritOnly) {
        continue
    }

    $sid = $rule.IdentityReference.Value

    if ($allowed -notcontains $sid) {
        throw "Unexpected allowed principal $sid on $LiteralPath"
    }
}

Write-Output "ACL_OK"
