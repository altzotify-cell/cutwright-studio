# Creates a "Cutwright Studio" shortcut on your Desktop that starts the app.
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktop = [Environment]::GetFolderPath('Desktop')
$ws = New-Object -ComObject WScript.Shell
$path = Join-Path $desktop 'Cutwright Studio.lnk'
$lnk = $ws.CreateShortcut($path)
$lnk.TargetPath = Join-Path $root 'START.bat'
$lnk.WorkingDirectory = $root
$lnk.IconLocation = (Join-Path $root 'pastecut.ico') + ',0'
$lnk.WindowStyle = 7   # start minimized: the black window waits in the taskbar
$lnk.Description = 'Cutwright Studio: paste LLM code, preview and render with Remotion'
$lnk.Save()
Write-Host ''
Write-Host "Done. A Cutwright Studio icon is now on your Desktop:"
Write-Host "  $path"
Write-Host ''
Write-Host 'It points at this folder. If you move the folder later, run CREATE_SHORTCUT.bat again.'
