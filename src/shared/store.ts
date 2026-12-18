import fs from "node:fs";
import path from "node:path";
import os from "node:os";

/** 支持的订阅档位（promo 表示模型受限的优惠/试用账号） */
export type PlanTier = "ultra" | "pro" | "plus" | "promo" | "free";

/** 账号来源渠道标记（auto 表示根据接口特征自动推断） */
export type AccountChannel =
  | "auto"
  | "official_paid"
  | "jio_promo"
  | "student"
  | "family"
  | "enterprise"
  | "trial_free"
  | "other";

/** 模型配额组：Antigravity 将 Gemini 与 Claude/GPT 分组独立计量 */
export type ModelGroupKey = "gemini" | "claude_gpt";

/** 单个时间窗口（5小时滚动窗口或7天周额度窗口）的配额状态 */
export interface QuotaWindow {
  /** 最近一次确认的剩余百分比 (0-100)，null 表示尚未录入 */
  remainingPct: number | null;
  /** 窗口重置时间 (ISO 8601 字符串)，null 表示当前未启动计时 */
  resetAt: string | null;
  /** 上次人工/CLI 校准的时间 */
  lastCalibratedAt: string | null;
  /** 本窗口内自动记录的调用轮次数（自上次校准或窗口开启以来） */
  callsSinceCalibration: number;
  /** 本窗口内自动记录的会话数 */
  sessionsSinceCalibration: number;
}

/** 账号在某模型组下的配额信息 */
export interface ModelGroupQuota {
  fiveHour: QuotaWindow;
  weekly: QuotaWindow;
}

/** 单个 Google Antigravity 账号记录（严禁存储任何 OAuth Token 或密码） */
export interface AccountRecord {
  id: string;
  name: string;
  /** 脱敏备注，如邮箱前缀或用途说明 */
  label: string;
  /** 关联的 Google 账号邮箱（用于切号自动匹配） */
  email?: string;
  /** obsidian-prism 使用的 sha256(email) 账号唯一指纹 */
  prismIdentity?: string;
  /** 最近一次从美化插件快照同步的时间 */
  lastPrismSyncAt?: string;
  plan: PlanTier;
  /** 手工或自动来源渠道标签 */
  channel?: AccountChannel;
  /** 根据接口特征自动推断的性质与疑似渠道 */
  channelGuess?: string;
  /** 简短识别标签（如 "受限优惠"、"完整Pro"） */
  tierBadgeNote?: string;
  /** 自动识别依据明细 */
  detectReasons?: string[];
  /** 最近识别的官方 userTier.id */
  prismUserTierId?: string;
  /** 由美化插件快照自动识别的可用模型列表 */
  availableModels?: string[];
  /** 用户是否在面板中手工固定过套餐档位（true 时不自动覆写） */
  planManualOverride?: boolean;
  enabled: boolean;
  /** 任务分配备注，例如"适合重型重构" */
  notes: string;
  /** 5小时滚动配额仅 Pro/Ultra 适用，Free/Plus 主要看周额度 */
  groups: Record<ModelGroupKey, ModelGroupQuota>;
  /** 累计统计 */
  stats: {
    totalCalls: number;
    totalSessions: number;
    lastActiveAt: string | null;
  };
  createdAt: string;
  updatedAt: string;
}

/** Hook 自动捕获的任务/交互事件 */
export interface ActivityEvent {
  id: string;
  timestamp: string;
  accountId: string;
  accountName: string;
  eventType: "session_start" | "invocation" | "stop" | "calibrate" | "switch";
  modelName: string;
  groupKey: ModelGroupKey;
  workspace: string;
  callsDelta: number;
  summary: string;
}

/** 持久化状态文件结构 */
export interface QuotaBoardState {
  version: number;
  activeAccountId: string;
  /** 冷却提醒开关：是否在当前账号已耗尽时通过 SessionStart 温和提醒 */
  enableCooldownAlert: boolean;
  /** 左侧任务栏悬停「归档」防误触偏好（默认开启，客户端升级后自动重装/实时守护） */
  hideSidebarArchive?: boolean;
  /** 最近一次从 prism_snapshot.json 自动同步的时间 */
  lastPrismSyncAt?: string;
  accounts: AccountRecord[];
  events: ActivityEvent[];
  /** 用于按会话追踪上一次统计的 invocationNum，避免重复累加 */
  sessionTrackers: Record<
    string,
    {
      accountId: string;
      lastInvocationNum: number;
      startedAt: string;
      lastSeenAt: string;
    }
  >;
}

export const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
export const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 150;
const MAX_SESSION_TRACKERS = 60;

/**
 * 解析状态文件所在的数据目录。
 * 优先使用官方注入的 PLUGIN_DATA，其次使用默认全局插件数据路径。
 */
export function resolveDataDir(explicitDir?: string): string {
  const dir =
    explicitDir ||
    process.env.PLUGIN_DATA ||
    path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-quota-board");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveStatePath(explicitDir?: string): string {
  return path.join(resolveDataDir(explicitDir), "state.json");
}

export function resolvePrismSnapshotPath(explicitDir?: string): string {
  return path.join(resolveDataDir(explicitDir), "prism_snapshot.json");
}

export interface TodayTokenSummary {
  /** 今日活跃会话总 Token（含缓存读取） */
  totalTokens: number;
  /** 净新消耗 Token（未命中缓存输入 + 输出，最贴近实际额度消耗） */
  effectiveTokens: number;
  /** 今日活跃会话数 */
  sessions: number;
}

const todayTokenFileCache = new Map<
  string,
  { mtimeMs: number; size: number; activeMs: number | null; totalTokens: number; effectiveTokens: number }
>();

