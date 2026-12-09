param([Parameter(Mandatory)][string]$Directory, [switch]$Encrypt)
$ErrorActionPreference = 'Stop'
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [IO.Directory]::GetAccessControl($Directory)
$acl.SetAccessRuleProtection($true, $false)
foreach ($entry in @($acl.Access)) { $acl.RemoveAccessRuleSpecific($entry) }
$rule = New-Object Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
[IO.Directory]::SetAccessControl($Directory, $acl)
$actual = [IO.Directory]::GetAccessControl($Directory)
$rules = @($actual.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
if (!$actual.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $sid) {
    throw 'Owner ACL verification failed'
}
if ($Encrypt) {
    & "$env:SystemRoot\System32\cipher.exe" /E /A $Directory | Out-Null
    if ($LASTEXITCODE -ne 0 -or !([IO.File]::GetAttributes($Directory) -band [IO.FileAttributes]::Encrypted)) {
        throw 'EFS encryption was not verified'
    }
}
