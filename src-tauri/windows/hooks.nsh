!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$INSTDIR\skills\spm-selftest-cli\SKILL.md" 0 spm_agent_done
  IfSilent spm_agent_silent
  ${If} $PassiveMode = 1
  ${OrIf} $UpdateMode = 1
    Goto spm_agent_silent
  ${EndIf}
  StrCmp $LANGUAGE 2052 spm_agent_prompt_zh
  MessageBox MB_YESNO|MB_ICONQUESTION "Install spm-selftest-cli to your user PATH ($INSTDIR\bin) and install the AI agent skill to $PROFILE\.agents\skills\spm-selftest-cli?$\r$\n$\r$\nThis lets AI assistants run diagnostics, self-tests, and safe dry-run firmware checks directly." IDYES spm_agent_install IDNO spm_agent_done
spm_agent_prompt_zh:
  MessageBox MB_YESNO|MB_ICONQUESTION "是否将 spm-selftest-cli 添加到当前用户的 PATH（$INSTDIR\bin），并将 AI 代理技能安装到 $PROFILE\.agents\skills\spm-selftest-cli？$\r$\n$\r$\n启用后，AI 助手可直接运行设备诊断、自测以及安全的固件干跑检查。" IDYES spm_agent_install IDNO spm_agent_done
spm_agent_silent:
  IfFileExists "$PROFILE\.agents\skills\spm-selftest-cli\SKILL.md" 0 spm_agent_done
  CopyFiles /SILENT "$INSTDIR\skills\spm-selftest-cli\SKILL.md" "$PROFILE\.agents\skills\spm-selftest-cli\SKILL.md"
  Goto spm_agent_done
spm_agent_install:
  CreateDirectory "$PROFILE\.agents\skills\spm-selftest-cli"
  CopyFiles /SILENT "$INSTDIR\skills\spm-selftest-cli\SKILL.md" "$PROFILE\.agents\skills\spm-selftest-cli\SKILL.md"
  IfFileExists "$INSTDIR\bin\spm-selftest-cli.exe" 0 spm_agent_done
  nsExec::Exec "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command $\"$$bin = '$INSTDIR\bin'; $$norm = $$bin.TrimEnd('\'); $$cur = [Environment]::GetEnvironmentVariable('Path','User'); $$parts = @(); if ($$cur) { $$parts = $$cur -split ';' | Where-Object { $$_ -and $$_.TrimEnd('\') -ine $$norm } }; $$new = ($$parts + $$bin) -join ';'; [Environment]::SetEnvironmentVariable('Path', $$new, 'User')$\""
spm_agent_done:
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$PROFILE\.agents\skills\spm-selftest-cli\SKILL.md"
  RMDir "$PROFILE\.agents\skills\spm-selftest-cli"
  nsExec::Exec "powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -Command $\"$$norm = '$INSTDIR\bin'.TrimEnd('\'); $$cur = [Environment]::GetEnvironmentVariable('Path','User'); if ($$cur) { $$parts = $$cur -split ';' | Where-Object { $$_ -and $$_.TrimEnd('\') -ine $$norm }; [Environment]::SetEnvironmentVariable('Path', ($$parts -join ';'), 'User') }$\""
!macroend
