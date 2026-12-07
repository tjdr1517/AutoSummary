param(
    [ValidateSet('lan', 'local')][string]$Mode = 'lan',
    [string]$Config,
    [switch]$NoAutoStart
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
if (-not $Config) {
    $Config = Join-Path $PSScriptRoot $(if ($Mode -eq 'local') { 'local-server.json' } else { 'server.json' })
}
$Config = [IO.Path]::GetFullPath($Config)
$modeLabel = if ($Mode -eq 'local') { '로컬 시범' } else { '교내망 운영' }
$utf8 = [Text.UTF8Encoding]::new($false)

$form = [Windows.Forms.Form]::new()
$form.Text = "교무.zip 학교 서버 · $modeLabel"
$icon = Join-Path $PSScriptRoot '..\electron_app\build\icon.ico'
if (Test-Path -LiteralPath $icon) { $form.Icon = [Drawing.Icon]::new($icon) }
$form.Size = [Drawing.Size]::new(880, 620)
$form.MinimumSize = [Drawing.Size]::new(710, 490)
$form.StartPosition = 'CenterScreen'
$form.Font = [Drawing.Font]::new('Malgun Gothic', 10)
$form.BackColor = [Drawing.Color]::FromArgb(246, 248, 251)

function Add-Text($parent, [string]$value, [int]$height) {
    $label = [Windows.Forms.Label]::new()
    $label.Text = $value
    $label.Dock = 'Top'
    $label.Height = $height
    $label.TextAlign = 'MiddleLeft'
    $parent.Controls.Add($label)
    return $label
}
function Add-Button($parent, [string]$value) {
    $button = [Windows.Forms.Button]::new()
    $button.Text = $value
    $button.AutoSize = $true
    $button.Height = 34
    $parent.Controls.Add($button)
    return $button
}

$area = [Windows.Forms.Panel]::new()
$area.Dock = 'Fill'
$area.Padding = [Windows.Forms.Padding]::new(18, 12, 18, 14)
$form.Controls.Add($area)
$log = [Windows.Forms.TextBox]::new()
$log.Multiline = $true
$log.ReadOnly = $true
$log.WordWrap = $false
$log.ScrollBars = 'Both'
$log.Dock = 'Fill'
$log.BackColor = [Drawing.Color]::FromArgb(25, 34, 47)
$log.ForeColor = [Drawing.Color]::WhiteSmoke
$log.Font = [Drawing.Font]::new('Malgun Gothic', 9)
$area.Controls.Add($log)
$null = Add-Text $area '서버 로그' 28

$accountControls = [Windows.Forms.FlowLayoutPanel]::new()
$accountControls.Dock = 'Top'
$accountControls.Height = 41
$accountControls.WrapContents = $false
$area.Controls.Add($accountControls)
$accountId = [Windows.Forms.TextBox]::new()
$accountId.Text = 'wjdqhqn'
$accountId.MaxLength = 60
$accountId.Width = 132
$accountControls.Controls.Add($accountId)
$accountPassword = [Windows.Forms.TextBox]::new()
$accountPassword.UseSystemPasswordChar = $true
$accountPassword.MaxLength = 128
$accountPassword.Width = 150
$accountControls.Controls.Add($accountPassword)
$createButton = Add-Button $accountControls '계정 추가'
$resetButton = Add-Button $accountControls '비밀번호 재설정'
$null = Add-Text $area '학교 서버 관리자   ·   아이디 / 새 비밀번호(8자 이상)' 27
$feedbackLabel = Add-Text $area '' 25
$admins = Add-Text $area '등록된 관리자 확인 중…' 28
$controls = [Windows.Forms.FlowLayoutPanel]::new()
$controls.Dock = 'Top'
$controls.Height = 43
$controls.WrapContents = $false
$area.Controls.Add($controls)
$startButton = Add-Button $controls '서버 시작'
$stopButton = Add-Button $controls '서버 중지'
$copyButton = Add-Button $controls '접속 주소 복사'
$guideButton = Add-Button $controls '설치 안내'
$metrics = Add-Text $area '서버 응답 확인 중…' 26
$address = Add-Text $area '' 29
$heading = Add-Text $area "학교 서버 관리 · $modeLabel" 40
$heading.Font = [Drawing.Font]::new('Malgun Gothic', 16, [Drawing.FontStyle]::Bold)

$script:server = $null
$script:probe = $null
$script:accountJob = $null
$script:status = $null
$script:logFile = ''
$script:externalLogs = @()
$script:externalStamp = ''
$script:nextProbe = [datetime]::MinValue
$script:pendingAutoStart = -not $NoAutoStart
$script:closing = $false
$script:stopping = $false
$script:closeWhenStopped = $false
$script:feedback = ''
$script:serverLog = [Collections.Generic.Queue[string]]::new()

function Start-Node([string]$arguments) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = (Get-Command node -CommandType Application | Select-Object -First 1).Source
    $info.Arguments = $arguments
    $info.WorkingDirectory = $PSScriptRoot
    $info.CreateNoWindow = $true
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = $utf8
    $info.EnvironmentVariables['NODE_NO_WARNINGS'] = '1'
    return [Diagnostics.Process]::Start($info)
}

