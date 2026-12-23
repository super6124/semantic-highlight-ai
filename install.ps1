#Requires -Version 5.1
<#
.SYNOPSIS
    Semantic Highlight AI - Windows 互動式安裝與設定精靈
.DESCRIPTION
    引導設定 LLM API 供應商，產生 default-config.json，自動複製擴充套件路徑並開啟 Chrome 擴充套件頁面。
#>

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Stop"

$scriptDir = $PSScriptRoot
$configPath = Join-Path $scriptDir "default-config.json"

function Write-Header {
    Write-Host ""
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host "   Semantic Highlight AI - Windows 快速設定精靈" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Cyan
    Write-Host ""
}

function Read-WithDefault {
    param(
        [string]$Prompt,
        [string]$DefaultValue = ""
    )
    if ($DefaultValue) {
        $inputVal = Read-Host "$Prompt [預設: $DefaultValue]"
        if ([string]::IsNullOrWhiteSpace($inputVal)) {
            return $DefaultValue
        }
        return $inputVal.Trim()
    } else {
        return (Read-Host $Prompt).Trim()
    }
}

function Read-Required {
    param(
        [string]$Prompt
    )
    while ($true) {
        $val = (Read-Host $Prompt).Trim()
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            return $val
        }
        Write-Host "此欄位不可為空，請重新輸入。" -ForegroundColor Yellow
    }
}

function Ask-YesNo {
    param(
        [string]$Prompt,
        [bool]$DefaultYes = $false
    )
    $hint = if ($DefaultYes) { "Y/n" } else { "y/N" }
    $ans = (Read-Host "$Prompt ($hint)").Trim()
    if ([string]::IsNullOrWhiteSpace($ans)) {
        return $DefaultYes
    }
    return ($ans -match '^(y|yes)$')
}

function Select-OllamaModel {
    param(
        [string[]]$Models,
        [string]$PromptLabel,
        [string]$FallbackDefault = "qwen2.5:7b"
    )
    if ($Models -and $Models.Count -gt 0) {
        Write-Host ""
        Write-Host "偵測到以下本地 Ollama 模型：" -ForegroundColor Green
        for ($i = 0; $i -lt $Models.Count; $i++) {
            Write-Host ("  [{0}] {1}" -f ($i + 1), $Models[$i])
        }
        Write-Host "  [0] 手動輸入模型名稱" -ForegroundColor DarkGray
        Write-Host ""

        while ($true) {
            $sel = Read-WithDefault -Prompt "$PromptLabel (請輸入編號 1-$($Models.Count) 或 0)" -DefaultValue "1"
            $idx = 0
            if ([int]::TryParse($sel, [ref]$idx)) {
                if ($idx -eq 0) {
                    return Read-WithDefault -Prompt "請輸入 Ollama 模型名稱" -DefaultValue $FallbackDefault
                }
                if ($idx -ge 1 -and $idx -le $Models.Count) {
                    return $Models[$idx - 1]
                }
            }
            Write-Host "無效的編號，請重新輸入。" -ForegroundColor Yellow
        }
    } else {
        return Read-WithDefault -Prompt "請手動輸入 $PromptLabel" -DefaultValue $FallbackDefault
    }
}

Write-Header

Write-Host "請選擇您的 AI 模型供應商：" -ForegroundColor White
Write-Host "  [1] OpenRouter (推薦，支援多種雲端模型)"
Write-Host "  [2] 本地 Ollama (離線免費，http://localhost:11434)"
Write-Host "  [3] 自定義 OpenAI 相容接口 (OpenAI / DeepSeek / LM Studio 等)"
Write-Host ""

$choice = ""
while ($choice -notin @("1", "2", "3")) {
    $choice = Read-WithDefault -Prompt "請輸入選項編號 (1/2/3)" -DefaultValue "1"
    if ($choice -notin @("1", "2", "3")) {
        Write-Host "請輸入 1、2 或 3。" -ForegroundColor Yellow
    }
}

