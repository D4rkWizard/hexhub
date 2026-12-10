# Builds HexhubPyramids.dll with the .NET Framework compiler that ships with Windows (C# 5).
# Needs the game (for the Unity DLLs) and BepInEx in the game folder (or -BepInEx <folder with BepInEx\core>).
param(
  [string]$Game = 'C:\Program Files (x86)\Steam\steamapps\common\How They Built the Pyramids',
  [string]$BepInEx = ''
)
$ErrorActionPreference = 'Stop'
if (-not $BepInEx) { $BepInEx = $Game }
$managed = Join-Path $Game 'Pyramid_Data\Managed'
$core = Join-Path $BepInEx 'BepInEx\core'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$refs = @(
  (Join-Path $core 'BepInEx.dll'), (Join-Path $core '0Harmony.dll'),
  (Join-Path $managed 'UnityEngine.dll'), (Join-Path $managed 'UnityEngine.CoreModule.dll'), (Join-Path $managed 'UnityEngine.IMGUIModule.dll'), (Join-Path $managed 'UnityEngine.TextRenderingModule.dll'),
  (Join-Path $managed 'netstandard.dll')
) | ForEach-Object { "/r:$_" }
$out = Join-Path $PSScriptRoot 'HexhubPyramids.dll'
& $csc /nologo /target:library /optimize+ /nostdlib- /out:$out @refs (Join-Path $PSScriptRoot 'HexhubPyramids.cs')
if ($LASTEXITCODE) { throw "csc failed ($LASTEXITCODE)" }
"built $out"