/**
 * 读取 obsidian-prism 本地落盘的 telemetry/history-v1/<prismIdentity>/，
 * 汇总该账号今日活跃会话的真实 Token 消耗（仅读磁盘，带 mtime+size 缓存，零额外开销）。
 */
export function readAccountTodayTokens(prismIdentity?: string): TodayTokenSummary {
  const empty: TodayTokenSummary = { totalTokens: 0, effectiveTokens: 0, sessions: 0 };
  if (!prismIdentity || !/^[0-9a-f]{64}$/i.test(prismIdentity)) {
    return empty;
  }

  const historyDir = path.join(
    os.homedir(),
    ".gemini",
    "antigravity",
    "sidecar_data",
    "obsidian-prism",
    "telemetry",
    "history-v1",
    prismIdentity,
  );
  if (!fs.existsSync(historyDir)) {
    return empty;
  }

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();

  let totalTokens = 0;
  let effectiveTokens = 0;
  let sessions = 0;

  try {
    const entries = fs.readdirSync(historyDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const fullPath = path.join(historyDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs < todayMs) continue;

        const cached = todayTokenFileCache.get(fullPath);
        let activeMs: number | null;
        let tTotal: number;
        let tEffective: number;

        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          activeMs = cached.activeMs;
          tTotal = cached.totalTokens;
          tEffective = cached.effectiveTokens;
        } else {
          const data = JSON.parse(fs.readFileSync(fullPath, "utf-8")) as {
            savedAt?: string;
            metrics?: {
              lastActiveAt?: string;
              tokens?: {
                totalTokens?: number;
                uncachedTokens?: number;
                outputTokens?: number;
              };
              counts?: {
                input?: number;
                output?: number;
                cacheRead?: number;
              };
            };
          };

          const activeIso = data.metrics?.lastActiveAt || data.savedAt;
          const parsedActive = activeIso ? Date.parse(activeIso) : Number.NaN;
          activeMs = Number.isFinite(parsedActive) ? parsedActive : null;

          const tok = data.metrics?.tokens;
          const cnt = data.metrics?.counts;
          tTotal =
            typeof tok?.totalTokens === "number"
              ? tok.totalTokens
              : (cnt?.input || 0) + (cnt?.output || 0) + (cnt?.cacheRead || 0);
          tEffective =
            typeof tok?.uncachedTokens === "number" || typeof tok?.outputTokens === "number"
              ? (tok?.uncachedTokens || 0) + (tok?.outputTokens || 0)
              : (cnt?.input || 0) + (cnt?.output || 0);

          todayTokenFileCache.set(fullPath, {
            mtimeMs: stat.mtimeMs,
            size: stat.size,
            activeMs,
            totalTokens: tTotal,
            effectiveTokens: tEffective,
          });
        }

        if (activeMs !== null && activeMs < todayMs) continue;

        if (tTotal > 0 || tEffective > 0) {
          totalTokens += tTotal;
          effectiveTokens += tEffective;
          sessions += 1;
        }
      } catch {
        // 忽略单个正在写入或损坏的会话文件
      }
    }
  } catch {
    return empty;
  }

  return { totalTokens, effectiveTokens, sessions };
}

interface PrismWindowSnap {
  available?: boolean;
  remaining?: number | null;
  resetAt?: string | null;
  expired?: boolean;
}

interface PrismGroupSnap {
  id?: string;
  name?: string;
  description?: string;
  windows?: {
    "5h"?: PrismWindowSnap;
    weekly?: PrismWindowSnap;
  };
}

/**
 * 从美化插件快照的分组描述中解析该账号实际可用的模型列表。
 */
export function extractModelsFromPrismGroups(groups: PrismGroupSnap[]): string[] {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const g of groups) {
    const desc = typeof g.description === "string" ? g.description : "";
    const match = desc.match(/Models within this group:\s*(.+)$/i);
    if (match && match[1]) {
      for (const raw of match[1].split(",")) {
        const name = raw.trim();
        if (name && !seen.has(name.toLowerCase())) {
          seen.add(name.toLowerCase());
          models.push(name);
        }
      }
    }
  }
  return models;
}

/**
 * 若账号仅能使用 1~2 个受限模型，不能使用完整模型池，则自动判定为优惠账号。
 */
export function isPromoByAvailableModels(models: string[]): boolean {
  return models.length > 0 && models.length <= 2;
}

interface PrismUserTierSnap {
  id?: string;
  name?: string;
  preferredName?: string;
}

interface PrismPlanInfoSnap {
  planName?: string;
  teamsTier?: string;
}

interface PrismAccountSnap {
  accountKey?: string;
  email?: string;
  displayName?: string;
  userTier?: PrismUserTierSnap | null;
  planInfo?: PrismPlanInfoSnap | null;
  modelLabels?: string[];
  updatedAt?: string;
  groups?: PrismGroupSnap[];
}

export interface AccountClassification {
  plan: PlanTier;
  tierBadgeNote: string;
  channelGuess: string;
  detectReasons: string[];
  models: string[];
  userTierId?: string;
}

/**
 * 综合官方订阅字段（userTier / planInfo）、双窗口可用性与模型白名单指纹，
 * 精细识别账号真实档位与来源性质。
 */
