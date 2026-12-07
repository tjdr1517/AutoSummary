using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates
# Windows PowerShell 5.1. Private material stays in the server data directory.
param([Parameter(Mandatory)][string]$Directory, [Parameter(Mandatory)][string]$ServerHost, [string]$DnsName)
$ErrorActionPreference = 'Stop'
$ip = [Net.IPAddress]::Parse($ServerHost)
$null = [IO.Directory]::CreateDirectory($Directory)
$acl = [IO.Directory]::GetAccessControl($Directory)
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-32-544', 'S-1-5-18')) {
    $identity = [Security.Principal.SecurityIdentifier]::new($sid)
    $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
}
[IO.Directory]::SetAccessControl($Directory, $acl)
function Write-Atomic([string]$name, [byte[]]$bytes) {
    $path = Join-Path $Directory $name
    $temporary = "$path.$([guid]::NewGuid()).tmp"
    try {
        [IO.File]::WriteAllBytes($temporary, $bytes)
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($temporary, $path, "$temporary.bak"); [IO.File]::Delete("$temporary.bak") }
        else { [IO.File]::Move($temporary, $path) }
    } finally { [IO.File]::Delete($temporary) }
}
function New-Request([string]$name, $rsa) {
    [CertificateRequest]::new($name, $rsa, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
}
$lockPath = Join-Path $Directory 'issuance.lock'
$until = [DateTime]::UtcNow.AddSeconds(30)
while ($true) {
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None'); break }
    catch [IO.IOException] { if ([DateTime]::UtcNow -gt $until) { throw }; Start-Sleep -Milliseconds 150 }
}
try {
    $begin = [DateTimeOffset]::UtcNow.AddMinutes(-5)
    $flags = [X509KeyStorageFlags]::EphemeralKeySet
    $authority = Join-Path $Directory 'authority.pfx'
    if ([IO.File]::Exists($authority)) {
        $ca = [X509Certificate2]::new([IO.File]::ReadAllBytes($authority), '', $flags)
    } else {
        if ([IO.File]::Exists((Join-Path $Directory 'ca.pem')) -or [IO.File]::Exists((Join-Path $Directory 'server.json'))) { throw 'Restore the existing authority.pfx from the server backup.' }
        $rootKey = [RSA]::Create(3072)
        $request = New-Request 'CN=CoolCalendar School CA' $rootKey
        $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true, $true, 0, $true))
        $request.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::KeyCertSign, $true))
        $ca = $request.CreateSelfSigned($begin, $begin.AddYears(10))
        Write-Atomic 'authority.pfx' ($ca.Export([X509ContentType]::Pfx, ''))
    }
    $public = "-----BEGIN CERTIFICATE-----`n" + [Convert]::ToBase64String($ca.RawData, 'InsertLineBreaks') + "`n-----END CERTIFICATE-----`n"
    $pemPath = Join-Path $Directory 'ca.pem'
    if ([IO.File]::Exists($pemPath)) {
        $existing = [IO.File]::ReadAllText($pemPath) -replace '-----[^-]+-----|\s',''
        if ($existing -cne [Convert]::ToBase64String($ca.RawData)) { throw 'Restore the matching school authority and public certificate from backup.' }
    }
    Write-Atomic 'ca.pem' ([Text.Encoding]::ASCII.GetBytes($public))
    $key = [RSA]::Create(2048)
    $request = New-Request 'CN=CoolCalendar School Server' $key
    $names = [SubjectAlternativeNameBuilder]::new()
    foreach ($address in @($ip.ToString(), '127.0.0.1', '::1') | Select-Object -Unique) { $names.AddIpAddress([Net.IPAddress]::Parse($address)) }
    $names.AddDnsName('localhost')
    if ($DnsName -and $DnsName -ne 'localhost') { $names.AddDnsName($DnsName) }
    $request.CertificateExtensions.Add($names.Build())
    $request.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false,$false,0,$true))
    $request.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]::DigitalSignature -bor [X509KeyUsageFlags]::KeyEncipherment, $true))
    $usages = [OidCollection]::new()
    $null = $usages.Add([Oid]::new('1.3.6.1.5.5.7.3.1'))
    $request.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($usages,$false))
    $serial = [guid]::NewGuid().ToByteArray()
    $end = $begin.AddDays(365)
    if ($end.UtcDateTime -gt $ca.NotAfter.ToUniversalTime()) { $end = [DateTimeOffset]$ca.NotAfter }
    $leaf = $request.Create($ca, $begin, $end, $serial)
    $complete = [RSACertificateExtensions]::CopyWithPrivateKey($leaf, $key)
    $pair = @{ pfx = [Convert]::ToBase64String($complete.Export([X509ContentType]::Pfx,'')); cert = [Convert]::ToBase64String($leaf.RawData) }
    Write-Atomic 'server.json' ([Text.Encoding]::UTF8.GetBytes(($pair | ConvertTo-Json -Compress)))
} finally { $lock.Dispose() }
