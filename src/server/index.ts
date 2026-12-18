import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  AccountChannel,
  AccountRecord,
  ModelGroupKey,
  PlanTier,
  QuotaBoardState,
  createAccountRecord,
  evaluateWindow,
  formatDurationZh,
  hasFiveHourWindow,
  loadState,
  pushEvent,
  readAccountTodayTokens,
  recommendAccounts,
  resolvePrismSnapshotPath,
  saveState,
} from "../shared/store.js";
import {
  ensurePrismSidebarNav,
  getPrismArchiveGuardStatus,
  resolvePrismRootDir,
  setPrismArchiveGuard,
} from "../shared/prism-nav-patch.js";

const APP_URI = "ui://quota-board/app.html";

function parseCliArgs(): { dataDir?: string; pluginRoot?: string } {
  let dataDir: string | undefined;
  let pluginRoot: string | undefined;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--data_dir=")) {
      dataDir = arg.slice("--data_dir=".length);
    } else if (arg.startsWith("--plugin_root=")) {
      pluginRoot = arg.slice("--plugin_root=".length);
    }
  }
  return { dataDir, pluginRoot };
}

const CLI = parseCliArgs();
if (CLI.dataDir && !process.env.PLUGIN_DATA) {
  process.env.PLUGIN_DATA = CLI.dataDir;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLUGIN_ROOT = CLI.pluginRoot || process.env.PLUGIN_ROOT || path.resolve(__dirname, "..");

function resolveHtmlPath(): string {
  if (process.env.AGY_QUOTA_BOARD_HTML) {
    return process.env.AGY_QUOTA_BOARD_HTML;
  }
  return path.join(DEFAULT_PLUGIN_ROOT, "dist", "app.html");
}

type PrismBridgeStatus = "connected" | "waiting_snapshot" | "patch_missing" | "prism_not_found";
type ArchivePatchStatus = "patched" | "patch_missing" | "asar_not_found";

function resolveAntigravityAsarPath(): string {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "Programs", "antigravity", "resources", "app.asar");
}

function resolveArchivePatchDir(): string {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(localAppData, "Programs", "Antigravity-Hans");
}

function resolveArchivePatchScriptPath(): string {
  return path.join(resolveArchivePatchDir(), "patch-hide-archive.ps1");
}

function getPendingArchiveAction(): "enable" | "disable" | null {
  try {
    const stagedAsar = path.join(path.dirname(resolveAntigravityAsarPath()), "app.asar.staged");
    const metaPath = path.join(resolveArchivePatchDir(), "archive_pending.json");
    if (!fs.existsSync(stagedAsar) || !fs.existsSync(metaPath)) {
      return null;
    }
    const parsed = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as { action?: string };
    return parsed.action === "enable" || parsed.action === "disable" ? parsed.action : null;
  } catch {
    return null;
  }
}

/** 只读检测左侧任务栏悬停归档按钮隐藏补丁状态（综合美化插件实时守护 + app.asar 静态补丁） */
function checkArchivePatchStatus(): ArchivePatchStatus {
  const prismGuard = getPrismArchiveGuardStatus();
  if (prismGuard.installed) {
    return prismGuard.enabled ? "patched" : "patch_missing";
  }
  const asarPath = resolveAntigravityAsarPath();
  if (!fs.existsSync(asarPath)) {
    return "asar_not_found";
  }
  try {
    const buf = fs.readFileSync(asarPath);
    return buf.includes("installHideSidebarArchiveButton") ? "patched" : "patch_missing";
  } catch {
    return "patch_missing";
  }
}

function getArchiveGuardMode(): "prism_live" | "asar" {
  const prismGuard = getPrismArchiveGuardStatus();
  return prismGuard.installed ? "prism_live" : "asar";
}

function runAsarArchivePatchAsync(action: "enable" | "disable"): void {
  const scriptPath = resolveArchivePatchScriptPath();
  if (!fs.existsSync(scriptPath)) return;
  execFile(
    "powershell",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
      "-Action",
      action,
      "-NonInteractive",
      "-StageOnLock",
    ],
    { timeout: 60000 },
    () => {},
  );
}