export function classifyAccountFromSnap(entry: PrismAccountSnap): AccountClassification {
  const groups = Array.isArray(entry.groups) ? entry.groups : [];
  const groupModels = extractModelsFromPrismGroups(groups);
  const labelModels = Array.isArray(entry.modelLabels)
    ? entry.modelLabels.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  // cascadeModelConfigData.clientModelConfigs 常包含未解锁的「Paid Pro」引导展示模型；
  // 只要配额组 description 已给出真实开放池模型，必须严格以其为准，避免优惠受限号被误判为正式 Pro。
  const rawModels = groupModels.length > 0 ? groupModels : labelModels;
  const models: string[] = [];
  const seen = new Set<string>();
  for (const rm of rawModels) {
    // 去掉推理等级后缀（含 XHigh）以避免同一模型重复计数
    const baseName = rm.replace(/\s*\((?:low|medium|high|xhigh|fast|thinking|max)\)$/i, "").trim();
    if (baseName && !seen.has(baseName.toLowerCase())) {
      seen.add(baseName.toLowerCase());
      models.push(baseName);
    }
  }

  const has5h = groups.some((g) => g.windows?.["5h"]?.available === true);
  const hasWeekly = groups.some((g) => g.windows?.weekly?.available === true);
  const hasClaudeGroup = groups.some((g) => classifyPrismGroup(g) === "claude_gpt");

  const lowerModels = models.map((m) => m.toLowerCase());
  const hasNeon = lowerModels.some((m) => m.includes("neon"));
  const hasCarbon = lowerModels.some((m) => m.includes("carbon"));
  const hasClaudeModel = lowerModels.some(
    (m) => m.includes("claude") || m.includes("opus") || m.includes("sonnet"),
  );
  // 若已采样到配额组列表，第三方池是否解锁以是否存在 claude_gpt 配额组为准
  const hasClaude = groups.length > 0 ? hasClaudeGroup : hasClaudeModel;

  const userTierId = (entry.userTier?.id || "").trim();
  const userTierName = (entry.userTier?.name || entry.userTier?.preferredName || "").trim();
  const planName = (entry.planInfo?.planName || "").trim();
  const teamsTier = (entry.planInfo?.teamsTier || "").trim();
  const combinedOfficial = `${userTierId} ${userTierName} ${planName}`.toLowerCase();

  const reasons: string[] = [];
  if (has5h && hasWeekly) {
    reasons.push("窗口机制：支持 5 小时滚动窗口 + 7 天周额度");
  } else if (hasWeekly) {
    reasons.push("窗口机制：仅 7 天周额度（无 5 小时滚动刷新窗口）");
  } else {
    reasons.push("窗口机制：暂无完整窗口采样");
  }

  if (models.length > 0) {
    const preview = models.slice(0, 4).join("、") + (models.length > 4 ? ` 等 ${models.length} 个` : "");
    reasons.push(`可用模型（${models.length} 个）：${preview}`);
  } else {
    reasons.push("可用模型：暂未从快照解析到具体模型列表");
  }

  reasons.push(hasClaude ? "第三方池：已解锁 Claude / GPT 配额组" : "第三方池：未开放 Claude / GPT 配额组");

  if (userTierId || planName || teamsTier) {
    const parts = [
      userTierId ? `userTier=${userTierId}` : "",
      planName ? `plan=${planName}` : "",
      teamsTier ? `teams=${teamsTier}` : "",
    ].filter(Boolean);
    reasons.push(`官方字段：${parts.join(" · ")}`);
  } else {
    reasons.push("官方字段：当前代理通道未透传账单字段，已采用窗口 + 模型指纹识别");
  }

  let plan: PlanTier = "pro";
  let tierBadgeNote = "Pro";
  let channelGuess = "常规订阅账号";

  const isTeam =
    /enterprise|business/i.test(`${teamsTier} ${planName}`) ||
    (/team/i.test(teamsTier) && !/^TEAMS_TIER_(PRO|FREE|PLUS|ULTRA|UNSPECIFIED|NONE)$/i.test(teamsTier));

  if (isTeam) {
    plan = combinedOfficial.includes("ultra") ? "ultra" : "pro";
    tierBadgeNote = "团队/企业";
    channelGuess = "企业 / 团队组织账号（Google Cloud / Gemini Enterprise）";
  } else if (combinedOfficial.includes("ultra")) {
    plan = "ultra";
    tierBadgeNote = "Ultra 旗舰";
    channelGuess = "官网直购 Google AI Ultra（高倍率池 + 全模型旗舰）";
  } else if (!has5h && hasWeekly) {
    if (combinedOfficial.includes("plus")) {
      plan = "plus";
      tierBadgeNote = "AI Plus 周限";
      channelGuess = "Google AI Plus 订阅（在 Antigravity 内按周刷新，与免费同速）";
    } else {
      plan = "free";
      tierBadgeNote = "免费周限";
      channelGuess = "Google 免费个人账号（无 5h 滚动窗口，仅周重置）";
    }
  } else if (
    (models.length > 0 && models.length <= 2 && !hasClaude) ||
    (combinedOfficial.includes("trial") && !hasNeon && !hasClaude)
  ) {
    plan = "promo";
    tierBadgeNote = "优惠/试用受限";
    channelGuess =
      "疑似合作优惠或免费试用号（特征吻合 Jio 活动号 / Pro Trial：有 5h 窗，但锁定仅用 1~2 个基础模型）";
  } else if (models.length >= 3 || hasNeon || hasCarbon || hasClaude || combinedOfficial.includes("pro")) {
    plan = "pro";
    if (hasCarbon && hasClaude) {
      tierBadgeNote = "全模型权限";
      channelGuess = combinedOfficial.includes("pro")
        ? "官网直购 Google AI Pro 或付费学生折扣版（官方已确认 Pro 档位，解锁全模型）"
        : "完整付费权限（含 Carbon 与 Claude 5.5；可能为直购 Pro 高权限池或 Ultra，若属 Ultra 可手动改档）";
    } else {
      tierBadgeNote = "正式付费 Pro";
      channelGuess = "官网直购 Google AI Pro 或付费学生折扣版（完整中高级模型池）";
    }
  } else if (combinedOfficial.includes("plus")) {
    plan = "plus";
    tierBadgeNote = "AI Plus";
    channelGuess = "Google AI Plus 订阅";
  } else if (combinedOfficial.includes("free")) {
    plan = "free";
    tierBadgeNote = "免费号";
    channelGuess = "Google 免费个人账号";
  }

  reasons.push(
    "渠道边界：Google 下发协议不含具体购买商（Jio/学生/第三方），具体来源可在编辑窗手工标注",
  );

  return {
    plan,
    tierBadgeNote,
    channelGuess,
    detectReasons: reasons,
    models,
    userTierId: userTierId || undefined,
  };
}