$apiBaseUrl = ""
$apiKey = ""
$mainModel = ""
$enableAiRouter = $false
$routerModel = ""

switch ($choice) {
    "1" {
        Write-Host ""
        Write-Host "--- OpenRouter 設定 ---" -ForegroundColor Cyan
        $apiBaseUrl = "https://openrouter.ai/api/v1"
        $apiKey = (Read-Host "請輸入 OpenRouter API Key (例如 sk-or-v1-...)").Trim()
        if ([string]::IsNullOrWhiteSpace($apiKey)) {
            Write-Host "提示：您未輸入 API Key，稍後可在擴充套件「設定頁」中補填。" -ForegroundColor Yellow
        }
        $mainModel = Read-WithDefault -Prompt "請輸入主力模型名稱" -DefaultValue "deepseek/deepseek-chat"

        $enableAiRouter = Ask-YesNo -Prompt "是否啟用 AI 語意路由 (動態生成專屬按鈕，會額外呼叫一次輕量模型)？" -DefaultYes $false
        if ($enableAiRouter) {
            $routerModel = Read-WithDefault -Prompt "請輸入路由模型名稱 (建議選用快速輕量模型)" -DefaultValue "openai/gpt-4o-mini"
        }
    }

    "2" {
        Write-Host ""
        Write-Host "--- 本地 Ollama 設定 ---" -ForegroundColor Cyan
        $apiBaseUrl = "http://localhost:11434/v1"
        $apiKey = "ollama"

        $ollamaModels = @()
        Write-Host "正在查詢本地 Ollama 已安裝的模型 (http://localhost:11434/api/tags)..." -ForegroundColor DarkGray
        try {
            $tagsResp = Invoke-RestMethod -Uri "http://localhost:11434/api/tags" -Method Get -TimeoutSec 3
            if ($tagsResp -and $tagsResp.models) {
                $ollamaModels = @($tagsResp.models | ForEach-Object { $_.name } | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            }
            if ($ollamaModels.Count -eq 0) {
                Write-Host "Ollama 服務已連線，但目前尚未安裝任何模型，請手動輸入模型名稱。" -ForegroundColor Yellow
            }
        } catch {
            Write-Host "無法連線至 http://localhost:11434 (Ollama 可能尚未啟動)，將切換為手動輸入模型名稱。" -ForegroundColor Yellow
        }

        $mainModel = Select-OllamaModel -Models $ollamaModels -PromptLabel "請選擇主力模型" -FallbackDefault "qwen2.5:7b"

        $enableAiRouter = Ask-YesNo -Prompt "是否啟用 AI 語意路由 (動態生成專屬按鈕)？" -DefaultYes $false
        if ($enableAiRouter) {
            $routerModel = Select-OllamaModel -Models $ollamaModels -PromptLabel "請選擇路由模型" -FallbackDefault $mainModel
        }

        Write-Host ""
        Write-Host "[重要提醒] Ollama CORS 權限設定：" -ForegroundColor Yellow
        Write-Host "若 Chrome 擴充套件呼叫 Ollama 時出現 HTTP 403 錯誤，請設定環境變數：" -ForegroundColor Yellow
        Write-Host '  OLLAMA_ORIGINS=*' -ForegroundColor White
        Write-Host "可在 PowerShell 執行以下指令並重新啟動 Ollama：" -ForegroundColor DarkGray
        Write-Host '  [Environment]::SetEnvironmentVariable("OLLAMA_ORIGINS", "*", "User")' -ForegroundColor White
    }

    "3" {
        Write-Host ""
        Write-Host "--- 自定義 OpenAI 相容接口設定 ---" -ForegroundColor Cyan
        $apiBaseUrl = (Read-Required -Prompt "請輸入 API Base URL (例如 https://api.openai.com/v1)").TrimEnd("/")
        $apiKey = (Read-Host "請輸入 API Key (若本地服務無需金鑰可直接按 Enter 略過)").Trim()
        $mainModel = Read-Required -Prompt "請輸入主力模型名稱 (例如 gpt-4o-mini)"

        $enableAiRouter = Ask-YesNo -Prompt "是否啟用 AI 語意路由 (動態生成專屬按鈕)？" -DefaultYes $false
        if ($enableAiRouter) {
            $routerModel = Read-WithDefault -Prompt "請輸入路由模型名稱" -DefaultValue $mainModel
        }
    }
}

# 寫入 default-config.json (UTF-8 無 BOM)
$configObj = [ordered]@{
    apiBaseUrl     = $apiBaseUrl
    apiKey         = $apiKey
    mainModel      = $mainModel
    enableAiRouter = [bool]$enableAiRouter
    routerModel    = $routerModel
}

$jsonText = ($configObj | ConvertTo-Json -Depth 4) + "`n"
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($configPath, $jsonText, $utf8NoBom)

Write-Host ""
Write-Host "[OK] 已成功寫入設定檔：$configPath" -ForegroundColor Green

# 複製擴充套件資料夾絕對路徑到剪貼簿
$clipboardOk = $false
try {
    Set-Clipboard -Value $scriptDir
    $clipboardOk = $true
    Write-Host "[OK] 已將擴充套件路徑自動複製到剪貼簿：$scriptDir" -ForegroundColor Green
} catch {
    Write-Host "[提示] 無法自動寫入剪貼簿，請手動複製以下路徑：" -ForegroundColor Yellow
    Write-Host "  $scriptDir" -ForegroundColor White
}

# 嘗試開啟 chrome://extensions/
$browserOpened = $false
$chromePaths = @(
    (Join-Path $env:ProgramFiles "Google\Chrome\Application\chrome.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Google\Chrome\Application\chrome.exe"),
    (Join-Path $env:LOCALAPPDATA "Google\Chrome\Application\chrome.exe")
)
$edgePaths = @(
    (Join-Path $env:ProgramFiles "Microsoft\Edge\Application\msedge.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Microsoft\Edge\Application\msedge.exe")
)

foreach ($path in $chromePaths) {
    if ($path -and (Test-Path $path)) {
        try {
            Start-Process -FilePath $path -ArgumentList "chrome://extensions/"
            $browserOpened = $true
            Write-Host "[OK] 已透過 Google Chrome 開啟 chrome://extensions/" -ForegroundColor Green
            break
        } catch {
            # 繼續嘗試下一個路徑
        }
    }
}

if (-not $browserOpened) {
    foreach ($path in $edgePaths) {
        if ($path -and (Test-Path $path)) {
            try {
                Start-Process -FilePath $path -ArgumentList "chrome://extensions/"
                $browserOpened = $true
                Write-Host "[OK] 未偵測到 Chrome，已改用 Microsoft Edge 開啟擴充套件頁面" -ForegroundColor Green
                break
            } catch {
                # 忽略
            }
        }
    }
}

if (-not $browserOpened) {
    Write-Host "[提示] 未自動找到瀏覽器，請手動在 Chrome 網址列開啟：chrome://extensions/" -ForegroundColor Yellow
}

# 顯示三步驟安裝指引
Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "   接下來請在瀏覽器中完成 3 個步驟：" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  1. 開啟右上角「開發人員模式」" -ForegroundColor White
Write-Host "  2. 點擊「載入未封裝項目」" -ForegroundColor White
if ($clipboardOk) {
    Write-Host "  3. 在資料夾路徑列按 Ctrl+V 貼上已自動複製的路徑並確認" -ForegroundColor White
} else {
    Write-Host "  3. 選擇此資料夾路徑並確認：$scriptDir" -ForegroundColor White
}
Write-Host ""
Write-Host "[測試頁小提醒]" -ForegroundColor Yellow
Write-Host "  若要直接雙擊開啟 test.html (file://) 測試，" -ForegroundColor Yellow
Write-Host "  請在擴充套件「詳細資料」中開啟「允許存取檔案網址」。" -ForegroundColor Yellow
Write-Host ""
