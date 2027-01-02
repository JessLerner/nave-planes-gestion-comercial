param(
  [Parameter(Mandatory=$true)][uri]$ReaderUrl,
  [Parameter(Mandatory=$true)][uri]$BackupUrl,
  [guid]$JobId = [guid]::NewGuid()
)
$ErrorActionPreference = 'Stop'
$allowed = '^https://script\.google\.com/macros/s/[\w-]+/exec$'
if ($ReaderUrl.AbsoluteUri -notmatch $allowed -or $BackupUrl.AbsoluteUri -notmatch $allowed -or $ReaderUrl -eq $BackupUrl) {
  throw 'Ingresá las dos URLs /exec de Apps Script, una por proyecto.'
}
$node = (Get-Command node -CommandType Application -ErrorAction Stop).Source
$root = Split-Path -Parent $PSScriptRoot
$start = [System.Diagnostics.ProcessStartInfo]::new()
$start.FileName = $node
$start.WorkingDirectory = $root
$start.UseShellExecute = $false
$start.ArgumentList.Add('--import')
$start.ArgumentList.Add('tsx')
$start.ArgumentList.Add('scripts/verify-price-list-backup.ts')
$start.Environment['LISTAS_MANUAL_WEB_APP_URL'] = $ReaderUrl.AbsoluteUri
$start.Environment['LISTAS_BACKUP_WEB_APP_URL'] = $BackupUrl.AbsoluteUri
$start.Environment['LISTAS_VERIFY_JOB_ID'] = $JobId.ToString()
$secretNames = @('LISTAS_READER_HMAC','LISTAS_BACKUP_HMAC')
try {
  foreach ($name in $secretNames) {
    $secret = Read-Host "Ingresá $name desde el gestor privado" -AsSecureString
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try { $start.Environment[$name] = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally {
      [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
      $secret.Dispose()
    }
  }
  if ($start.Environment['LISTAS_READER_HMAC'].Length -lt 32 -or
      $start.Environment['LISTAS_BACKUP_HMAC'].Length -lt 32 -or
      $start.Environment['LISTAS_READER_HMAC'] -ceq $start.Environment['LISTAS_BACKUP_HMAC']) {
    throw 'El lector y el escritor requieren claves distintas de 32 caracteres como mínimo.'
  }
  Write-Host "ID de verificación: $JobId"
  $child = [System.Diagnostics.Process]::Start($start)
  try {
    $child.WaitForExit()
    if ($child.ExitCode -ne 0) { throw 'La verificación se detuvo. Reusar el mismo ID al reintentar.' }
  } finally { $child.Dispose() }
} finally {
  foreach ($name in $secretNames) { [void]$start.Environment.Remove($name) }
}