interface PrismSnapshotFile {
  currentAccountKey?: string;
  updatedAt?: string;
  accounts?: Record<string, PrismAccountSnap>;
}

/** 掩码邮箱前缀显示，兼顾直观识别与隐私保护 */
function maskEmailLabel(email: string, displayName: string): string {
  if (!email) return displayName || "已联动美化插件";
  return email;
}

function defaultAccountNameFromSnap(snap: PrismAccountSnap, fallbackIdx: number): string {
  if (snap.email && snap.email.includes("@")) {
    return snap.email.split("@")[0];
  }
  if (snap.displayName) return snap.displayName;
  return `谷歌账号 ${fallbackIdx}`;
}

function classifyPrismGroup(group: PrismGroupSnap): ModelGroupKey {
  const text = `${group.id || ""} ${group.name || ""}`.toLowerCase();
  if (
    text.includes("claude") ||
    text.includes("gpt") ||
    text.includes("anthropic") ||
    text.includes("openai") ||
    text.includes("opus") ||
    text.includes("sonnet")
  ) {
    return "claude_gpt";
  }
  return "gemini";
}

function applyPrismWindow(
  target: QuotaWindow,
  snapWin: PrismWindowSnap | undefined,
  syncedAtIso: string,
  isNewSample: boolean,
): boolean {
  if (!snapWin || snapWin.available !== true || typeof snapWin.remaining !== "number") {
    return false;
  }
  const pct = Math.max(0, Math.min(100, Math.round(snapWin.remaining * 100)));
  const resetAt = typeof snapWin.resetAt === "string" && snapWin.resetAt ? snapWin.resetAt : null;
  const changed =
    target.remainingPct !== pct ||
    target.resetAt !== resetAt ||
    target.lastCalibratedAt !== syncedAtIso;

  target.remainingPct = pct;
  target.resetAt = resetAt;
  target.lastCalibratedAt = syncedAtIso;
  if (isNewSample) {
    target.callsSinceCalibration = 0;
    target.sessionsSinceCalibration = 0;
  }
  return changed;
}

/**
 * 读取 obsidian-prism 落盘的 prism_snapshot.json，自动同步所有已记录账号的
 * 真实 5h / 周剩余配额与重置时间，并在用户切号时自动更新活跃归属账号。
 */