/** 开启或关闭左侧任务栏悬停「归档」快捷按钮隐藏补丁 */
function toggleArchivePatch(action: "enable" | "disable"): { ok: boolean; staged?: boolean; message: string } {
  const wantHide = action === "enable";
  const state = loadState();
  state.hideSidebarArchive = wantHide;
  saveState(state);

  const actionZh = wantHide ? "开启防误触（隐藏悬停归档）" : "关闭防误触（恢复原生归档）";

  // 优先走 obsidian-prism 实时守护通道：免重启即刻生效，且 Antigravity 客户端自动更新后也不会失效
  if (fs.existsSync(path.join(resolvePrismRootDir(), "host-workbench-enhancer.js"))) {
    const prismRes = setPrismArchiveGuard(wantHide, { hotInject: true });
    if (prismRes.ok) {
      // 同步让 app.asar 后台跟进（若被占用仅静默预编译，不打扰当前免重启体验）
      const asarPath = resolveAntigravityAsarPath();
      if (fs.existsSync(asarPath)) {
        try {
          const hasAsarPatch = fs.readFileSync(asarPath).includes("installHideSidebarArchiveButton");
          if (wantHide !== hasAsarPatch) runAsarArchivePatchAsync(action);
        } catch {}
      }
      return {
        ok: true,
        staged: false,
        message: prismRes.hotInjected
          ? `已切换为「${actionZh}」，已即时热生效（无需重启，客户端更新也不会关闭）。`
          : `已切换为「${actionZh}」（已由美化插件持久记住，下次启动自动生效）。`,
      };
    }
  }

  const status = checkArchivePatchStatus();
  if (status === "asar_not_found") {
    return { ok: false, message: "未找到 Antigravity 客户端的 app.asar 文件。" };
  }
  if (wantHide && status === "patched") {
    return { ok: true, message: "左侧归档防误触已处于开启状态（悬停归档按钮已隐藏）。" };
  }
  if (!wantHide && status === "patch_missing") {
    return { ok: true, message: "左侧归档防误触已处于关闭状态（悬停归档按钮正常显示）。" };
  }
  const scriptPath = resolveArchivePatchScriptPath();
  if (!fs.existsSync(scriptPath)) {
    return { ok: false, message: `未找到补丁脚本：${scriptPath}` };
  }
  try {
    const out = execFileSync(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-Action",
        action,
        "-NonInteractive",
        "-StageOnLock",
      ],
      { encoding: "utf-8", timeout: 60000 },
    );
    if (out.includes("STAGED_")) {
      const batPath = path.join(resolveArchivePatchDir(), "应用待生效的归档切换.bat");
      return {
        ok: true,
        staged: true,
        message: `已预编译「${actionZh}」安装包！因 Antigravity 当前正运行占用 app.asar，请完全退出客户端后双击运行 ${batPath}，再重开客户端即生效。`,
      };
    }
    return {
      ok: true,
      staged: false,
      message: `已切换为「${actionZh}」，重启一次 Antigravity 客户端即可生效。`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("占用") || msg.includes("process cannot access")) {
      return {
        ok: false,
        message: `app.asar 正被客户端占用，请完全退出 Antigravity 后运行「${wantHide ? "隐藏左侧归档按钮.bat" : "恢复左侧归档按钮.bat"}」。`,
      };
    }
    return { ok: false, message: `切换失败：${msg}` };
  }
}

/** 启动时按持久化偏好自动对齐归档防误触状态，防止客户端更新后自动关闭 */
function reconcileArchiveGuardOnStartup(): void {
  try {
    const state = loadState();
    const wantHide = state.hideSidebarArchive !== false;
    const prismEnhancer = path.join(resolvePrismRootDir(), "host-workbench-enhancer.js");
    if (fs.existsSync(prismEnhancer)) {
      const cur = getPrismArchiveGuardStatus();
      if (!cur.installed || cur.enabled !== wantHide) {
        setPrismArchiveGuard(wantHide, { hotInject: true });
      }
      return;
    }
    // 未装美化插件时，若客户端更新覆盖了 app.asar 则后台自动重补
    if (wantHide && checkArchivePatchStatus() === "patch_missing") {
      runAsarArchivePatchAsync("enable");
    }
  } catch {}
}

function resolvePrismStorePath(): string {
  return path.join(
    os.homedir(),
    ".gemini",
    "config",
    "plugins",
    "obsidian-prism",
    "vendor",
    "pulse-dashboard",
    "sidecars",
    "panel",
    "store.mjs",
  );
}

/** 只读检测美化插件与桥接补丁（含快照导出与左侧栏保底入口）状态，便于在插件升级后提醒用户 */
function checkPrismBridgeStatus(): PrismBridgeStatus {
  const storePath = resolvePrismStorePath();
  if (!fs.existsSync(storePath)) {
    return fs.existsSync(resolvePrismSnapshotPath()) ? "connected" : "prism_not_found";
  }
  try {
    const content = fs.readFileSync(storePath, "utf-8");
    if (!content.includes("exportQuotaSnapshotForBoard") || content.includes("identity || email || 'local'")) {
      return "patch_missing";
    }
  } catch {
    return "waiting_snapshot";
  }
  const navCheck = ensurePrismSidebarNav({ checkOnly: true });
  if (navCheck.ok && !navCheck.installed) {
    return "patch_missing";
  }
  return fs.existsSync(resolvePrismSnapshotPath()) ? "connected" : "waiting_snapshot";
}

