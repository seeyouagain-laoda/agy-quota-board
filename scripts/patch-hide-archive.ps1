# 一键控制 Google Antigravity 左侧任务栏悬停「归档」按钮显示/隐藏补丁脚本
# 用法：
#   powershell -File patch-hide-archive.ps1 -Action enable  [-NonInteractive] [-StageOnLock]
#   powershell -File patch-hide-archive.ps1 -Action disable [-NonInteractive] [-StageOnLock]

param(
    [ValidateSet('enable', 'disable')]
    [string]$Action = 'enable',
    [switch]$NonInteractive,
    [switch]$StageOnLock
)

$ErrorActionPreference = 'Stop'

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ResourcesDir = Join-Path $env:LOCALAPPDATA 'Programs\antigravity\resources'
$AsarPath = Join-Path $ResourcesDir 'app.asar'
$BackupPath = Join-Path $ResourcesDir 'app.asar.bak-hide-archive'
$StagedAsarPath = Join-Path $ResourcesDir 'app.asar.staged'
$PendingMetaPath = Join-Path $ScriptDir 'archive_pending.json'
$WorkDir = Join-Path $env:TEMP ('agy_hide_archive_' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$ExtractDir = Join-Path $WorkDir 'extract'
$PatchedAsar = Join-Path $WorkDir 'app.asar.patched'

if (-not (Test-Path $AsarPath)) {
    Write-Error "未找到 Antigravity 的 app.asar: $AsarPath"
    exit 1
}

Write-Host '[1/4] 正在解包 app.asar ...' -ForegroundColor Cyan
npx --yes @electron/asar extract $AsarPath $ExtractDir | Out-Null

$PreloadPath = Join-Path $ExtractDir 'dist\preload.js'
if (-not (Test-Path $PreloadPath)) {
    Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    throw "未找到目标文件: $PreloadPath"
}

$Content = Get-Content -Path $PreloadPath -Raw -Encoding UTF8
$HasPatch = $Content -match 'installHideSidebarArchiveButton'

if ($Action -eq 'enable' -and $HasPatch) {
    Remove-Item -Path $PendingMetaPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $StagedAsarPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host 'ALREADY_ENABLED: 当前已启用归档防误触（已隐藏悬停归档按钮）。' -ForegroundColor Green
    exit 0
}

if ($Action -eq 'disable' -and -not $HasPatch) {
    Remove-Item -Path $PendingMetaPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $StagedAsarPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host 'ALREADY_DISABLED: 当前已处于原生状态（已显示悬停归档按钮）。' -ForegroundColor Green
    exit 0
}

if ($Action -eq 'enable') {
    Write-Host '[2/4] 正在注入隐藏左侧归档按钮样式 ...' -ForegroundColor Cyan
    $TargetCall = 'installWcvThreeLayerHoleReporter();'
    if ($Content -notmatch [regex]::Escape($TargetCall)) {
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        throw '未能在 dist/preload.js 中找到预期注入锚点，请检查客户端版本是否变更。'
    }

    $PatchCode = @'
    installWcvThreeLayerHoleReporter();
    installHideSidebarArchiveButton();
}
/**
 * 隐藏左侧任务栏悬停时出现的「归档」快捷图标按钮，防止误触。
 * 仅隐藏 data-testid="conversation-archive-button"，保留三点菜单中的归档功能。
 */
function installHideSidebarArchiveButton() {
    const STYLE_ID = 'agy-hide-sidebar-archive-btn';
    const CSS_TEXT = '[data-testid="conversation-archive-button"]{display:none!important;}';
    const inject = () => {
        try {
            const doc = document;
            if (!doc || doc.getElementById(STYLE_ID)) {
                return;
            }
            const target = doc.head || doc.documentElement;
            if (!target) {
                return;
            }
            const style = doc.createElement('style');
            style.id = STYLE_ID;
            style.textContent = CSS_TEXT;
            target.appendChild(style);
        }
        catch {
            // 忽略注入异常，避免影响主界面加载
        }
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', inject, { once: true });
    }
    else {
        inject();
    }
    window.addEventListener('load', inject, { once: true });
'@

    $Regex = [regex]'(?s)(installWcvThreeLayerHoleReporter\(\);\s*\r?\n\})'
    if (-not $Regex.IsMatch($Content)) {
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        throw '注入锚点结构不匹配，未做修改。'
    }
    $NewContent = $Regex.Replace($Content, ($PatchCode + "`r`n}"), 1)
} else {
    Write-Host '[2/4] 正在移除归档按钮隐藏补丁，恢复原生显示 ...' -ForegroundColor Cyan
    $CallRegex = [regex]'(?m)^[ \t]*installHideSidebarArchiveButton\(\);[ \t]*\r?\n'
    $FuncRegex = [regex]'(?s)(?:/\*\*[^*]*\*+(?:[^/*][^*]*\*+)*/\s*)?function installHideSidebarArchiveButton\(\)\s*\{.*?window\.addEventListener\(\s*''load''\s*,\s*inject\s*,\s*\{\s*once:\s*true\s*\}\s*\);\s*\r?\n\}'
    if (-not $CallRegex.IsMatch($Content) -or -not $FuncRegex.IsMatch($Content)) {
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        throw '未能识别 preload.js 中的归档隐藏补丁结构，无法安全自动移除。'
    }
    $NewContent = $CallRegex.Replace($Content, '', 1)
    $NewContent = $FuncRegex.Replace($NewContent, '', 1)
    if ($NewContent -match 'installHideSidebarArchiveButton') {
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        throw '移除后仍存在残留引用，已中止修改。'
    }
}

[System.IO.File]::WriteAllText($PreloadPath, $NewContent, [System.Text.UTF8Encoding]::new($false))
node -c $PreloadPath
if ($LASTEXITCODE -ne 0) {
    Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    throw '修改后的 preload.js 语法校验失败！'
}

Write-Host '[3/4] 正在重新打包 app.asar ...' -ForegroundColor Cyan
npx --yes @electron/asar pack $ExtractDir $PatchedAsar --unpack-dir 'node_modules/chrome-devtools-mcp' | Out-Null

Write-Host '[4/4] 正在备份并替换 app.asar ...' -ForegroundColor Cyan
if (-not (Test-Path $BackupPath)) {
    Copy-Item -Path $AsarPath -Destination $BackupPath -Force
}

try {
    Copy-Item -Path $PatchedAsar -Destination $AsarPath -Force
    Remove-Item -Path $PendingMetaPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $StagedAsarPath -Force -ErrorAction SilentlyContinue
    Write-Host "APPLIED_${Action}: 切换完成！重启一次 Antigravity 客户端生效。" -ForegroundColor Green
} catch {
    if ($StageOnLock) {
        Copy-Item -Path $PatchedAsar -Destination $StagedAsarPath -Force
        $MetaJson = @{ action = $Action; createdAt = (Get-Date).ToString('o') } | ConvertTo-Json -Compress
        [System.IO.File]::WriteAllText($PendingMetaPath, $MetaJson, [System.Text.UTF8Encoding]::new($false))
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        Write-Host "STAGED_${Action}: 已预编译切换包，请完全退出 Antigravity 后运行「应用待生效的归档切换.bat」即可生效。" -ForegroundColor Yellow
        exit 0
    }
    if ($NonInteractive) {
        Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
        Write-Error 'Antigravity 正在运行并占用 app.asar，请完全退出客户端后重试。'
        exit 2
    }
    Write-Host '检测到 Antigravity 正在运行并占用 app.asar。' -ForegroundColor Yellow
    Write-Host '请先完全退出 Antigravity（注意托盘图标也要退出），然后按回车键重试替换...' -ForegroundColor Yellow
    Read-Host
    Copy-Item -Path $PatchedAsar -Destination $AsarPath -Force
    Remove-Item -Path $PendingMetaPath -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $StagedAsarPath -Force -ErrorAction SilentlyContinue
    Write-Host "APPLIED_${Action}: 切换完成！现在可以重新打开 Antigravity。" -ForegroundColor Green
}

Remove-Item -Path $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