export function syncFromPrismSnapshot(state: QuotaBoardState, explicitDir?: string): boolean {
  const snapPath = resolvePrismSnapshotPath(explicitDir);
  if (!fs.existsSync(snapPath)) return false;

  let snap: PrismSnapshotFile;
  try {
    snap = JSON.parse(fs.readFileSync(snapPath, "utf-8")) as PrismSnapshotFile;
  } catch {
    return false;
  }
  if (!snap || !snap.accounts || typeof snap.accounts !== "object") {
    return false;
  }

  let changed = false;
  const accountKeyToId = new Map<string, string>();

  // 若已有绑定邮箱或正式指纹的账号，自动清理早期因切号瞬间未拿到邮箱而生成的匿名 local 幽灵账号
  const hasRealAccount = state.accounts.some(
    (a) => Boolean(a.email) || (Boolean(a.prismIdentity) && a.prismIdentity !== "local"),
  );
  if (hasRealAccount) {
    const beforeLen = state.accounts.length;
    state.accounts = state.accounts.filter((a) => !(a.prismIdentity === "local" && !a.email));
    if (state.accounts.length !== beforeLen) {
      if (!state.accounts.some((a) => a.id === state.activeAccountId) && state.accounts[0]) {
        state.activeAccountId = state.accounts[0].id;
      }
      changed = true;
    }
  }

  for (const [key, entry] of Object.entries(snap.accounts)) {
    if (!entry || typeof entry !== "object") continue;
    const accountKey = entry.accountKey || key;
    const email = (entry.email || "").trim();
    const displayName = (entry.displayName || "").trim();
    // 切号或鉴权刷新瞬间 GetUserStatus 可能短暂未返回 email，导致美化插件退化为 accountKey="local"；
    // 跳过无邮箱的匿名 local 快照，防止把当前已登录账号额外复制成一个「谷歌账号 N」。
    if ((accountKey === "local" || key === "local") && !email) {
      continue;
    }
    const entryUpdatedAt = entry.updatedAt || snap.updatedAt || new Date().toISOString();

    let acc = state.accounts.find(
      (a) =>
        (a.prismIdentity && a.prismIdentity === accountKey) ||
        (email &&
          ((a.email && a.email.toLowerCase() === email.toLowerCase()) ||
            a.name.toLowerCase() === email.toLowerCase() ||
            a.label.toLowerCase() === email.toLowerCase())),
    );

    if (!acc) {
      // 若仅有一个尚未绑定过真实账号的默认占位账号 acc-1，就地升级绑定
      const placeholder = state.accounts.find(
        (a) =>
          a.id === "acc-1" &&
          !a.prismIdentity &&
          !a.email &&
          a.name === "谷歌主号 1",
      );
      if (placeholder) {
        acc = placeholder;
        acc.name = defaultAccountNameFromSnap(entry, 1);
        acc.label = maskEmailLabel(email, displayName);
        acc.notes = "";
        changed = true;
      } else {
        acc = createAccountRecord({
          name: defaultAccountNameFromSnap(entry, state.accounts.length + 1),
          label: maskEmailLabel(email, displayName),
          plan: "pro",
          notes: "",
        });
        state.accounts.push(acc);
        changed = true;
      }
    }

    if (acc.notes === "自动识别自美化插件" || acc.notes === "主力开发账号") {
      acc.notes = "";
      changed = true;
    }

    if (acc.prismIdentity !== accountKey) {
      acc.prismIdentity = accountKey;
      changed = true;
    }
    if (email && acc.email !== email) {
      acc.email = email;
      if (!acc.label || acc.label === "可在看板中重命名并添加其余账号") {
        acc.label = maskEmailLabel(email, displayName);
      }
      changed = true;
    }
    accountKeyToId.set(accountKey, acc.id);

    // 无论是否为新时间戳样本，均做一次精细指纹识别与可用模型更新
    if (Array.isArray(entry.groups) && entry.groups.length > 0) {
      const cls = classifyAccountFromSnap(entry);
      if (cls.models.length > 0) {
        const prevModels = acc.availableModels || [];
        if (
          prevModels.length !== cls.models.length ||
          prevModels.some((m, idx) => m !== cls.models[idx])
        ) {
          acc.availableModels = cls.models;
          changed = true;
        }
      }
      if (acc.channelGuess !== cls.channelGuess) {
        acc.channelGuess = cls.channelGuess;
        changed = true;
      }
      if (acc.tierBadgeNote !== cls.tierBadgeNote) {
        acc.tierBadgeNote = cls.tierBadgeNote;
        changed = true;
      }
      if (cls.userTierId && acc.prismUserTierId !== cls.userTierId) {
        acc.prismUserTierId = cls.userTierId;
        changed = true;
      }
      const prevReasons = acc.detectReasons || [];
      if (
        prevReasons.length !== cls.detectReasons.length ||
        prevReasons.some((r, idx) => r !== cls.detectReasons[idx])
      ) {
        acc.detectReasons = cls.detectReasons;
        changed = true;
      }
      if (!acc.planManualOverride && acc.plan !== cls.plan) {
        acc.plan = cls.plan;
        changed = true;
      }
    }

    const isNewSample = !acc.lastPrismSyncAt || entryUpdatedAt > acc.lastPrismSyncAt;
    if (isNewSample && Array.isArray(entry.groups) && entry.groups.length > 0) {
      // 防御 Antigravity 刚升级/启动时降级返回全 0 且无 resetAt/weekly 的残缺数据覆盖已有有效水位
      const hasAnyUsefulWindow = entry.groups.some((g) => {
        const w5 = g.windows?.["5h"];
        const ww = g.windows?.weekly;
        const w5Useful = w5?.available && (Boolean(w5.resetAt) || (typeof w5.remaining === "number" && w5.remaining > 0));
        const wwUseful = ww?.available && (Boolean(ww.resetAt) || (typeof ww.remaining === "number" && ww.remaining > 0));
        return Boolean(w5Useful || wwUseful);
      });
      if (!hasAnyUsefulWindow) {
        acc.lastPrismSyncAt = entryUpdatedAt;
        continue;
      }

      // 若同一模型组存在多个子池，取最保守（剩余最低）的水位以免高估可用额度
      const merged: Partial<Record<ModelGroupKey, { five?: PrismWindowSnap; week?: PrismWindowSnap }>> = {};
      for (const g of entry.groups) {
        const gk = classifyPrismGroup(g);
        const cur = merged[gk] || {};
        const w5 = g.windows?.["5h"];
        const ww = g.windows?.weekly;
        if (w5?.available && typeof w5.remaining === "number") {
          if (!cur.five || typeof cur.five.remaining !== "number" || w5.remaining < cur.five.remaining) {
            cur.five = w5;
          }
        }
        if (ww?.available && typeof ww.remaining === "number") {
          if (!cur.week || typeof cur.week.remaining !== "number" || ww.remaining < cur.week.remaining) {
            cur.week = ww;
          }
        }
        merged[gk] = cur;
      }

      let hasAny5h = false;
      for (const gk of ["gemini", "claude_gpt"] as ModelGroupKey[]) {
        const m = merged[gk];
        if (!m) continue;
        if (m.five?.available) hasAny5h = true;
        if (applyPrismWindow(acc.groups[gk].fiveHour, m.five, entryUpdatedAt, isNewSample)) {
          changed = true;
        }
        if (applyPrismWindow(acc.groups[gk].weekly, m.week, entryUpdatedAt, isNewSample)) {
          changed = true;
        }
      }

      const detectedModels = extractModelsFromPrismGroups(entry.groups);
      if (
        !acc.planManualOverride &&
        hasAny5h &&
        !isPromoByAvailableModels(detectedModels) &&
        (acc.plan === "free" || acc.plan === "plus")
      ) {
        acc.plan = "pro";
        changed = true;
      }
      acc.lastPrismSyncAt = entryUpdatedAt;
      acc.updatedAt = entryUpdatedAt;
      state.lastPrismSyncAt = entryUpdatedAt;
      changed = true;
    }
  }

  // 根据当前登录的账号指纹自动切换活跃账号
  if (snap.currentAccountKey) {
    const activeTargetId = accountKeyToId.get(snap.currentAccountKey);
    if (activeTargetId && state.activeAccountId !== activeTargetId) {
      const targetAcc = state.accounts.find((a) => a.id === activeTargetId);
      state.activeAccountId = activeTargetId;
      if (targetAcc) {
        pushEvent(state, {
          timestamp: new Date().toISOString(),
          accountId: targetAcc.id,
          accountName: targetAcc.name,
          eventType: "switch",
          modelName: "-",
          groupKey: "gemini",
          workspace: "美化插件联动",
          callsDelta: 0,
          summary: `检测到已切换登录账号为 ${targetAcc.name}，已自动校准额度并切换归属`,
        });
      }
      changed = true;
    }
  }

  return changed;
}

