!macro customInstall
  Push $0
  Push $1
  ${If} ${isUpdated}
    ReadRegStr $0 SHELL_CONTEXT "Software\CoolCalendar\Desktop" "ProfileGeneration"
    ${If} $0 == ""
      StrCpy $0 "legacy"
    ${EndIf}
  ${Else}
    System::Call 'kernel32::GetSystemTimeAsFileTime(*l .r0)'
  ${EndIf}
  ClearErrors
  WriteRegStr SHELL_CONTEXT "Software\CoolCalendar\Desktop" "ProfileGeneration" "$0"
  FileOpen $1 "$INSTDIR\resources\install-profile.txt" w
  FileWrite $1 "$0"
  FileClose $1
  ${If} ${Errors}
    Abort "교무.zip 설치 정보를 저장할 수 없습니다."
  ${EndIf}
  ${IfNot} ${isUpdated}
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "kr.coolcalendar.desktop" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --hidden'
  ${EndIf}
  Pop $1
  Pop $0
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue SHELL_CONTEXT "Software\CoolCalendar\Desktop" "ProfileGeneration"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "kr.coolcalendar.desktop"
  ${EndIf}
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "CoolCalendar Morning Briefing" /F'
!macroend