function Start-ConsoleJob([string]$action, [string]$payload = '') {
    $process = Start-Node ('"{0}" {1} "{2}"' -f (Join-Path $PSScriptRoot 'server-console.mjs'), $action, $Config)
    $output = $process.StandardOutput.ReadToEndAsync()
    $errors = $process.StandardError.ReadToEndAsync()
    if ($payload) {
        $bytes = $utf8.GetBytes($payload)
        $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        [Array]::Clear($bytes, 0, $bytes.Length)
    }
    $process.StandardInput.Close()
    return @{ Process = $process; Output = $output; Errors = $errors }
}

function Write-LogLine([string]$line) {
    $text = '{0:HH:mm:ss}  {1}' -f (Get-Date), $line
    if ($script:logFile) {
        try { [IO.File]::AppendAllText($script:logFile, "$text`r`n", $utf8) } catch { $script:feedback = '로그 파일에 기록할 수 없습니다.' }
    }
    $script:serverLog.Enqueue($text)
    while ($script:serverLog.Count -gt 350) { $null = $script:serverLog.Dequeue() }
}

function Show-Log {
    $text = if ($script:serverLog.Count) { $script:serverLog.ToArray() -join "`r`n" } else { '표시할 로그가 없습니다.' }
    if ($log.Text -eq $text) { return }
    $atEnd = $log.SelectionStart -ge $log.TextLength
    $position = $log.SelectionStart
    $log.Text = $text
    $log.SelectionStart = if ($atEnd) { $log.TextLength } else { [Math]::Min($position, $log.TextLength) }
    $log.ScrollToCaret()
}