function createEmptyWindow(): QuotaWindow {
  return {
    remainingPct: null,
    resetAt: null,
    lastCalibratedAt: null,
    callsSinceCalibration: 0,
    sessionsSinceCalibration: 0,
  };
}

export function createAccountRecord(params: {
  id?: string;
  name: string;
  label?: string;
  plan?: PlanTier;
  notes?: string;
}): AccountRecord {
  const now = new Date().toISOString();
  const id =
    params.id ||
    `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name: params.name.trim(),
    label: (params.label || "").trim(),
    plan: params.plan || "pro",
    enabled: true,
    notes: (params.notes || "").trim(),
    groups: {
      gemini: {
        fiveHour: createEmptyWindow(),
        weekly: createEmptyWindow(),
      },
      claude_gpt: {
        fiveHour: createEmptyWindow(),
        weekly: createEmptyWindow(),
      },
    },
    stats: {
      totalCalls: 0,
      totalSessions: 0,
      lastActiveAt: null,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function createDefaultState(): QuotaBoardState {
  const first = createAccountRecord({
    id: "acc-1",
    name: "谷歌主号 1",
    label: "可在看板中重命名并添加其余账号",
    plan: "pro",
    notes: "主力开发账号",
  });
  return {
    version: 1,
    activeAccountId: first.id,
    enableCooldownAlert: true,
    hideSidebarArchive: true,
    accounts: [first],
    events: [],
    sessionTrackers: {},
  };
}

/** 判断套餐是否拥有 5 小时滚动刷新窗口 */
export function hasFiveHourWindow(plan: PlanTier): boolean {
  return plan === "pro" || plan === "ultra" || plan === "promo";
}

/** 将原始模型名归类到 Gemini 或 Claude/GPT 配额组 */
export function classifyModelGroup(modelName?: string): ModelGroupKey {
  const lower = (modelName || "").toLowerCase();
  if (lower.includes("claude") || lower.includes("gpt") || lower.includes("opus") || lower.includes("sonnet")) {
    return "claude_gpt";
  }
  return "gemini";
}

/**
 * 归一化窗口状态：若当前时间已超过 resetAt，则说明该窗口已刷新，
 * 自动清理过期的低水位标记，返回计算后的实时视图数据与线性消耗续航预测。
 */
export function evaluateWindow(
  win: QuotaWindow,
  nowMs: number = Date.now(),
  windowKind: "5h" | "weekly" = "5h",
): {
  effectivePct: number | null;
  resetAt: string | null;
  remainingMs: number;
  isExpiredRefresh: boolean;
  isExhausted: boolean;
  callsSinceCalibration: number;
  sessionsSinceCalibration: number;
  lastCalibratedAt: string | null;
  burnRatePctPerHour: number | null;
  etaExhaustMs: number | null;
  willExhaustBeforeReset: boolean;
} {
  const resetMs = win.resetAt ? Date.parse(win.resetAt) : Number.NaN;
  const hasValidReset = Number.isFinite(resetMs);

  if (hasValidReset && nowMs >= resetMs) {
    // 窗口已到达重置点，说明配额已刷新回满血（除非尚未恢复过）
    return {
      effectivePct: 100,
      resetAt: null,
      remainingMs: 0,
      isExpiredRefresh: true,
      isExhausted: false,
      callsSinceCalibration: 0,
      sessionsSinceCalibration: 0,
      lastCalibratedAt: win.lastCalibratedAt,
      burnRatePctPerHour: null,
      etaExhaustMs: null,
      willExhaustBeforeReset: false,
    };
  }

  const remainingMs = hasValidReset ? Math.max(0, resetMs - nowMs) : 0;
  const isExhausted = win.remainingPct !== null && win.remainingPct <= 0;

  let burnRatePctPerHour: number | null = null;
  let etaExhaustMs: number | null = null;
  let willExhaustBeforeReset = false;

  const totalWindowMs = windowKind === "weekly" ? SEVEN_DAYS_MS : FIVE_HOURS_MS;
  if (
    hasValidReset &&
    remainingMs > 0 &&
    win.remainingPct !== null &&
    win.remainingPct > 0 &&
    win.remainingPct < 100
  ) {
    const elapsedMs = Math.max(0, totalWindowMs - remainingMs);
    const usedPct = 100 - win.remainingPct;
    // 至少开窗 5 分钟后再计算速率，防止刚开窗前几分钟小波动放大成误报
    if (elapsedMs >= 5 * 60 * 1000 && usedPct > 0) {
      const rate = usedPct / (elapsedMs / 3600000);
      if (Number.isFinite(rate) && rate > 0.01) {
        burnRatePctPerHour = Math.round(rate * 10) / 10;
        etaExhaustMs = Math.round((win.remainingPct / rate) * 3600000);
        willExhaustBeforeReset = etaExhaustMs < remainingMs * 0.9;
      }
    }
  }

  return {
    effectivePct: win.remainingPct,
    resetAt: win.resetAt,
    remainingMs,
    isExpiredRefresh: false,
    isExhausted,
    callsSinceCalibration: win.callsSinceCalibration,
    sessionsSinceCalibration: win.sessionsSinceCalibration,
    lastCalibratedAt: win.lastCalibratedAt,
    burnRatePctPerHour,
    etaExhaustMs,
    willExhaustBeforeReset,
  };
}

/**
 * 在写入前对已过期的重置窗口进行自动归档刷新，保持持久化数据整洁。
 */
export function refreshExpiredWindows(state: QuotaBoardState, nowMs: number = Date.now()): boolean {
  let changed = false;
  for (const acc of state.accounts) {
    for (const groupKey of ["gemini", "claude_gpt"] as ModelGroupKey[]) {
      const group = acc.groups[groupKey];
      for (const winKey of ["fiveHour", "weekly"] as const) {
        const win = group[winKey];
        if (!win.resetAt) continue;
        const resetMs = Date.parse(win.resetAt);
        if (Number.isFinite(resetMs) && nowMs >= resetMs) {
          win.remainingPct = 100;
          win.resetAt = null;
          win.callsSinceCalibration = 0;
          win.sessionsSinceCalibration = 0;
          changed = true;
        }
      }
    }
  }
  return changed;
}

/** 安全读取状态文件；不存在或损坏时兜底返回默认结构 */
export function loadState(explicitDir?: string): QuotaBoardState {
  const statePath = resolveStatePath(explicitDir);
  try {
    if (!fs.existsSync(statePath)) {
      const initial = createDefaultState();
      syncFromPrismSnapshot(initial, explicitDir);
      saveState(initial, explicitDir);
      return initial;
    }
    const raw = fs.readFileSync(statePath, "utf-8");
    const parsed = JSON.parse(raw) as Partial<QuotaBoardState>;
    const fallback = createDefaultState();
    const state: QuotaBoardState = {
      version: typeof parsed.version === "number" ? parsed.version : 1,
      activeAccountId:
        typeof parsed.activeAccountId === "string" && parsed.activeAccountId
          ? parsed.activeAccountId
          : fallback.activeAccountId,
      enableCooldownAlert:
        typeof parsed.enableCooldownAlert === "boolean" ? parsed.enableCooldownAlert : true,
      hideSidebarArchive:
        typeof parsed.hideSidebarArchive === "boolean" ? parsed.hideSidebarArchive : true,
      lastPrismSyncAt:
        typeof parsed.lastPrismSyncAt === "string" ? parsed.lastPrismSyncAt : undefined,
      accounts: Array.isArray(parsed.accounts) && parsed.accounts.length > 0 ? parsed.accounts : fallback.accounts,
      events: Array.isArray(parsed.events) ? parsed.events : [],
      sessionTrackers:
        parsed.sessionTrackers && typeof parsed.sessionTrackers === "object"
          ? parsed.sessionTrackers
          : {},
    };
    if (!state.accounts.some((a) => a.id === state.activeAccountId)) {
      state.activeAccountId = state.accounts[0].id;
    }
    const synced = syncFromPrismSnapshot(state, explicitDir);
    const expiredRefreshed = refreshExpiredWindows(state);
    if (synced || expiredRefreshed) {
      saveState(state, explicitDir);
    }
    return state;
  } catch {
    const initial = createDefaultState();
    return initial;
  }
}

/** 原子写入状态文件，避免并发读写截断以及 Windows 安全中心边车锁问题 */
export function saveState(state: QuotaBoardState, explicitDir?: string): void {
  const statePath = resolveStatePath(explicitDir);
  // 限制事件与会话追踪表体积
  if (state.events.length > MAX_EVENTS) {
    state.events = state.events.slice(0, MAX_EVENTS);
  }
  const trackerEntries = Object.entries(state.sessionTrackers);
  if (trackerEntries.length > MAX_SESSION_TRACKERS) {
    trackerEntries.sort((a, b) => Date.parse(b[1].lastSeenAt) - Date.parse(a[1].lastSeenAt));
    state.sessionTrackers = Object.fromEntries(trackerEntries.slice(0, MAX_SESSION_TRACKERS));
  }

  const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmpPath, statePath);
}

/** 追加一条活动流水到队列头部 */
export function pushEvent(
  state: QuotaBoardState,
  event: Omit<ActivityEvent, "id">,
): void {
  state.events.unshift({
    id: `evt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    ...event,
  });
  if (state.events.length > MAX_EVENTS) {
    state.events = state.events.slice(0, MAX_EVENTS);
  }
}

