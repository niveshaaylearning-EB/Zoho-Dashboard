' Starts the Zoho template sync (apps/api/scripts/template-sync-pc.ts) with no window.
' Used by the Windows task "Niveshaay Zoho template sync" (scripts/template-sync-task.ps1).
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If Not fso.FolderExists(root & "\logs") Then fso.CreateFolder(root & "\logs")
cmd = "cmd /c cd /d """ & root & "\apps\api"" && node ..\..\node_modules\tsx\dist\cli.mjs scripts\template-sync-pc.ts >> """ & root & "\logs\template-sync.log"" 2>&1"
CreateObject("WScript.Shell").Run cmd, 0, False