function Start-School {
    if ($script:server -or $script:status.healthy) { return }
    $settings = Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json
    $port = if ($settings.port) { $settings.port } else { 7443 }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) {
        throw "포트 $port 사용 중입니다. 해당 서버의 인증서 또는 실행 상태를 확인해 주세요."
    }
    $directory = Join-Path (Split-Path -Parent $Config) 'data\logs'
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    $script:logFile = Join-Path $directory ('{0}-{1}-console.log' -f $Mode, (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    $process = Start-Node ('"{0}" --config "{1}" --console-worker' -f (Join-Path $PSScriptRoot 'server.mjs'), $Config)
    $script:server = @{ Process = $process; OutLine = $process.StandardOutput.ReadLineAsync(); ErrLine = $process.StandardError.ReadLineAsync() }
    $script:stopping = $false
    $script:feedback = ''
    Write-LogLine "서버 시작 요청 · PID $($process.Id)"
    $script:nextProbe = [datetime]::MinValue
}

function Receive-ServerLog([string]$key, $reader, [string]$prefix) {
    for ($i = 0; $i -lt 80 -and $script:server[$key] -and $script:server[$key].IsCompleted; $i++) {
        $line = $script:server[$key].GetAwaiter().GetResult()
        if ($null -eq $line) { $script:server[$key] = $null; break }
        Write-LogLine "$prefix$line"
        $script:server[$key] = $reader.ReadLineAsync()
    }
}

function Request-Stop {
    if (-not $script:server -or $script:stopping) { return }
    $script:stopping = $true
    try { $script:server.Process.StandardInput.Close() } catch { $script:feedback = $_.Exception.Message }
    Write-LogLine '서버 종료 요청'
}

function Save-Account([bool]$reset) {
    try {
        if ($script:accountJob) { return }
        $username = $accountId.Text.Trim()
        if (-not $username) { throw '관리자 아이디를 입력해 주세요.' }
        if ($accountPassword.Text.Length -lt 8) { throw '비밀번호는 8~128자로 입력해 주세요.' }
        if ($reset -and [Windows.Forms.MessageBox]::Show($form, "$username 계정의 비밀번호를 바꾸고 기존 로그인 세션을 종료할까요?", '비밀번호 재설정', 'YesNo', 'Question') -ne 'Yes') { return }
        $payload = @{ username = $username; secret = $accountPassword.Text; reset = $reset } | ConvertTo-Json -Compress
        $script:accountJob = Start-ConsoleJob 'account' $payload
        $script:feedback = '관리자 계정을 저장하는 중입니다.'
    } catch { $script:feedback = $_.Exception.Message }
    finally { $accountPassword.Clear(); $payload = $null }
}

$startButton.Add_Click({ try { Start-School } catch { $script:feedback = $_.Exception.Message } })
$stopButton.Add_Click({ Request-Stop })
$createButton.Add_Click({ Save-Account $false })
$resetButton.Add_Click({ Save-Account $true })
$copyButton.Add_Click({ if ($script:status.address) { [Windows.Forms.Clipboard]::SetText($script:status.address); $script:feedback = '접속 주소를 복사했습니다.' } })
$guideButton.Add_Click({ Start-Process notepad.exe -ArgumentList ('"{0}"' -f (Join-Path $PSScriptRoot 'README.md')) })

$timer = [Windows.Forms.Timer]::new()
$timer.Interval = 250
$timer.Add_Tick({
    try {
        if ($script:server) {
            $process = $script:server.Process
            Receive-ServerLog 'OutLine' $process.StandardOutput ''
            Receive-ServerLog 'ErrLine' $process.StandardError '[오류] '
            if ($process.HasExited -and -not $script:server.OutLine -and -not $script:server.ErrLine) {
                Write-LogLine "서버 프로세스 종료 · 코드 $($process.ExitCode)"
                $process.Dispose()
                $script:server = $null
                $script:status = $null
                $script:stopping = $false
                $script:nextProbe = [datetime]::MinValue
                if ($script:closeWhenStopped) { $form.Close(); return }
            }
        }
        if ($script:accountJob -and $script:accountJob.Output.IsCompleted -and $script:accountJob.Errors.IsCompleted -and $script:accountJob.Process.HasExited) {
            $job = $script:accountJob
            $script:accountJob = $null
            if ($job.Process.ExitCode -eq 0) {
                $result = $job.Output.Result | ConvertFrom-Json
                $script:feedback = "$($result.username) 관리자 계정을 저장했습니다."
                $script:nextProbe = [datetime]::MinValue
            } else { $script:feedback = $job.Errors.Result.Trim() }
            $job.Process.Dispose()
        }
        if ($script:probe -and $script:probe.Output.IsCompleted -and $script:probe.Errors.IsCompleted -and $script:probe.Process.HasExited) {
            $job = $script:probe
            $script:probe = $null
            if ($job.Process.ExitCode -eq 0) {
                $script:status = $job.Output.Result | ConvertFrom-Json
                if ($script:pendingAutoStart -and $script:status.admins.Count -gt 0) {
                    $script:pendingAutoStart = $false
                    Start-School
                }
            } else { $script:feedback = $job.Errors.Result.Trim() }
            $job.Process.Dispose()
        }
        if (-not $script:probe -and (Test-Path -LiteralPath $Config) -and [datetime]::Now -ge $script:nextProbe) {
            $script:nextProbe = [datetime]::Now.AddSeconds(3)
            $script:probe = Start-ConsoleJob 'status'
        }
        if (-not $script:server -and -not $script:logFile -and $script:status.healthy) {
            $files = @($script:externalLogs | Where-Object { Test-Path -LiteralPath $_ } | Get-Item -ErrorAction SilentlyContinue)
            $stamp = ($files | ForEach-Object { "$($_.Length):$($_.LastWriteTimeUtc.Ticks)" }) -join '|'
            if ($stamp -ne $script:externalStamp) {
                $script:externalStamp = $stamp
                $script:serverLog.Clear()
                foreach ($file in $files) {
                    $script:serverLog.Enqueue("── $($file.Name) ──")
                    foreach ($line in (Get-Content -LiteralPath $file.FullName -Tail 120 -Encoding UTF8)) { $script:serverLog.Enqueue($line) }
                }
            }
        }
        $configured = Test-Path -LiteralPath $Config
        $startButton.Enabled = $configured -and -not $script:server -and -not $script:status.healthy -and $script:status.admins.Count -gt 0
        $stopButton.Enabled = [bool]$script:server -and -not $script:stopping
        $copyButton.Enabled = [bool]$script:status.address
        $createButton.Enabled = $configured -and -not $script:accountJob
        $resetButton.Enabled = $createButton.Enabled -and $script:status.admins.Count -gt 0
        $address.Text = if ($script:status.address) { "접속 주소  $($script:status.address)" } else { "설정 파일  $Config" }
        $feedbackLabel.Text = $script:feedback
        $admins.Text = if ($script:status.admins.Count) { '활성 관리자  ' + ($script:status.admins -join ', ') } else { '관리자 계정을 먼저 등록하세요.' }
        $state = if (-not $configured) { '설정 필요 · 설치 안내 참고' } elseif ($script:stopping) { '종료 중' } elseif ($script:status.healthy) { if ($script:server) { '운영 중' } else { '운영 중 · 기존 프로세스' } } elseif ($script:server) { '응답 확인 중' } else { '중지 또는 응답 없음' }
        $metrics.Text = if ($script:status) { "$state   |   활성 계정 $($script:status.users)   |   유효 로그인 세션 $(if ($null -eq $script:status.sessions) { '—' } else { $script:status.sessions })" } else { $state }
        if ($script:server -and -not $script:server.Process.HasExited) {
            $minutes = [Math]::Floor(([datetime]::Now - $script:server.Process.StartTime).TotalMinutes)
            $metrics.Text += "   |   PID $($script:server.Process.Id) · ${minutes}분"
        }
        Show-Log
    } catch { $script:feedback = $_.Exception.Message; $feedbackLabel.Text = $script:feedback }
})

if ($Mode -eq 'local') {
    $script:externalLogs = @('local-server.log', 'local-server-error.log') | ForEach-Object { Join-Path $PSScriptRoot "data\logs\$_" }
} else {
    $script:externalLogs = @('CoolCalendarSchool.out.log', 'CoolCalendarSchool.err.log') | ForEach-Object { Join-Path $PSScriptRoot "service\logs\$_" }
}
$form.Add_FormClosing({
    param($sender, $eventArgs)
    if (-not $script:server -or $script:server.Process.HasExited) { $timer.Stop(); return }
    $eventArgs.Cancel = $true
    if ($script:closeWhenStopped) { return }
    if ([Windows.Forms.MessageBox]::Show($form, '이 창에서 실행한 서버를 종료하고 창을 닫을까요?', '서버 종료', 'YesNo', 'Question') -eq 'Yes') {
        $script:closeWhenStopped = $true
        Request-Stop
    }
})
$form.Add_Shown({ $timer.Start() })
[void]$form.ShowDialog()
$timer.Dispose()
$form.Dispose()