/** 根据活动触发自动计时：若对应窗口尚无重置时间戳，自动按 5h / 7d 开启倒计时 */
export function touchAccountActivity(params: {
  state: QuotaBoardState;
  accountId: string;
  groupKey: ModelGroupKey;
  callsDelta: number;
  isNewSession: boolean;
  nowMs?: number;
}): AccountRecord | null {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const acc = params.state.accounts.find((a) => a.id === params.accountId);
  if (!acc) return null;

  refreshExpiredWindows(params.state, nowMs);

  const group = acc.groups[params.groupKey];
  if (hasFiveHourWindow(acc.plan)) {
    if (!group.fiveHour.resetAt) {
      group.fiveHour.resetAt = new Date(nowMs + FIVE_HOURS_MS).toISOString();
      if (group.fiveHour.remainingPct === null) {
        group.fiveHour.remainingPct = 100;
      }
    }
    group.fiveHour.callsSinceCalibration += params.callsDelta;
    if (params.isNewSession) {
      group.fiveHour.sessionsSinceCalibration += 1;
    }
  }

  if (!group.weekly.resetAt) {
    group.weekly.resetAt = new Date(nowMs + SEVEN_DAYS_MS).toISOString();
    if (group.weekly.remainingPct === null) {
      group.weekly.remainingPct = 100;
    }
  }
  group.weekly.callsSinceCalibration += params.callsDelta;
  if (params.isNewSession) {
    group.weekly.sessionsSinceCalibration += 1;
  }

  acc.stats.totalCalls += params.callsDelta;
  if (params.isNewSession) {
    acc.stats.totalSessions += 1;
  }
  acc.stats.lastActiveAt = nowIso;
  acc.updatedAt = nowIso;
  return acc;
}

