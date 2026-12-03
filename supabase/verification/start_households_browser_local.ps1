[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$PostgreSQLBin,
  [Parameter(Mandatory)][string]$AuthExecutable,
  [Parameter(Mandatory)][string]$PostgRESTExecutable,
  [Parameter(Mandatory)][string]$BrowserExecutable,
  [Parameter(Mandatory)][string]$PlaywrightPrefix
)

# Run in a separate PowerShell process. The launcher creates a fresh cluster
# and never reads a database URL or credentials from FINPRO's configuration.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$pgBin = (Resolve-Path -LiteralPath $PostgreSQLBin).Path
$restExe = (Resolve-Path -LiteralPath $PostgRESTExecutable).Path
$authExe = (Resolve-Path -LiteralPath $AuthExecutable).Path
$browser = (Resolve-Path -LiteralPath $BrowserExecutable).Path
$playwright = (Resolve-Path -LiteralPath $PlaywrightPrefix).Path
Get-ChildItem Env: | Where-Object { $_.Name -match '^(GOTRUE_|PGRST_)' } | ForEach-Object {
  Remove-Item -LiteralPath "Env:$($_.Name)"
}
$fixture=Join-Path $root ('node_modules/.finpro-e2e-fixture-'+[Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixture | Out-Null
$data=Join-Path $fixture 'data'
$pw=Join-Path $fixture 'password.txt'
$pgLog=Join-Path $fixture 'postgres.log'
$pgPort=Get-Random -Minimum 51000 -Maximum 53999
$authPort=Get-Random -Minimum 54000 -Maximum 56999
$restPort=Get-Random -Minimum 57000 -Maximum 59999
$authBase="http://127.0.0.1:$authPort"
$restBase="http://127.0.0.1:$restPort"
$pgPass=[Guid]::NewGuid().ToString('N')
$restPass=[Guid]::NewGuid().ToString('N')
$jwtSecret=[Guid]::NewGuid().ToString('N')+[Guid]::NewGuid().ToString('N')
$env:PGPASSWORD=$pgPass
Set-Content -LiteralPath $pw $pgPass -Encoding ascii
$env:Path=$pgBin+';'+$env:Path
$pgStarted=$false
$authProcess=$null
$restProcess=$null
function Await-Service($endpoint,$process) {
 for ($i=0;$i -lt 50;$i++) {
  if ($process.HasExited) { throw "Local component stopped: $($process.ProcessName)" }
  try { $res=Invoke-WebRequest -Uri $endpoint -TimeoutSec 2; if ($res.StatusCode -eq 200) { return } } catch {}
  Start-Sleep -Milliseconds 250
 }
 throw 'Local component failed to become ready'
}
Push-Location -LiteralPath $root
try {
  & (Join-Path $pgBin 'initdb.exe') -D $data -U postgres -A scram-sha-256 --pwfile=$pw --no-locale -E UTF8 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'initdb failed' }
  Remove-Item -LiteralPath $pw
  & (Join-Path $pgBin 'pg_ctl.exe') start -D $data -l $pgLog -o "-h 127.0.0.1 -p $pgPort" -w
  if ($LASTEXITCODE -ne 0) { throw 'local PostgreSQL failed to start' }
  $pgStarted=$true
  $psql=Join-Path $pgBin 'psql.exe'
  $psqlArgs=@('-X','-w','-h','127.0.0.1','-p',"$pgPort",'-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-q')
  function Invoke-Pg { & $psql @psqlArgs @args; if ($LASTEXITCODE -ne 0) { throw 'local SQL command failed' } }
  $version=Invoke-Pg -At -c 'show server_version'
  if ($version -ne '17.12') { throw "Unexpected local PostgreSQL version $version" }
  Write-Output "PostgreSQL $version"
  Invoke-Pg -c "create role anon nologin; create role authenticated nologin; create role service_role nologin; create role authenticator login noinherit password '$restPass'; grant anon, authenticated, service_role to authenticator; create schema auth;"
  $env:GOTRUE_API_HOST='127.0.0.1'
  $env:GOTRUE_API_PORT="$authPort"
  $env:PORT="$authPort"
  $env:API_EXTERNAL_URL=$authBase
  $env:GOTRUE_SITE_URL='http://127.0.0.1'
  $env:GOTRUE_DB_DRIVER='postgres'
  $env:GOTRUE_DB_NAMESPACE='auth'
  $env:DATABASE_URL="postgres://postgres:$pgPass@127.0.0.1:$pgPort/postgres?sslmode=disable&search_path=auth"
  $env:GOTRUE_DB_DATABASE_URL=$env:DATABASE_URL
  $env:GOTRUE_JWT_SECRET=$jwtSecret
  $env:GOTRUE_JWT_DEFAULT_GROUP_NAME='authenticated'
  $env:GOTRUE_JWT_ADMIN_ROLES='service_role'
  $env:GOTRUE_EXTERNAL_EMAIL_ENABLED='true'
  $env:GOTRUE_DISABLE_SIGNUP='false'
  $env:GOTRUE_MAILER_AUTOCONFIRM='true'
  $authProcess=Start-Process -FilePath $authExe -WorkingDirectory $fixture -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $fixture 'auth.out') -RedirectStandardError (Join-Path $fixture 'auth.err')
  Await-Service "$authBase/health" $authProcess
  Write-Output 'Supabase Auth ready'
  Invoke-Pg -c @'
create or replace function auth.uid() returns uuid language sql stable as $f$
  select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$f$;
grant usage on schema auth to authenticated, anon;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
create function public.finpro_fixture_version() returns text language sql stable as $f$
  select 'disposable-postgresql-' || current_setting('server_version')
$f$;
'@
  $personalMigration = '202611300002_personal_finance.sql'
  $onboardingMigration = '202611300001_resilient_household_onboarding.sql'
  $migrations=Get-ChildItem -LiteralPath 'supabase/migrations' -Filter '*.sql' | Sort-Object Name
  foreach ($migration in $migrations) {
    if ($migration.Name -ge $onboardingMigration) { break }
    if ($migration.Name -eq '202611270001_shared_households.sql') {
      Invoke-Pg -c @'
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
values ('250fb354-6d41-4fd0-a774-dac27c9f12b0', 'legacy@example.test', now(), '{"full_name":"Perfil anterior"}');
insert into public.expenses (household_id, category_id, created_by, amount_cents, description, occurred_on)
select c.household_id, c.id, m.user_id, 1234, 'Movimiento anterior', current_date
from public.household_members m join public.categories c using (household_id) where c.name = 'Otros';
create schema finpro_fixture;
create table finpro_fixture.original_expense as select * from public.expenses;
'@
      Invoke-Pg -f 'supabase/verification/preflight_shared_households.sql' | Out-Null
      $before = Invoke-Pg -At -f 'supabase/verification/compare_household_migration_data.sql'
    }
    Invoke-Pg -f $migration.FullName
    if ($migration.Name -eq '202611270002_personal_movements.sql') {
      $after = Invoke-Pg -At -f 'supabase/verification/compare_household_migration_data.sql'
    }
  }
  Invoke-Pg -f 'supabase/verification/preflight_shared_households.sql' | Out-Null
  if (!$before -or !$after -or (Compare-Object $before $after)) {
    throw 'Original app or Auth data changed during migration'
  }
  Write-Output 'PASS 24 preflight queries and original data comparison before and after migrations'
  Invoke-Pg -c @'
do $f$
begin
  if not exists (
    select 1 from public.expenses e join finpro_fixture.original_expense previous using (id)
    where (to_jsonb(e) - 'creator_name' - 'personal_category') = to_jsonb(previous)
      and e.creator_name = 'Perfil anterior' and e.personal_category is null
  ) then raise exception 'The legacy movement changed during migration'; end if;
end;
$f$;
'@
  Write-Output 'PASS legacy movement and new attribution preserved'
  Invoke-Pg -f 'supabase/verification/shared_households_test.sql'
  Write-Output 'PASS SQL integration suite on actual Auth schema'
  Invoke-Pg -f (Join-Path 'supabase/migrations' $onboardingMigration)
  $env:PGRST_DB_URI="postgres://authenticator:$restPass@127.0.0.1:$pgPort/postgres?sslmode=disable"
  $env:PGRST_DB_SCHEMAS='public'
  $env:PGRST_DB_ANON_ROLE='anon'
  $env:PGRST_JWT_SECRET=$jwtSecret
  $env:PGRST_SERVER_HOST='127.0.0.1'
  $env:PGRST_SERVER_PORT="$restPort"
  & $restExe --version
  $restProcess=Start-Process -FilePath $restExe -WorkingDirectory $fixture -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $fixture 'rest.out') -RedirectStandardError (Join-Path $fixture 'rest.err')
  Await-Service "$restBase/" $restProcess

  $personalBefore = @(Invoke-Pg -At -f 'supabase/verification/preflight_202611300002.sql')
  if ($personalBefore[0] -ne 'f|f|f|f|f|f') { throw 'Unexpected personal budget table before migration' }
  & node 'supabase/verification/run_households_browser_local.cjs' $authBase $restBase $playwright $browser '--react-before-migrations'
  if ($LASTEXITCODE -ne 0) { throw 'Pre-migration browser test failed' }

  foreach ($migration in ($migrations | Where-Object Name -GE $personalMigration)) {
    Invoke-Pg -f $migration.FullName
  }
  Invoke-Pg -f 'supabase/verification/household_rejoin_test.sql'
  Write-Output 'PASS legacy rejoin preserves and restores both household histories'
  $personalAfter = @(Invoke-Pg -At -f 'supabase/verification/preflight_202611300002.sql')
  if ($personalAfter[0] -ne 't|t|t|t|t|f' -or $personalAfter[-1] -ne 't') { throw 'Personal budget schema or household budget grant is incomplete' }
  $personalEndpoint = "$restBase/personal_finance_settings?select=user_id&limit=0"
  $reloadObserved = $false
  for ($i=0; $i -lt 50; $i++) {
    $probe = Invoke-WebRequest -Uri $personalEndpoint -SkipHttpErrorCheck -TimeoutSec 2
    $code = ($probe.Content | ConvertFrom-Json).code
    if ($probe.StatusCode -in 401,403 -and $code -eq '42501') { $reloadObserved = $true; break }
    if ($code -ne 'PGRST205') { throw "Unexpected personal budget REST probe result: $($probe.StatusCode) $code" }
    Start-Sleep -Milliseconds 200
  }
  if (!$reloadObserved) { throw 'PostgREST did not reload the personal budget schema' }
  Write-Output 'PASS migrated the running database, reloaded PostgREST and preserved anonymous denial'
  & node 'supabase/verification/run_households_browser_local.cjs' $authBase $restBase $playwright $browser '--react'
  if ($LASTEXITCODE -ne 0) { throw 'Browser test failed' }
} catch {
  Write-Output ('Local fixture log directory: ' + (Split-Path -Leaf $fixture))
  throw
} finally {
  if ($restProcess -and !$restProcess.HasExited) { Stop-Process -Id $restProcess.Id }
  if ($authProcess -and !$authProcess.HasExited) { Stop-Process -Id $authProcess.Id }
  if ($pgStarted) { & (Join-Path $pgBin 'pg_ctl.exe') stop -D $data -m fast -w }
  if (Test-Path -LiteralPath $pw) { Remove-Item -LiteralPath $pw }
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Pop-Location
}
