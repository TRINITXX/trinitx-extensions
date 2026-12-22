# Builds the extension's two Windows programs with the C# compiler that ships
# with Windows, then registers them for the TRINITX extension (current user
# only, no admin). Run again after moving the repo or changing the extension.
#
#   powershell -ExecutionPolicy Bypass -File native-host\install.ps1
#
# - pip-window.exe (com.trinitx.pip_window): moves the Twitch PiP window
#   beyond Chrome's scripted size cap.
# - arkadia-chat.exe (com.trinitx.arkadia_chat): opens a chat in Arkadia for
#   the Claude button on a tweet (x-open-in-claude) and the Cockpit's
#   « Envoyer le prompt à Claude » (cockpit-send-to-claude).
#
# The extension id of an unpacked extension comes from its folder path:
# gmpddpmaibejcjaompcignfmodkloaop for this repo on Alexis' PC.
param([string]$ExtensionId = "gmpddpmaibejcjaompcignfmodkloaop")

$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"

$hosts = @(
  @{
    name = "com.trinitx.pip_window"
    source = "pip-window.cs"
    exe = "pip-window.exe"
    references = @()
    description = "TRINITX: moves the Twitch PiP window beyond Chrome's scripted size cap"
  },
  @{
    name = "com.trinitx.arkadia_chat"
    source = "arkadia-chat.cs"
    exe = "arkadia-chat.exe"
    references = @("/r:System.Web.Extensions.dll")
    description = "TRINITX: opens a chat in Arkadia from a tweet or the Cockpit"
  }
)

foreach ($h in $hosts) {
  $exe = Join-Path $here $h.exe
  $manifestPath = Join-Path $here "$($h.name).json"

  # 1. Build (winexe: no console window flashes when Chrome starts it).
  & $csc /nologo /optimize /target:winexe @($h.references) "/out:$exe" (Join-Path $here $h.source)
  if ($LASTEXITCODE -ne 0) { throw "Build failed: $($h.source)" }

  # 2. Host manifest (UTF-8 without BOM, absolute path to the exe).
  $manifest = [ordered]@{
    name = $h.name
    description = $h.description
    path = $exe
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
  } | ConvertTo-Json
  [IO.File]::WriteAllText($manifestPath, $manifest, (New-Object Text.UTF8Encoding $false))

  # 3. Registration for Chrome (current user).
  $key = "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$($h.name)"
  New-Item -Path $key -Force | Out-Null
  Set-ItemProperty -Path $key -Name "(Default)" -Value $manifestPath

  Write-Output "OK: $($h.name) registered for chrome-extension://$ExtensionId/"
  Write-Output "    exe: $exe"
}