/** 格式化剩余毫秒为可读中文倒计时 */
export function formatDurationZh(ms: number): string {
  if (ms <= 0) return "已刷新";
  const totalMinutes = Math.floor(ms / 60000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return `${days}天${hours}小时`;
  if (hours > 0) return `${hours}小时${mins}分`;
  return `${Math.max(1, mins)}分钟`;
}

export interface AccountRecommendation {
  accountId: string;
  accountName: string;
  plan: PlanTier;
  status: "ready" | "cooldown_5h" | "weekly_exhausted" | "disabled";
  score: number;
  reason: string;
  fiveHourPct: number | null;
  fiveHourResetInMs: number;
  weeklyPct: number | null;
  weeklyResetInMs: number;
}

/**
 * 为指定模型组评估并排序所有账号，给出明确的任务分配建议。
 */
export function recommendAccounts(
  state: QuotaBoardState,
  groupKey: ModelGroupKey = "gemini",
  nowMs: number = Date.now(),
): AccountRecommendation[] {
  const results: AccountRecommendation[] = [];

  for (const acc of state.accounts) {
    const group = acc.groups[groupKey];
    const five = evaluateWindow(group.fiveHour, nowMs, "5h");
    const week = evaluateWindow(group.weekly, nowMs, "weekly");
    const supports5h = hasFiveHourWindow(acc.plan);

    if (!acc.enabled) {
      results.push({
        accountId: acc.id,
        accountName: acc.name,
        plan: acc.plan,
        status: "disabled",
        score: -1000,
        reason: "账号已停用",
        fiveHourPct: five.effectivePct,
        fiveHourResetInMs: five.remainingMs,
        weeklyPct: week.effectivePct,
        weeklyResetInMs: week.remainingMs,
      });
      continue;
    }

    if (week.isExhausted) {
      results.push({
        accountId: acc.id,
        accountName: acc.name,
        plan: acc.plan,
        status: "weekly_exhausted",
        score: -500 + (week.remainingMs > 0 ? -week.remainingMs / 1e9 : 0),
        reason: `周额度已用尽（预计 ${formatDurationZh(week.remainingMs)} 后刷新）`,
        fiveHourPct: five.effectivePct,
        fiveHourResetInMs: five.remainingMs,
        weeklyPct: week.effectivePct,
        weeklyResetInMs: week.remainingMs,
      });
      continue;
    }

    if (supports5h && five.isExhausted) {
      const waitMsg = five.remainingMs > 0 ? `${formatDurationZh(five.remainingMs)} 后刷新` : "等待刷新时间同步";
      results.push({
        accountId: acc.id,
        accountName: acc.name,
        plan: acc.plan,
        status: "cooldown_5h",
        score: -100 - five.remainingMs / 1e7,
        reason: `5小时窗口冷却中（${waitMsg}）`,
        fiveHourPct: five.effectivePct,
        fiveHourResetInMs: five.remainingMs,
        weeklyPct: week.effectivePct,
        weeklyResetInMs: week.remainingMs,
      });
      continue;
    }

    const weekPct = week.effectivePct ?? 85; // 未录入时按中性偏高估分，但低于明确满血录入
    const fivePct = supports5h ? (five.effectivePct ?? 85) : weekPct;

    // 评分策略：优先保护周额度极低(<15%)的号；当多号都有可用额度时，
    // 若某个号已经激活了 5h 窗口且剩余 > 20%，略微加分（尽快用掉避免重置浪费）。
    let score = weekPct * 0.55 + fivePct * 0.45;
    if (acc.plan === "ultra") score += 6;
    if (supports5h && five.resetAt && fivePct >= 20) {
      // 距离刷新越近（说明窗口快过期了），在不缺周额度的情况下越优先用掉
      const urgencyBonus = Math.max(0, 1 - five.remainingMs / FIVE_HOURS_MS) * 12;
      score += urgencyBonus;
    }
    if (weekPct < 20) {
      score -= 15;
    }
    if (supports5h && five.willExhaustBeforeReset && fivePct < 60) {
      // 按当前燃速撑不到 5h 刷新，略作降权以便把新长任务导流给余量充裕号
      score -= 6;
    }
    if (week.willExhaustBeforeReset && weekPct < 50) {
      score -= 8;
    }

    const parts: string[] = [];
    if (supports5h) {
      const pctText = five.effectivePct !== null ? `${five.effectivePct}%` : "未校准";
      const resetText = five.resetAt ? `${formatDurationZh(five.remainingMs)}后刷新` : "待激活(满血)";
      const etaNote =
        five.willExhaustBeforeReset && five.etaExhaustMs !== null
          ? `·预计${formatDurationZh(five.etaExhaustMs)}耗尽`
          : "";
      parts.push(`5h: ${pctText}（${resetText}${etaNote}）`);
    }
    const weekPctText = week.effectivePct !== null ? `${week.effectivePct}%` : "未校准";
    const weekResetText = week.resetAt ? `${formatDurationZh(week.remainingMs)}后重置` : "未计时";
    parts.push(`周: ${weekPctText}（${weekResetText}）`);

    results.push({
      accountId: acc.id,
      accountName: acc.name,
      plan: acc.plan,
      status: "ready",
      score: Math.round(score * 10) / 10,
      reason: parts.join(" · "),
      fiveHourPct: five.effectivePct,
      fiveHourResetInMs: five.remainingMs,
      weeklyPct: week.effectivePct,
      weeklyResetInMs: week.remainingMs,
    });
  }

  results.sort((a, b) => b.score - a.score);
  return results;
}
