' Creates a desktop shortcut to Flower Knight Girl.exe in this folder.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
exe = dir & "\Flower Knight Girl.exe"
If Not fso.FileExists(exe) Then
  MsgBox "Flower Knight Girl.exe not found in:" & vbCrLf & dir, vbExclamation, "Flower Knight Girl"
  WScript.Quit 1
End If
Set lnk = sh.CreateShortcut(sh.SpecialFolders("Desktop") & "\Flower Knight Girl.lnk")
lnk.TargetPath = exe
lnk.WorkingDirectory = dir
lnk.IconLocation = exe & ",0"
lnk.Description = "Flower Knight Girl"
lnk.Save
MsgBox "Desktop shortcut created.", vbInformation, "Flower Knight Girl"