const PRISM_HELPER_SNIPPET = `
import { mkdirSync as _agyMkdirSync, readFileSync as _agyReadFileSync, renameSync as _agyRenameSync, writeFileSync as _agyWriteFileSync } from 'node:fs';
import { homedir as _agyHomedir } from 'node:os';
import { join as _agyJoin } from 'node:path';

/**
 * 将当前登录账号的邮箱与实时配额快照以原子方式写入共享只读文件，
 * 供 agy-quota-board 多账号看板插件同步，绝不发送额外网络请求。
 */
function exportQuotaSnapshotForBoard(user, quota, identity, at) {
  try {
    if (!Array.isArray(quota) || !quota.length) return;
    const us = user?.userStatus && typeof user.userStatus === 'object' ? user.userStatus : {};
    const email = typeof us.email === 'string' ? us.email.trim() : '';
    const displayName = typeof us.name === 'string' ? us.name.trim() : '';
    const userTier = us.userTier && typeof us.userTier === 'object'
      ? {
          id: typeof us.userTier.id === 'string' ? us.userTier.id : '',
          name: typeof us.userTier.name === 'string' ? us.userTier.name : '',
          preferredName: typeof us.userTier.preferredName === 'string' ? us.userTier.preferredName : '',
        }
      : null;
    const planInfo = us.planStatus?.planInfo && typeof us.planStatus.planInfo === 'object'
      ? {
          planName: typeof us.planStatus.planInfo.planName === 'string' ? us.planStatus.planInfo.planName : '',
          teamsTier: typeof us.planStatus.planInfo.teamsTier === 'string' ? us.planStatus.planInfo.teamsTier : '',
        }
      : null;
    const modelLabels = Array.isArray(us.cascadeModelConfigData?.clientModelConfigs)
      ? us.cascadeModelConfigData.clientModelConfigs.map((c) => (typeof c?.label === 'string' ? c.label.trim() : '')).filter(Boolean)
      : [];
    // 若切号/鉴权刷新瞬间缺少账号指纹与邮箱，直接跳过本次快照落盘，避免生成重复的匿名 local 幽灵账号
    if (!identity && !email) return;
    const accountKey = identity || email;
    const dataDir = _agyJoin(_agyHomedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-quota-board');
    _agyMkdirSync(dataDir, { recursive: true });
    const snapPath = _agyJoin(dataDir, 'prism_snapshot.json');
    let existing = { version: 1, currentAccountKey: accountKey, updatedAt: '', accounts: {} };
    try {
      const raw = _agyReadFileSync(snapPath, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && parsed.accounts && typeof parsed.accounts === 'object') {
        existing = parsed;
      }
    } catch {}
    const isoAt = new Date(at || Date.now()).toISOString();
    existing.version = 1;
    existing.currentAccountKey = accountKey;
    existing.updatedAt = isoAt;
    existing.accounts[accountKey] = {
      accountKey,
      email,
      displayName,
      userTier,
      planInfo,
      modelLabels,
      updatedAt: isoAt,
      groups: quota,
    };
    const tmpPath = \`\${snapPath}.\${process.pid}.\${Date.now()}.tmp\`;
    _agyWriteFileSync(tmpPath, JSON.stringify(existing, null, 2), 'utf-8');
    _agyRenameSync(tmpPath, snapPath);
  } catch {}
}
`;

/**
 * 在 obsidian-prism 升级覆盖后，安全重装快照导出桥接与左侧栏保底入口代码。
 */
function repairPrismBridge(): { ok: boolean; message: string } {
  const storePath = resolvePrismStorePath();
  if (!fs.existsSync(storePath)) {
    return { ok: false, message: "未找到 obsidian-prism 的 store.mjs，请确认已安装美化插件。" };
  }
  const wantHide = loadState().hideSidebarArchive !== false;
  const orig = fs.readFileSync(storePath, "utf-8");
  const navRes = ensurePrismSidebarNav({ checkOnly: false, archiveGuardEnabled: wantHide });
  const navMsg = navRes.updatedFiles && navRes.updatedFiles > 0 ? `；${navRes.message}` : "";

  if (orig.includes("exportQuotaSnapshotForBoard")) {
    let patchedExisting = orig;
    const legacyFallback = "    const accountKey = identity || email || 'local';";
    if (patchedExisting.includes(legacyFallback)) {
      patchedExisting = patchedExisting.replace(
        legacyFallback,
        "    if (!identity && !email) return;\n    const accountKey = identity || email;",
      );
      fs.writeFileSync(`${storePath}.bak_board`, orig, "utf-8");
      fs.writeFileSync(storePath, patchedExisting, "utf-8");
      return {
        ok: true,
        message: `已升级美化插件快照防重保护（禁止匿名 local 重复建档）${navMsg}。重启一次 Antigravity 即可生效。`,
      };
    }
    if (navRes.updatedFiles && navRes.updatedFiles > 0) {
      return {
        ok: true,
        message: `快照桥接已存在，已补全左侧栏保底入口（更新 ${navRes.updatedFiles} 个文件）。重启一次 Antigravity 即可生效。`,
      };
    }
    return { ok: true, message: "美化插件桥接与侧边栏保底入口均已就绪，无需重复安装。" };
  }

  // 在最后一条静态 import 之后插入独立 helper（自带不冲突的 _agy* 别名）
  const importMatches = [...orig.matchAll(/^import\s.+?;[ \t]*$/gm)];
  if (!importMatches.length) {
    return { ok: false, message: "store.mjs 结构与预期不符，无法安全自动插入。" };
  }
  const lastImport = importMatches[importMatches.length - 1];
  const insertPos = (lastImport.index ?? 0) + lastImport[0].length;

  let next = orig.slice(0, insertPos) + "\n" + PRISM_HELPER_SNIPPET + orig.slice(insertPos);

  // 兼容 v1.0.8 (Date.now()) 与 v1.0.9 (fetchedAt ?? Date.now())，优先精准挂载主路径成功出口
  const v109Re = /(this\.quota\s*=\s*primaryQuota;\s*\r?\n\s*this\.quotaAt\s*=\s*fetchedAt\s*\?\?\s*Date\.now\(\);)/g;
  const v108Re = /(this\.quota\s*=\s*[^;\n]+;\s*\r?\n\s*this\.quotaAt\s*=\s*Date\.now\(\);)/g;
  let hits = 0;
  if (v109Re.test(next)) {
    next = next.replace(v109Re, (match) => {
      hits += 1;
      return `${match}\n      exportQuotaSnapshotForBoard(user, this.quota, this.identity, this.quotaAt);`;
    });
  } else {
    next = next.replace(v108Re, (match) => {
      hits += 1;
      return `${match}\n      exportQuotaSnapshotForBoard(user, this.quota, this.identity, this.quotaAt);`;
    });
  }

  if (hits === 0) {
    return { ok: false, message: "未匹配到 store.mjs 中的配额赋值位置，建议联系助手适配新版。" };
  }

  fs.writeFileSync(`${storePath}.bak_board`, orig, "utf-8");
  fs.writeFileSync(storePath, next, "utf-8");
  return {
    ok: true,
    message: `已成功为美化插件重连快照桥接（匹配 ${hits} 处出口）${navMsg}。重启一次 Antigravity 即可生效。`,
  };
}

