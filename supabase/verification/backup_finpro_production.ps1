[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$PostgreSQLBin,
  [Parameter(Mandatory)][string]$RootCertificate,
  [string]$LocalCredential,
  [switch]$PromptForPassword
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
$bin = (Resolve-Path -LiteralPath $PostgreSQLBin).Path
$certificate = (Resolve-Path -LiteralPath $RootCertificate).Path
$verify = Join-Path $PSScriptRoot 'verify_logical_backup.sql'
$date = [DateTimeOffset]::UtcNow
$project = 'oonpphqsemsdejelhlgx'
$pgHost = 'aws-1-us-west-2.pooler.supabase.com'
$source = "host=$pgHost port=5432 dbname=postgres user=postgres.$project"
$port = Get-Random -Minimum 55000 -Maximum 59000
$target = "host=127.0.0.1 port=$port dbname=postgres user=postgres"
$backupRoot = Join-Path $env:LOCALAPPDATA 'FINPRO/Backups'
$backup = Join-Path $backupRoot ($date.ToString('yyyyMMddTHHmmssZ') + '-' + [Guid]::NewGuid().ToString('N').Substring(0,8))
$archive = Join-Path $backup 'finpro.pgdump'
$sealed = "$archive.dpapi"
$data = Join-Path $backup 'restore'
$restoreList = Join-Path $backup 'restore.toc'
$localPasswordFile = Join-Path $backup 'init-password'
$snapshotConnection = $null
$localStarted = $false
$archiveSecured = $false
$stage = 'setup'
$report = [ordered]@{
  project = $project
  startedUtc = $date.ToString('o')
  schemas = @('public','auth')
  result = 'not verified'
  limitations = @(
    'SQL restore on isolated PostgreSQL. Hosted GoTrue login and platform configuration were not exercised.',
    'Storage files, platform settings, provider secrets and global role credentials are outside scope.',
    'Windows DPAPI encryption requires this Windows user profile. Keep an independently encrypted copy for device-loss recovery.'
  )
}

function Invoke-PgTool([string]$name, [string[]]$arguments) {
  $result = & (Join-Path $bin "$name.exe") @arguments 2>$null
  if ($LASTEXITCODE -ne 0) { throw "$name failed during $stage (exit $LASTEXITCODE)." }
  $result
}

function Compare-Snapshot([string]$connection, [string]$snapshotId) {
  $begin = 'begin isolation level repeatable read read only;'
  if ($snapshotId) { $begin += " set transaction snapshot '$snapshotId';" }
  @(Invoke-PgTool psql @('-XqAtw','-v','ON_ERROR_STOP=1','-d',$connection,'-c',$begin,'-f',$verify,'-c','rollback;'))
}

try {
  New-Item -ItemType Directory -Path $backup -Force | Out-Null
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & icacls $backup /inheritance:r /grant:r "*${sid}:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Could not restrict the backup directory.' }
  Add-Type -AssemblyName System.Security.Cryptography.ProtectedData
  # Reset inherited libpq settings in this dedicated process.
  $processPassword = [Environment]::GetEnvironmentVariable('FINPRO_BACKUP_PASSWORD', 'Process')
  Get-ChildItem Env: | Where-Object Name -Match '^PG[A-Z_]+$' | ForEach-Object {
    Remove-Item -LiteralPath "Env:$($_.Name)"
  }
  Remove-Item Env:FINPRO_BACKUP_PASSWORD -ErrorAction SilentlyContinue
  $stage = 'database credential'
  if ($PromptForPassword) { $secure = Read-Host 'Contrasena PostgreSQL de Supabase' -AsSecureString }
  elseif ($LocalCredential) {
    $secure = ConvertTo-SecureString (Get-Content -LiteralPath $LocalCredential -Raw).Trim()
    Remove-Item -LiteralPath $LocalCredential
  }
  if ($secure) {
    $processPassword = [System.Net.NetworkCredential]::new('', $secure).Password
    $secure.Dispose()
  }
  if (!$processPassword) { throw 'A password is required through the local prompt or process environment.' }
  $env:PGPASSWORD = $processPassword
  $processPassword = $null
  $env:PGSSLMODE = 'verify-full'
  $env:PGSSLROOTCERT = $certificate
  $env:PGCONNECT_TIMEOUT = '10'
  $env:PGOPTIONS = '-c default_transaction_read_only=on -c statement_timeout=300000 -c TimeZone=UTC'
  $stage = 'verified TLS and read-only login'
  $report.serverVersion = Invoke-PgTool psql @('-XqAtw','-d',$source,'-c','show server_version')
  $report.pgDumpVersion = Invoke-PgTool pg_dump @('--version')

  $stage = 'read-only snapshot'
  $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $bin 'psql.exe'))
  $start.UseShellExecute = $false
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  foreach ($argument in @('-XqAtw','-v','ON_ERROR_STOP=1','-d',$source)) { $start.ArgumentList.Add($argument) }
  $snapshotConnection = [Diagnostics.Process]::Start($start)
  $snapshotConnection.StandardInput.WriteLine('begin isolation level repeatable read read only; select pg_export_snapshot();')
  $snapshotConnection.StandardInput.Flush()
  $snapshot = $snapshotConnection.StandardOutput.ReadLine()
  if ($snapshot -notmatch '^[0-9A-Fa-f]+-[0-9A-Fa-f]+-[0-9]+$') { throw 'Could not export the read-only snapshot.' }

  $stage = 'export public and auth'
  Invoke-PgTool pg_dump @('-w','--format=custom','--strict-names','--schema=public','--schema=auth',
    '--lock-wait-timeout=5s',"--snapshot=$snapshot",'--file',$archive,'--dbname',$source) | Out-Null
  $report.archiveBytes = (Get-Item -LiteralPath $archive).Length
  $report.archiveSha256 = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
  $stage = 'archive encryption and integrity'
  $scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
  $bytes = [IO.File]::ReadAllBytes($archive)
  try { [IO.File]::WriteAllBytes($sealed,[Security.Cryptography.ProtectedData]::Protect($bytes,$null,$scope)) }
  finally { [Array]::Clear($bytes,0,$bytes.Length) }
  $roundTrip = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($sealed),$null,$scope)
  try {
    $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($roundTrip))
    if ($actual -ne $report.archiveSha256) { throw 'The archive did not match after decryption.' }
  } finally { [Array]::Clear($roundTrip,0,$roundTrip.Length) }
  $archiveSecured = $true
  $report.encryptedBytes = (Get-Item -LiteralPath $sealed).Length
  $sealedHash = (Get-FileHash -LiteralPath $sealed -Algorithm SHA256).Hash
  "$sealedHash  finpro.pgdump.dpapi" | Set-Content -LiteralPath "$sealed.sha256" -Encoding ascii

  $stage = 'source data and catalog inventory'
  $sourceChecks = Compare-Snapshot $source $snapshot
  $roles = Invoke-PgTool psql @('-XqAtw','-d',$source,'-c',@'
select format('create role %I nologin %s %s;', rolname,
  case when rolinherit then 'inherit' else 'noinherit' end,
  case when rolbypassrls then 'bypassrls' else 'nobypassrls' end)
from pg_roles where rolname not like 'pg\_%' escape '\' and rolname <> 'postgres' order by rolname
'@)
  $memberships = Invoke-PgTool psql @('-XqAtw','-d',$source,'-c',@'
select format('grant %I to %I with admin %s, inherit %s, set %s;', target.rolname, member.rolname,
  m.admin_option::text, m.inherit_option::text, m.set_option::text)
from pg_auth_members m join pg_roles target on target.oid=m.roleid join pg_roles member on member.oid=m.member
where member.rolname <> 'postgres'
'@)
  $extensions = Invoke-PgTool psql @('-XqAtw','-d',$source,'-c',@'
select format('create schema if not exists %1$I; create extension if not exists %2$I with schema %1$I;', n.nspname, e.extname)
from pg_extension e join pg_namespace n on n.oid=e.extnamespace
where e.extname in ('pgcrypto','uuid-ossp','citext') and n.nspname not in ('public','auth')
'@)
  $publicOwner = Invoke-PgTool psql @('-XqAtw','-d',$source,'-c',
    "select format('alter schema public owner to %I;', pg_get_userbyid(nspowner)) from pg_namespace where nspname='public'")
  $snapshotConnection.StandardInput.WriteLine('\q')
  $snapshotConnection.StandardInput.Close()
  $snapshotConnection.WaitForExit()
  Remove-Item Env:PGPASSWORD,Env:PGSSLROOTCERT,Env:PGOPTIONS

  $stage = 'isolated PostgreSQL initialization'
  $env:PGSSLMODE = 'disable'
  $env:PGPASSWORD = [Guid]::NewGuid().ToString('N') + [Guid]::NewGuid().ToString('N')
  [IO.File]::WriteAllText($localPasswordFile,$env:PGPASSWORD)
  Invoke-PgTool initdb @('-D',$data,'-U','postgres','-A','scram-sha-256',"--pwfile=$localPasswordFile",'--no-locale','-E','UTF8') | Out-Null
  Remove-Item -LiteralPath $localPasswordFile
  & (Join-Path $bin 'pg_ctl.exe') start -D $data -l (Join-Path $backup 'restore.log') -o "-h 127.0.0.1 -p $port -c log_min_error_statement=panic -c log_min_messages=panic" -w
  if ($LASTEXITCODE -ne 0) { throw 'Could not start the isolated PostgreSQL instance.' }
  $localStarted = $true
  $report.restoreVersion = Invoke-PgTool psql @('-XqAtw','-d',$target,'-c','show server_version')

  $stage = 'role and extension setup on localhost'
  $bootstrap = (@($roles) + @($memberships) + @($extensions) + @($publicOwner)) -join "`n"
  if ($bootstrap) { Invoke-PgTool psql @('-XqAtw','-v','ON_ERROR_STOP=1','-d',$target,'-c',$bootstrap) | Out-Null }
  # Keep the template's initial public ACL. The archive records changes to it,
  # while the SCHEMA entry would recreate public without its initial ACL.
  Invoke-PgTool pg_restore @('--list',$archive) |
    Where-Object { $_ -notmatch '^\d+;\s+\d+\s+\d+ SCHEMA - public ' } |
    Set-Content -LiteralPath $restoreList -Encoding utf8
  $stage = 'transactional restore on localhost'
  Invoke-PgTool pg_restore @('-w','--exit-on-error','--single-transaction','--use-list',$restoreList,'--dbname',$target,$archive) | Out-Null
  $stage = 'matching restored data and catalog'
  $restoredChecks = Compare-Snapshot $target ''
  if (!$sourceChecks -or !$restoredChecks) { throw 'Missing verification results.' }
  $difference = Compare-Object $sourceChecks $restoredChecks -CaseSensitive
  if ($difference) {
    $report.differences = @($difference | ForEach-Object {
      $fields = $_.InputObject.Split('|')
      if ($fields[0] -eq 'catalog') { "$($fields[1]) $($fields[2])" }
      else { $fields[0] }
    } | Sort-Object -Unique)
    throw 'Restored catalog or data differs from the source snapshot.'
  }
  $counts = ($restoredChecks -match '^auth_counts\|').Split('|')
  $report.auth = @{ users = [long]$counts[1]; usersWithPasswordHash = [long]$counts[2]; identities = [long]$counts[3] }
  $report.appRows = @{}
  foreach ($table in @('expenses','incomes','budgets','households','household_members','family_members','profiles','categories')) {
    if ($restoredChecks -match ('^catalog\|table\|public\.' + $table + '\|')) {
      $report.appRows[$table] = [long](($restoredChecks -match ('^public\.' + $table + '\|') |
        ForEach-Object { [long]$_.Split('|')[2] } | Measure-Object -Sum).Sum)
    }
  }
  $report.result = 'SQL restore verified against the same production snapshot'
} catch {
  $report.failedStage = $stage
  throw
} finally {
  if ($snapshotConnection -and !$snapshotConnection.HasExited) { $snapshotConnection.Kill() }
  if ($snapshotConnection) { $snapshotConnection.Dispose() }
  if ($localStarted) { & (Join-Path $bin 'pg_ctl.exe') stop -D $data -m fast -w }
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $localPasswordFile) { Remove-Item -LiteralPath $localPasswordFile }
  if (Test-Path -LiteralPath $restoreList) { Remove-Item -LiteralPath $restoreList }
  if (Test-Path -LiteralPath $archive) {
    if (!$archiveSecured) { $report.archiveDiscarded = 'Encryption or round-trip integrity was incomplete.' }
    Remove-Item -LiteralPath $archive
  }
  if (!$archiveSecured -and (Test-Path -LiteralPath $sealed)) { Remove-Item -LiteralPath $sealed }
  if (Test-Path -LiteralPath $data) {
    $resolvedData = (Resolve-Path -LiteralPath $data).Path
    if ($resolvedData -eq [IO.Path]::Combine((Resolve-Path -LiteralPath $backup).Path,'restore')) {
      Remove-Item -LiteralPath $resolvedData -Recurse -Force
    }
  }
  $restoreLog = Join-Path $backup 'restore.log'
  if (Test-Path -LiteralPath $restoreLog) { Remove-Item -LiteralPath $restoreLog }
  $report.finishedUtc = [DateTimeOffset]::UtcNow.ToString('o')
  if (Test-Path -LiteralPath $backup) {
    $report | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $backup 'manifest.json') -Encoding UTF8
    Write-Output $backup
  }
}
