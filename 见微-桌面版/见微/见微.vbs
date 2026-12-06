' 见微 · 静默启动（不闪黑框）
Option Explicit
Dim sh, fso, dir
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.Environment("PROCESS")("JWW_QUIET") = "1"
sh.Run """" & dir & "\启动见微.cmd""", 0, False