function resolveAccount(state: QuotaBoardState, idOrName: string): AccountRecord | undefined {
  const key = idOrName.trim().toLowerCase();
  return state.accounts.find(
    (a) => a.id.toLowerCase() === key || a.name.toLowerCase() === key,
  );
}

/** 构造返回给 UI 与 Model 的统一视图负载 */
function buildBoardPayload(state: QuotaBoardState) {
  const nowMs = Date.now();
  const accounts = state.accounts.map((acc) => {
    const gemini5h = evaluateWindow(acc.groups.gemini.fiveHour, nowMs, "5h");
    const geminiWeek = evaluateWindow(acc.groups.gemini.weekly, nowMs, "weekly");
    const claude5h = evaluateWindow(acc.groups.claude_gpt.fiveHour, nowMs, "5h");
    const claudeWeek = evaluateWindow(acc.groups.claude_gpt.weekly, nowMs, "weekly");

    return {
      id: acc.id,
      name: acc.name,
      label: acc.label,
      email: acc.email || "",
      lastPrismSyncAt: acc.lastPrismSyncAt || null,
      plan: acc.plan,
      channel: acc.channel || "auto",
      channelGuess: acc.channelGuess || "",
      tierBadgeNote: acc.tierBadgeNote || "",
      detectReasons: acc.detectReasons || [],
      prismUserTierId: acc.prismUserTierId || "",
      availableModels: acc.availableModels || [],
      planManualOverride: Boolean(acc.planManualOverride),
      enabled: acc.enabled,
      notes: acc.notes,
      supports5h: hasFiveHourWindow(acc.plan),
      isActive: acc.id === state.activeAccountId,
      todayUsage: readAccountTodayTokens(acc.prismIdentity),
      stats: acc.stats,
      groups: {
        gemini: { fiveHour: gemini5h, weekly: geminiWeek },
        claude_gpt: { fiveHour: claude5h, weekly: claudeWeek },
      },
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    activeAccountId: state.activeAccountId,
    bridgeStatus: checkPrismBridgeStatus(),
    archivePatchStatus: checkArchivePatchStatus(),
    archiveGuardMode: getArchiveGuardMode(),
    archivePendingAction: getArchiveGuardMode() === "prism_live" ? null : getPendingArchiveAction(),
    archivePatchDir: resolveArchivePatchDir(),
    lastPrismSyncAt: state.lastPrismSyncAt || null,
    accounts,
    recommendations: {
      gemini: recommendAccounts(state, "gemini", nowMs),
      claude_gpt: recommendAccounts(state, "claude_gpt", nowMs),
    },
  };
}

function serverChannelLabel(channel?: AccountChannel): string {
  const map: Record<AccountChannel, string> = {
    auto: "",
    official_paid: "官网直购",
    jio_promo: "Jio 合作号",
    student: "学生优惠",
    family: "家庭组",
    enterprise: "企业/团队",
    trial_free: "试用/免费",
    other: "其他来源",
  };
  return channel ? map[channel] || "" : "";
}
function serverPlanLabel(plan: PlanTier): string {
  const map: Record<PlanTier, string> = {
    ultra: "ULTRA",
    pro: "PRO",
    plus: "PLUS",
    promo: "优惠账号",
    free: "FREE",
  };
  return map[plan] || plan.toUpperCase();
}

function buildTextSummary(state: QuotaBoardState, focusGroup: ModelGroupKey = "gemini"): string {
  const payload = buildBoardPayload(state);
  const recs = payload.recommendations[focusGroup];
  const claudeRecMap = new Map(payload.recommendations.claude_gpt.map((r) => [r.accountId, r]));
  const active = payload.accounts.find((a) => a.isActive);
  const lines: string[] = [
    `当前激活账号：${active ? `${active.name} (${serverPlanLabel(active.plan)})` : "未设置"}`,
    `模型组视图：${focusGroup === "gemini" ? "合并视图（Gemini 主导，含可用 Claude / GPT）" : "Claude / GPT 系列"}`,
    "",
    "各账号实时额度：",
  ];

  for (const r of recs) {
    const acc = payload.accounts.find((a) => a.id === r.accountId)!;
    const mark = acc.isActive ? "[当前] " : "";
    const statusTag =
      r.status === "ready"
        ? "可用"
        : r.status === "cooldown_5h"
          ? "5h冷却"
          : r.status === "weekly_exhausted"
            ? "周限已满"
            : "已停用";
    const groupPrefix = focusGroup === "gemini" ? "Gemini " : "Claude / GPT ";
    const hasClaude =
      acc.groups.claude_gpt.fiveHour.effectivePct !== null ||
      acc.groups.claude_gpt.weekly.effectivePct !== null;
    const claudeExtra =
      focusGroup === "gemini" && hasClaude
        ? ` | Claude / GPT ${claudeRecMap.get(acc.id)?.reason || ""}`
        : "";
    const modelsExtra =
      acc.plan === "promo" && acc.availableModels.length > 0
        ? ` [仅限: ${acc.availableModels.join(", ")}]`
        : "";
    const chTag = serverChannelLabel(acc.channel) || acc.tierBadgeNote;
    const chExtra = chTag ? ` · ${chTag}` : "";
    lines.push(
      `- ${mark}${acc.name} (${serverPlanLabel(acc.plan)}${chExtra} · ${statusTag})${modelsExtra}：${groupPrefix}${r.reason}${claudeExtra}`,
    );
    if (acc.channelGuess) {
      lines.push(`  识别推断：${acc.channelGuess}`);
    }
  }

  const best = recs.find((r) => r.status === "ready");
  if (best) {
    lines.push("", `任务分配建议：优先考虑「${best.accountName}」—— ${best.reason}。`);
  } else {
    lines.push("", "任务分配建议：当前记录中暂无可用账号，请检查其他账号是否已过刷新时间或校准额度。");
  }
  return lines.join("\n");
}

function applyCalibration(params: {
  state: QuotaBoardState;
  accountIdOrName: string;
  groupKey: ModelGroupKey;
  fiveHourPct?: number;
  fiveHourResetMinutes?: number;
  weeklyPct?: number;
  weeklyResetHours?: number;
  notes?: string;
}): { ok: boolean; message: string; state: QuotaBoardState } {
  const acc = resolveAccount(params.state, params.accountIdOrName);
  if (!acc) {
    return {
      ok: false,
      message: `未找到账号 "${params.accountIdOrName}"`,
      state: params.state,
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const group = acc.groups[params.groupKey];

  if (typeof params.fiveHourPct === "number") {
    group.fiveHour.remainingPct = Math.max(0, Math.min(100, Math.round(params.fiveHourPct)));
    group.fiveHour.lastCalibratedAt = nowIso;
    group.fiveHour.callsSinceCalibration = 0;
    group.fiveHour.sessionsSinceCalibration = 0;
  }
  if (typeof params.fiveHourResetMinutes === "number") {
    group.fiveHour.resetAt =
      params.fiveHourResetMinutes > 0
        ? new Date(nowMs + params.fiveHourResetMinutes * 60000).toISOString()
        : null;
  }

  if (typeof params.weeklyPct === "number") {
    group.weekly.remainingPct = Math.max(0, Math.min(100, Math.round(params.weeklyPct)));
    group.weekly.lastCalibratedAt = nowIso;
    group.weekly.callsSinceCalibration = 0;
    group.weekly.sessionsSinceCalibration = 0;
  }
  if (typeof params.weeklyResetHours === "number") {
    group.weekly.resetAt =
      params.weeklyResetHours > 0
        ? new Date(nowMs + params.weeklyResetHours * 3600000).toISOString()
        : null;
  }

  if (typeof params.notes === "string") {
    acc.notes = params.notes.trim();
  }
  acc.updatedAt = nowIso;

  const summaryParts: string[] = [];
  if (typeof params.fiveHourPct === "number") summaryParts.push(`5h=${params.fiveHourPct}%`);
  if (typeof params.fiveHourResetMinutes === "number") {
    summaryParts.push(`5h刷新=${formatDurationZh(params.fiveHourResetMinutes * 60000)}`);
  }
  if (typeof params.weeklyPct === "number") summaryParts.push(`周=${params.weeklyPct}%`);
  if (typeof params.weeklyResetHours === "number") {
    summaryParts.push(`周刷新=${formatDurationZh(params.weeklyResetHours * 3600000)}`);
  }

  pushEvent(params.state, {
    timestamp: nowIso,
    accountId: acc.id,
    accountName: acc.name,
    eventType: "calibrate",
    modelName: params.groupKey,
    groupKey: params.groupKey,
    workspace: "额度校准",
    callsDelta: 0,
    summary: `校准 ${acc.name} (${params.groupKey}): ${summaryParts.join(", ") || "更新备注"}`,
  });

  saveState(params.state);
  return {
    ok: true,
    message: `已更新「${acc.name}」的 ${params.groupKey} 额度记录。`,
    state: params.state,
  };
}

function createServer(): McpServer {
  const server = new McpServer(
    { name: "agy-quota-board", version: "1.0.0" },
    { capabilities: { resources: {}, tools: {} } },
  );

  // 注册交互式 HTML UI 资源
  registerAppResource(
    server,
    "多账号额度监控看板",
    APP_URI,
    {
      description: "Google Antigravity 多账号 5 小时与周额度纯本地监控看板",
      _meta: { ui: { prefersBorder: false } },
    },
    async () => {
      const htmlPath = resolveHtmlPath();
      const html = fs.existsSync(htmlPath)
        ? fs.readFileSync(htmlPath, "utf-8")
        : "<!doctype html><html><body><p>看板资源尚未构建，请运行 npm run build。</p></body></html>";
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: { ui: { prefersBorder: false } },
          },
        ],
      };
    },
  );

  // 主入口工具：侧边栏 "+"、左侧全局菜单、对话内联卡片
  registerAppTool(
    server,
    "open_quota_board",
    {
      title: "账号额度监控",
      description:
        "打开 Google Antigravity 多账号 5 小时及周额度可视化监控看板，展示各账号剩余百分比、到期倒计时、自动捕获的调用统计和任务分配推荐。",
      inputSchema: {
        focusGroup: z.enum(["gemini", "claude_gpt"]).optional(),
      },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "账号额度监控" },
            { type: "global", title: "账号额度监控" },
          ],
        },
      },
    },
    async (args) => {
      const state = loadState();
      const focusGroup: ModelGroupKey = args?.focusGroup || "gemini";
      const payload = buildBoardPayload(state);
      return {
        content: [{ type: "text", text: buildTextSummary(state, focusGroup) }],
        structuredContent: payload,
      };
    },
  );

  // Model 查询工具：快速文字总结，无需弹窗
  server.registerTool(
    "get_quota_summary",
    {
      title: "查询多账号额度摘要",
      description:
        "查询所有 Google Antigravity 账号的 5 小时滚动限额、周额度剩余、重置倒计时及优先分配建议（纯文字摘要）。",
      inputSchema: {
        focusGroup: z.enum(["gemini", "claude_gpt"]).optional(),
      },
    },
    async (args) => {
      const state = loadState();
      const focusGroup: ModelGroupKey = args?.focusGroup || "gemini";
      return {
        content: [{ type: "text", text: buildTextSummary(state, focusGroup) }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  // Model + App 切换当前使用标记（绝不操作登录态，仅切换本地记账归属）
  server.registerTool(
    "switch_active_account",
    {
      title: "切换当前记账账号",
      description:
        "标记用户当前正在使用哪一个 Google 账号，后续 Hooks 自动统计的会话和调用轮次将归属到该账号（仅更新本地台账归属，不会修改客户端登录凭证）。",
      inputSchema: {
        accountIdOrName: z.string().describe("账号 ID 或账号名称"),
      },
    },
    async ({ accountIdOrName }) => {
      const state = loadState();
      const acc = resolveAccount(state, accountIdOrName);
      if (!acc) {
        return {
          isError: true,
          content: [{ type: "text", text: `未找到账号 "${accountIdOrName}"，请先确认账号名称。` }],
        };
      }
      state.activeAccountId = acc.id;
      pushEvent(state, {
        timestamp: new Date().toISOString(),
        accountId: acc.id,
        accountName: acc.name,
        eventType: "switch",
        modelName: "-",
        groupKey: "gemini",
        workspace: "本地台账",
        callsDelta: 0,
        summary: `当前记账账号切换为 ${acc.name}`,
      });
      saveState(state);
      return {
        content: [
          {
            type: "text",
            text: `已将当前活跃记账账号切换为「${acc.name}」。\n\n${buildTextSummary(state)}`,
          },
        ],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  // Model 校准工具
  server.registerTool(
    "calibrate_account_quota",
    {
      title: "校准账号额度与重置时间",
      description:
        "录入或校准某个账号在指定模型组（gemini 或 claude_gpt）的 5 小时剩余百分比、距离 5 小时刷新的剩余分钟数、周剩余百分比以及距离周重置的剩余小时数。",
      inputSchema: {
        accountIdOrName: z.string().describe("账号 ID 或名称"),
        groupKey: z.enum(["gemini", "claude_gpt"]).default("gemini"),
        fiveHourPct: z.number().min(0).max(100).optional(),
        fiveHourResetMinutes: z.number().min(0).max(600).optional(),
        weeklyPct: z.number().min(0).max(100).optional(),
        weeklyResetHours: z.number().min(0).max(24 * 14).optional(),
        notes: z.string().optional(),
      },
    },
    async (args) => {
      const state = loadState();
      const result = applyCalibration({
        state,
        accountIdOrName: args.accountIdOrName,
        groupKey: args.groupKey,
        fiveHourPct: args.fiveHourPct,
        fiveHourResetMinutes: args.fiveHourResetMinutes,
        weeklyPct: args.weeklyPct,
        weeklyResetHours: args.weeklyResetHours,
        notes: args.notes,
      });
      if (!result.ok) {
        return { isError: true, content: [{ type: "text", text: result.message }] };
      }
      return {
        content: [{ type: "text", text: `${result.message}\n\n${buildTextSummary(result.state, args.groupKey)}` }],
        structuredContent: buildBoardPayload(result.state),
      };
    },
  );

  // Model 新增/编辑账号工具
  server.registerTool(
    "upsert_account",
    {
      title: "新增或更新账号档案",
      description: "新增一个 Google Antigravity 账号记录或更新现有账号名称、套餐档位与分配备注（严禁填入密码或 Token）。",
      inputSchema: {
        id: z.string().optional(),
        name: z.string().describe("账号显示名称，如：主力号A"),
        label: z.string().optional().describe("脱敏副标题，如：gmail前缀或用途"),
        plan: z.enum(["ultra", "pro", "plus", "promo", "free"]).optional(),
        channel: z
          .enum(["auto", "official_paid", "jio_promo", "student", "family", "enterprise", "trial_free", "other"])
          .optional()
          .describe("可选：人工标记来源渠道（auto 为自动推断）"),
        enabled: z.boolean().optional(),
        notes: z.string().optional(),
      },
    },
    async (args) => {
      const state = loadState();
      const existing = args.id
        ? state.accounts.find((a) => a.id === args.id)
        : resolveAccount(state, args.name);

      if (existing) {
        existing.name = args.name.trim();
        if (typeof args.label === "string") existing.label = args.label.trim();
        if (args.plan && args.plan !== existing.plan) {
          existing.plan = args.plan;
          existing.planManualOverride = true;
        }
        if (args.channel) {
          existing.channel = args.channel;
        }
        if (typeof args.enabled === "boolean") existing.enabled = args.enabled;
        if (typeof args.notes === "string") existing.notes = args.notes.trim();
        existing.updatedAt = new Date().toISOString();
      } else {
        const created = createAccountRecord({
          id: args.id,
          name: args.name,
          label: args.label,
          plan: args.plan as PlanTier | undefined,
          notes: args.notes,
        });
        if (args.channel) created.channel = args.channel;
        if (typeof args.enabled === "boolean") created.enabled = args.enabled;
        state.accounts.push(created);
      }

      saveState(state);
      return {
        content: [{ type: "text", text: `已保存账号「${args.name}」。\n\n${buildTextSummary(state)}` }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  // ================= App-only 工具（仅供 UI 交互实时调用） =================

  server.registerTool(
    "repair_prism_bridge",
    {
      title: "重连美化插件快照桥接",
      description:
        "当用户升级 obsidian-prism 美化插件后若快照桥接被覆盖，自动在 store.mjs 安全重装只读快照导出补丁。",
      inputSchema: {},
    },
    async () => {
      const res = repairPrismBridge();
      const state = loadState();
      return {
        isError: !res.ok,
        content: [{ type: "text", text: res.message }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_repair_prism_bridge",
    {
      description: "UI 一键重连美化插件快照桥接",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      const res = repairPrismBridge();
      const state = loadState();
      return {
        isError: !res.ok,
        content: [{ type: "text", text: res.message }],
        structuredContent: {
          ...buildBoardPayload(state),
          bridgeRepairMessage: res.message,
        },
      };
    },
  );

  server.registerTool(
    "repair_archive_patch",
    {
      title: "重装左侧归档按钮隐藏补丁",
      description:
        "当 Antigravity 客户端升级覆盖 app.asar 后，自动重装隐藏左侧任务栏悬停归档按钮的防误触补丁。",
      inputSchema: {},
    },
    async () => {
      const res = toggleArchivePatch("enable");
      const state = loadState();
      return {
        isError: !res.ok,
        content: [{ type: "text", text: res.message }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_repair_archive_patch",
    {
      description: "UI 一键开启左侧归档按钮隐藏补丁",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      const res = toggleArchivePatch("enable");
      const state = loadState();
      return {
        isError: !res.ok,
        content: [{ type: "text", text: res.message }],
        structuredContent: {
          ...buildBoardPayload(state),
          archiveRepairMessage: res.message,
        },
      };
    },
  );

  server.registerTool(
    "app_toggle_archive_patch",
    {
      description: "UI 开关左侧归档防误触补丁（enable 隐藏 / disable 恢复显示）",
      inputSchema: { action: z.enum(["enable", "disable"]) },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ action }) => {
      const res = toggleArchivePatch(action);
      const state = loadState();
      return {
        isError: !res.ok,
        content: [{ type: "text", text: res.message }],
        structuredContent: {
          ...buildBoardPayload(state),
          archiveRepairMessage: res.message,
        },
      };
    },
  );

  server.registerTool(
    "app_get_board_state",
    {
      description: "UI 定时或手动刷新完整看板状态",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      const state = loadState();
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_switch_account",
    {
      description: "UI 一键切换当前活跃记账账号",
      inputSchema: { accountId: z.string() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ accountId }) => {
      const state = loadState();
      const acc = state.accounts.find((a) => a.id === accountId);
      if (!acc) {
        return { isError: true, content: [{ type: "text", text: "账号不存在" }] };
      }
      state.activeAccountId = acc.id;
      pushEvent(state, {
        timestamp: new Date().toISOString(),
        accountId: acc.id,
        accountName: acc.name,
        eventType: "switch",
        modelName: "-",
        groupKey: "gemini",
        workspace: "看板操作",
        callsDelta: 0,
        summary: `在看板切换记账账号为 ${acc.name}`,
      });
      saveState(state);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_upsert_account",
    {
      description: "UI 新增或修改账号",
      inputSchema: {
        id: z.string().optional(),
        name: z.string(),
        label: z.string().optional(),
        plan: z.enum(["ultra", "pro", "plus", "promo", "free"]),
        channel: z
          .enum(["auto", "official_paid", "jio_promo", "student", "family", "enterprise", "trial_free", "other"])
          .optional(),
        resetAutoPlan: z.boolean().optional(),
        enabled: z.boolean().optional(),
        notes: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      const state = loadState();
      const existing = args.id ? state.accounts.find((a) => a.id === args.id) : undefined;
      if (existing) {
        existing.name = args.name.trim() || existing.name;
        existing.label = (args.label ?? existing.label).trim();
        if (args.resetAutoPlan) {
          existing.planManualOverride = false;
        } else if (args.plan !== existing.plan) {
          existing.plan = args.plan;
          existing.planManualOverride = true;
        }
        if (args.channel) {
          existing.channel = args.channel;
        }
        if (typeof args.enabled === "boolean") existing.enabled = args.enabled;
        existing.notes = (args.notes ?? existing.notes).trim();
        existing.updatedAt = new Date().toISOString();
        saveState(state);
        const reloaded = loadState();
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: buildBoardPayload(reloaded),
        };
      } else {
        const created = createAccountRecord({
          name: args.name.trim() || `谷歌账号 ${state.accounts.length + 1}`,
          label: args.label,
          plan: args.plan,
          notes: args.notes,
        });
        if (args.channel) created.channel = args.channel;
        if (typeof args.enabled === "boolean") created.enabled = args.enabled;
        state.accounts.push(created);
      }
      saveState(state);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_delete_account",
    {
      description: "UI 删除账号记录",
      inputSchema: { accountId: z.string() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ accountId }) => {
      const state = loadState();
      if (state.accounts.length <= 1) {
        return { isError: true, content: [{ type: "text", text: "至少保留一个账号记录" }] };
      }
      state.accounts = state.accounts.filter((a) => a.id !== accountId);
      if (state.activeAccountId === accountId) {
        state.activeAccountId = state.accounts[0].id;
      }
      saveState(state);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_calibrate_quota",
    {
      description: "UI 校准指定账号的 5 小时及周额度状态",
      inputSchema: {
        accountId: z.string(),
        groupKey: z.enum(["gemini", "claude_gpt"]),
        fiveHourPct: z.number().min(0).max(100).optional(),
        fiveHourResetMinutes: z.number().min(0).max(600).optional(),
        weeklyPct: z.number().min(0).max(100).optional(),
        weeklyResetHours: z.number().min(0).max(24 * 14).optional(),
        notes: z.string().optional(),
      },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      const state = loadState();
      const result = applyCalibration({
        state,
        accountIdOrName: args.accountId,
        groupKey: args.groupKey,
        fiveHourPct: args.fiveHourPct,
        fiveHourResetMinutes: args.fiveHourResetMinutes,
        weeklyPct: args.weeklyPct,
        weeklyResetHours: args.weeklyResetHours,
        notes: args.notes,
      });
      if (!result.ok) {
        return { isError: true, content: [{ type: "text", text: result.message }] };
      }
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(result.state),
      };
    },
  );

  server.registerTool(
    "app_toggle_alert",
    {
      description: "UI 切换新会话冷却提醒开关",
      inputSchema: { enabled: z.boolean() },
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ enabled }) => {
      const state = loadState();
      state.enableCooldownAlert = enabled;
      saveState(state);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  server.registerTool(
    "app_clear_events",
    {
      description: "UI 清空历史自动记录流水",
      inputSchema: {},
      _meta: { ui: { visibility: ["app"] } },
    },
    async () => {
      const state = loadState();
      state.events = [];
      saveState(state);
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: buildBoardPayload(state),
      };
    },
  );

  return server;
}

async function main(): Promise<void> {
  reconcileArchiveGuardOnStartup();
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

void main();
