import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type PlanTier = "ultra" | "pro" | "plus" | "promo" | "free";
type AccountChannel =
  | "auto"
  | "official_paid"
  | "jio_promo"
  | "student"
  | "family"
  | "enterprise"
  | "trial_free"
  | "other";
type ModelGroupKey = "gemini" | "claude_gpt";
type BridgeStatus = "connected" | "waiting_snapshot" | "patch_missing" | "prism_not_found";
type ArchivePatchStatus = "patched" | "patch_missing" | "asar_not_found";

interface EvaluatedWindow {
  effectivePct: number | null;
  resetAt: string | null;
  remainingMs: number;
  isExpiredRefresh: boolean;
  isExhausted: boolean;
  burnRatePctPerHour?: number | null;
  etaExhaustMs?: number | null;
  willExhaustBeforeReset?: boolean;
}

interface TodayTokenSummary {
  totalTokens: number;
  effectiveTokens: number;
  sessions: number;
}

interface AccountView {
  id: string;
  name: string;
  label: string;
  email?: string;
  lastPrismSyncAt?: string | null;
  plan: PlanTier;
  channel?: AccountChannel;
  channelGuess?: string;
  tierBadgeNote?: string;
  detectReasons?: string[];
  prismUserTierId?: string;
  availableModels?: string[];
  planManualOverride?: boolean;
  enabled: boolean;
  notes: string;
  supports5h: boolean;
  isActive: boolean;
  todayUsage?: TodayTokenSummary;
  groups: Record<
    ModelGroupKey,
    {
      fiveHour: EvaluatedWindow;
      weekly: EvaluatedWindow;
    }
  >;
}

interface RecommendationItem {
  accountId: string;
  accountName: string;
  plan: PlanTier;
  status: "ready" | "cooldown_5h" | "weekly_exhausted" | "disabled";
  score: number;
  reason: string;
}

interface BoardPayload {
  generatedAt: string;
  activeAccountId: string;
  bridgeStatus?: BridgeStatus;
  bridgeRepairMessage?: string;
  archivePatchStatus?: ArchivePatchStatus;
  archiveGuardMode?: "prism_live" | "asar";
  archivePendingAction?: "enable" | "disable" | null;
  archivePatchDir?: string;
  archiveRepairMessage?: string;
  lastPrismSyncAt?: string | null;
  accounts: AccountView[];
  recommendations: Record<ModelGroupKey, RecommendationItem[]>;
}

const app = new App({ name: "多账号额度监控", version: "1.0.0" }, {});

let currentPayload: BoardPayload | null = null;
let modalGroup: ModelGroupKey = "gemini";
let editingAccountId: string | null = null;
let showAccountModal = false;
let showArchiveModal = false;
let archiveToggleBusy = false;
let guideExpanded = false;
let sortMode: "default" | "recommended" = "default";
let onlyReady = false;
let statusMessage = "";
let statusIsError = false;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCountdown(
  resetAt: string | null,
  supportsWindow = true,
  mode: "5h" | "weekly" = "5h",
): { text: string; expired: boolean } {
  if (!supportsWindow) {
    return { text: "仅周限", expired: false };
  }
  if (!resetAt) {
    return { text: "满血待用", expired: false };
  }
  const diff = Date.parse(resetAt) - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) {
    return { text: "已到达刷新时间", expired: true };
  }
  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, "0");

  if (mode === "weekly" && days > 0) {
    return { text: `剩 ${days}天 ${hours}小时`, expired: false };
  }
  if (days > 0) {
    return { text: `剩 ${days}天 ${hours}小时`, expired: false };
  }
  return { text: `剩 ${pad(hours)}:${pad(mins)}:${pad(secs)}`, expired: false };
}

function formatTokens(n: number): string {
  if (!n || n <= 0) return "0";
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "尚未同步";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "尚未同步";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function formatResetClock(resetAt: string | null): string {
  if (!resetAt) return "";
  const d = new Date(resetAt);
  if (Number.isNaN(d.getTime()) || d.getTime() <= Date.now()) return "";
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `${hh}:${mm}刷新`;
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mo}-${dd} ${hh}:${mm}`;
}

function formatEtaShort(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return "";
  const totalMins = Math.max(1, Math.floor(ms / 60000));
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;
  if (days > 0) return `${days}天${hours}时`;
  if (hours > 0) return `${hours}时${mins}分`;
  return `${mins}分`;
}

function barColorClass(pct: number | null, expired: boolean): string {
  if (expired) return "bar-good";
  if (pct === null) return "bar-unknown";
  if (pct <= 15) return "bar-danger";
  if (pct <= 40) return "bar-warn";
  return "bar-good";
}

function planLabel(plan: PlanTier): string {
  const map: Record<PlanTier, string> = {
    ultra: "Ultra",
    pro: "Pro",
    plus: "Plus",
    promo: "优惠账号",
    free: "Free",
  };
  return map[plan] || plan;
}

function channelLabel(channel?: AccountChannel): string {
  const map: Record<AccountChannel, string> = {
    auto: "",
    official_paid: "官网直购",
    jio_promo: "Jio 合作",
    student: "学生优惠",
    family: "家庭组",
    enterprise: "企业/团队",
    trial_free: "试用/免费",
    other: "其他来源",
  };
  return channel ? map[channel] || "" : "";
}

function accountHasClaudeGpt(acc: AccountView): boolean {
  return (
    acc.groups.claude_gpt.fiveHour.effectivePct !== null ||
    acc.groups.claude_gpt.weekly.effectivePct !== null
  );
}

function modelGroupLabel(groupKey: ModelGroupKey): string {
  return groupKey === "claude_gpt" ? "Claude / GPT" : "Gemini";
}

function evaluateGroupStatus(
  acc: AccountView,
  groupKey: ModelGroupKey,
  rec: RecommendationItem | undefined,
): { text: string; toneClass: string } {
  if (!acc.enabled) {
    return { text: "已停用", toneClass: "" };
  }
  if (rec?.status === "weekly_exhausted") {
    return { text: "周额度耗尽", toneClass: "quota-group-state-danger" };
  }
  if (rec?.status === "cooldown_5h") {
    return { text: "5h 冷却", toneClass: "quota-group-state-warn" };
  }
  const group = acc.groups[groupKey];
  const fiveTimer = formatCountdown(group.fiveHour.resetAt, acc.supports5h, "5h");
  const weekTimer = formatCountdown(group.weekly.resetAt, true, "weekly");
  const fivePct = fiveTimer.expired ? 100 : group.fiveHour.effectivePct;
  const weekPct = weekTimer.expired ? 100 : group.weekly.effectivePct;
  const isLow5h = acc.supports5h && fivePct !== null && fivePct > 0 && fivePct <= 5;
  const isLowWeek = weekPct !== null && weekPct > 0 && weekPct <= 10;
  if (isLow5h || isLowWeek) {
    return { text: "即将耗尽", toneClass: "quota-group-state-warn" };
  }
  return { text: "可用", toneClass: "" };
}

function renderQuotaGroupBox(
  acc: AccountView,
  groupKey: ModelGroupKey,
  rec: RecommendationItem | undefined,
): string {
  const group = acc.groups[groupKey];
  const five = group.fiveHour;
  const week = group.weekly;

  const fiveTimer = formatCountdown(five.resetAt, acc.supports5h, "5h");
  const weekTimer = formatCountdown(week.resetAt, true, "weekly");

  const fiveDisplayPct = fiveTimer.expired ? 100 : five.effectivePct;
  const weekDisplayPct = weekTimer.expired ? 100 : week.effectivePct;
  const groupState = evaluateGroupStatus(acc, groupKey, rec);

  const tagClass = groupKey === "claude_gpt" ? "model-tag-claude" : "model-tag-gemini";
  const limitedModelHint =
    groupKey === "gemini" &&
    acc.plan === "promo" &&
    acc.availableModels &&
    acc.availableModels.length > 0
      ? `<span class="model-limit-hint" title="${escapeHtml(`可用模型：${acc.availableModels.join(", ")}`)}">仅 ${escapeHtml(acc.availableModels.join(" / "))}</span>`
      : "";

  const renderForecastHint = (w: EvaluatedWindow, expired: boolean): string => {
    if (expired || !w.resetAt || w.burnRatePctPerHour === null || w.burnRatePctPerHour === undefined) {
      return "";
    }
    if (w.willExhaustBeforeReset && typeof w.etaExhaustMs === "number") {
      const etaText = formatEtaShort(w.etaExhaustMs);
      return `<div class="quota-forecast-row"><span class="forecast-warn" title="按当前速率约 ${w.burnRatePctPerHour}%/h，可能在刷新前提前耗尽">⚡ 约${escapeHtml(etaText)}耗尽</span></div>`;
    }
    return `<div class="quota-forecast-row"><span class="forecast-ok" title="当前速率约 ${w.burnRatePctPerHour}%/h，预计可支撑到重置">✓ 可撑到刷新</span></div>`;
  };

  const fiveClock = acc.supports5h && !fiveTimer.expired ? formatResetClock(five.resetAt) : "";
  const weekClock = !weekTimer.expired ? formatResetClock(week.resetAt) : "";

  return `
    <div class="quota-group-box">
      <div class="quota-group-head">
        <div class="quota-group-title-wrap">
          <span class="model-tag ${tagClass}">${modelGroupLabel(groupKey)}</span>
          ${limitedModelHint}
        </div>
        <span class="quota-group-state ${groupState.toneClass}">${groupState.text}</span>
      </div>

      <div class="quota-row-item">
        <div class="quota-row-head">
          <span class="quota-label">5 小时窗口</span>
          <span class="quota-val">${
            !acc.supports5h
              ? "无"
              : fiveDisplayPct === null
                ? "未录入"
                : `${fiveDisplayPct}%`
          }</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${barColorClass(fiveDisplayPct, fiveTimer.expired)}" style="width: ${
            !acc.supports5h ? 0 : fiveDisplayPct ?? 0
          }%"></div>
        </div>
        <div class="quota-meta">
          <div class="quota-meta-top">
            <span class="countdown ${fiveTimer.expired ? "countdown-expired" : ""}" data-reset="${escapeHtml(five.resetAt || "")}" data-supports="${acc.supports5h ? "1" : "0"}" data-mode="5h">${escapeHtml(fiveTimer.text)}</span>
            ${fiveClock ? `<span class="reset-clock">${escapeHtml(fiveClock)}</span>` : ""}
          </div>
          ${renderForecastHint(five, fiveTimer.expired)}
        </div>
      </div>

      <div class="quota-row-item">
        <div class="quota-row-head">
          <span class="quota-label">7 天周额度</span>
          <span class="quota-val">${weekDisplayPct === null ? "未录入" : `${weekDisplayPct}%`}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${barColorClass(weekDisplayPct, weekTimer.expired)}" style="width: ${
            weekDisplayPct ?? 0
          }%"></div>
        </div>
        <div class="quota-meta">
          <div class="quota-meta-top">
            <span class="countdown ${weekTimer.expired ? "countdown-expired" : ""}" data-reset="${escapeHtml(week.resetAt || "")}" data-supports="1" data-mode="weekly">${escapeHtml(weekTimer.text)}</span>
            ${weekClock ? `<span class="reset-clock">${escapeHtml(weekClock)}</span>` : ""}
          </div>
          ${renderForecastHint(week, weekTimer.expired)}
        </div>
      </div>
    </div>`;
}

function renderBridgePill(payload: BoardPayload): string {
  const syncTime = formatTimeShort(payload.lastPrismSyncAt);
  switch (payload.bridgeStatus) {
    case "connected":
      return `<span class="status-pill status-pill-ok">自动同步中 · ${syncTime}</span>`;
    case "patch_missing":
      return `<span class="status-pill status-pill-warn">美化插件已更新，需重新同步桥接</span>`;
    case "waiting_snapshot":
      return `<span class="status-pill status-pill-warn">等待美化插件刷新一次数据</span>`;
    default:
      return `<span class="status-pill status-pill-warn">纯本地模式（未检测到美化插件）</span>`;
  }
}

/** 渲染左侧任务栏「归档防误触」可点击开关（点击弹出介绍与开启/关闭控制） */
function renderArchiveSwitch(payload: BoardPayload): string {
  if (payload.archivePatchStatus === "asar_not_found") {
    return "";
  }
  const isEnabled = payload.archivePatchStatus === "patched";
  const pending = payload.archivePendingAction;
  const pillClass = pending
    ? "switch-pill-pending"
    : isEnabled
      ? "switch-pill-on"
      : "";
  const text = pending
    ? `归档防误触：待${pending === "enable" ? "开启" : "关闭"}（重启生效）`
    : isEnabled
      ? "归档防误触：开"
      : "归档防误触：关";
  return `
    <button
      type="button"
      class="switch-pill ${pillClass}"
      id="btn-archive-switch"
      title="点击查看功能介绍，并选择开启或关闭左侧栏悬停归档防误触"
    >
      <span class="switch-track"><span class="switch-knob"></span></span>
      <span>${escapeHtml(text)}</span>
    </button>
  `;
}

async function callAppTool(name: string, args: Record<string, unknown> = {}): Promise<void> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.structuredContent) {
      const next = res.structuredContent as unknown as BoardPayload;
      currentPayload = next;
      const repairMsg = next.bridgeRepairMessage || next.archiveRepairMessage;
      if (repairMsg) {
        statusMessage = repairMsg;
        statusIsError = Boolean(res.isError);
      }
      render();
    }
  } catch (err) {
    statusMessage = err instanceof Error ? err.message : "操作失败，请重试";
    statusIsError = true;
    render();
  }
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;

  if (!currentPayload) {
    root.innerHTML = `<div class="empty-state">正在加载多账号额度监控...</div>`;
    return;
  }

  const payload = currentPayload;
  const geminiRecs = payload.recommendations.gemini || [];
  const claudeRecs = payload.recommendations.claude_gpt || [];
  const geminiRecMap = new Map(geminiRecs.map((r) => [r.accountId, r]));
  const claudeRecMap = new Map(claudeRecs.map((r) => [r.accountId, r]));

  const bestGeminiRec = geminiRecs.find((r) => r.status === "ready");
  const claudeAccountIds = new Set(
    payload.accounts.filter((a) => accountHasClaudeGpt(a)).map((a) => a.id),
  );
  const claudeCandidates = claudeRecs.filter((r) => claudeAccountIds.has(r.accountId));
  const bestClaudeRec = claudeCandidates.find((r) => r.status === "ready");
  const fallbackClaudeRec = claudeCandidates[0];

  const claudeBannerSub =
    claudeAccountIds.size > 0
      ? bestClaudeRec
        ? `<div class="rec-sub">Claude / GPT 推荐：<strong>${escapeHtml(bestClaudeRec.accountName)}</strong>（${planLabel(bestClaudeRec.plan)}）— ${escapeHtml(bestClaudeRec.reason)}</div>`
        : fallbackClaudeRec
          ? `<div class="rec-sub">Claude / GPT：<strong>${escapeHtml(fallbackClaudeRec.accountName)}</strong> ${escapeHtml(fallbackClaudeRec.reason)}</div>`
          : ""
      : "";

  const readyCount = payload.accounts.filter((a) => {
    const gr = geminiRecMap.get(a.id);
    const cr = claudeRecMap.get(a.id);
    return gr?.status === "ready" || (accountHasClaudeGpt(a) && cr?.status === "ready");
  }).length;
  const totalEffTokens = payload.accounts.reduce((sum, a) => sum + (a.todayUsage?.effectiveTokens || 0), 0);
  const totalSessions = payload.accounts.reduce((sum, a) => sum + (a.todayUsage?.sessions || 0), 0);
  const kpiLine = `可用账号 ${readyCount}/${payload.accounts.length} · 今日总净耗 ${formatTokens(totalEffTokens)} tok${totalSessions > 0 ? `（${totalSessions} 会话）` : ""}`;

  const bannerHtml = bestGeminiRec
    ? `<div class="rec-banner rec-ok">
         <div class="rec-banner-main">
           <div>推荐优先使用 <strong>${escapeHtml(bestGeminiRec.accountName)}</strong>（${planLabel(bestGeminiRec.plan)}）— Gemini ${escapeHtml(bestGeminiRec.reason)}</div>
           ${claudeBannerSub}
           <div class="rec-kpi">${escapeHtml(kpiLine)}</div>
         </div>
         <button type="button" class="btn btn-sm" id="btn-send-advice" title="把当前最优账号与配额简报发送到对话，或复制供分配参考">发送建议给 AI</button>
       </div>`
    : `<div class="rec-banner ${bestClaudeRec ? "rec-ok" : "rec-warn"}">
         <div class="rec-banner-main">
           <div>Gemini 当前暂无可用账号，请等待倒计时刷新或切号刷新。</div>
           ${claudeBannerSub}
           <div class="rec-kpi">${escapeHtml(kpiLine)}</div>
         </div>
         <button type="button" class="btn btn-sm" id="btn-send-advice" title="把当前配额简报发送到对话，或复制供参考">发送建议给 AI</button>
       </div>`;

  let displayAccounts = [...payload.accounts];
  if (onlyReady) {
    displayAccounts = displayAccounts.filter((a) => {
      const gr = geminiRecMap.get(a.id);
      const cr = claudeRecMap.get(a.id);
      return gr?.status === "ready" || (accountHasClaudeGpt(a) && cr?.status === "ready");
    });
  }
  if (sortMode === "recommended") {
    displayAccounts.sort((a, b) => {
      const sa = geminiRecMap.get(a.id)?.score ?? -9999;
      const sb = geminiRecMap.get(b.id)?.score ?? -9999;
      return sb - sa;
    });
  }

  const cardsHtml =
    displayAccounts.length === 0
      ? `<div class="empty-state">当前筛选下暂无可用账号，点击右上角「只看可用」可恢复显示全部账号。</div>`
      : displayAccounts
          .map((acc) => {
      const hasClaude = accountHasClaudeGpt(acc);
      const geminiRec = geminiRecMap.get(acc.id);
      const claudeRec = claudeRecMap.get(acc.id);

      const gFive = acc.groups.gemini.fiveHour;
      const gWeek = acc.groups.gemini.weekly;
      const gFiveExpired = formatCountdown(gFive.resetAt, acc.supports5h, "5h").expired;
      const gWeekExpired = formatCountdown(gWeek.resetAt, true, "weekly").expired;
      const gFivePct = gFiveExpired ? 100 : gFive.effectivePct;
      const gWeekPct = gWeekExpired ? 100 : gWeek.effectivePct;
      const isLowGemini5h = acc.supports5h && gFivePct !== null && gFivePct > 0 && gFivePct <= 5;
      const isLowGeminiWeek = gWeekPct !== null && gWeekPct > 0 && gWeekPct <= 10;

      const statusBadge = !acc.enabled
        ? `<span class="badge badge-muted">已停用</span>`
        : geminiRec?.status === "ready"
          ? isLowGemini5h || isLowGeminiWeek
            ? `<span class="badge badge-warn">即将耗尽</span>`
            : `<span class="badge badge-ok">可用</span>`
          : hasClaude && claudeRec?.status === "ready"
            ? `<span class="badge badge-warn">仅 Claude 可用</span>`
            : geminiRec?.status === "weekly_exhausted"
              ? `<span class="badge badge-danger">周额度耗尽</span>`
              : `<span class="badge badge-warn">5h 冷却</span>`;

      const isBest = bestGeminiRec?.accountId === acc.id;
      const rightTag = acc.isActive
        ? `<span class="pill-active">当前使用中</span>`
        : isBest
          ? `<span class="pill-best">★ 推荐</span>`
          : "";

      const subText = acc.email || acc.label || "";
      const showCustomNotes = acc.notes && acc.notes !== "自动识别自美化插件" && acc.notes !== "主力开发账号";

      const quotaGroupsHtml = `
        <div class="quota-groups ${hasClaude ? "quota-groups-dual" : ""}">
          ${renderQuotaGroupBox(acc, "gemini", geminiRec)}
          ${hasClaude ? renderQuotaGroupBox(acc, "claude_gpt", claudeRec) : ""}
        </div>`;

      const planTooltipParts: string[] = [];
      if (acc.channelGuess) planTooltipParts.push(acc.channelGuess);
      if (acc.availableModels?.length) {
        planTooltipParts.push(`可用模型(${acc.availableModels.length})：${acc.availableModels.join(", ")}`);
      }
      if (acc.detectReasons?.length) {
        planTooltipParts.push(...acc.detectReasons);
      }
      const planTooltip = planTooltipParts.join("\n");
      const manualChannelTag = channelLabel(acc.channel);
      const displayChannelBadge = manualChannelTag
        ? `<span class="badge badge-channel" title="${escapeHtml(acc.channelGuess || "")}">${escapeHtml(manualChannelTag)}</span>`
        : acc.tierBadgeNote && acc.tierBadgeNote !== planLabel(acc.plan)
          ? `<span class="badge badge-plan" title="${escapeHtml(planTooltip)}">${escapeHtml(acc.tierBadgeNote)}</span>`
          : "";

      return `
      <div class="card ${acc.isActive ? "card-active" : ""} ${!acc.enabled ? "card-disabled" : ""}">
        <div class="card-header">
          <div class="card-title-wrap">
            <div class="card-name-row">
              ${acc.isActive ? `<span class="active-dot" title="当前登录账号"></span>` : ""}
              <span class="card-name">${escapeHtml(acc.name)}</span>
              <span class="badge ${acc.plan === "promo" ? "badge-promo" : "badge-plan"}" title="${escapeHtml(planTooltip)}">${planLabel(acc.plan)}</span>
              ${displayChannelBadge}
              ${statusBadge}
            </div>
            ${subText ? `<div class="card-sub">${escapeHtml(subText)}</div>` : ""}
          </div>
          ${rightTag}
        </div>

        ${quotaGroupsHtml}

        ${showCustomNotes ? `<div class="card-notes">${escapeHtml(acc.notes)}</div>` : ""}

        ${
          acc.todayUsage && (acc.todayUsage.effectiveTokens > 0 || acc.todayUsage.totalTokens > 0)
            ? `<div class="usage-line">
                 <span>今日消耗 <strong>${formatTokens(acc.todayUsage.effectiveTokens)}</strong> 净tok</span>
                 <span>总 ${formatTokens(acc.todayUsage.totalTokens)} (${acc.todayUsage.sessions}会话)</span>
               </div>`
            : `<div class="usage-line"><span>今日消耗 0 tok</span><span></span></div>`
        }

        <div class="card-footer">
          <span class="footer-sync">同步于 ${formatTimeShort(acc.lastPrismSyncAt)}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            ${
              !acc.isActive && payload.bridgeStatus === "prism_not_found"
                ? `<button class="btn btn-sm" data-action="activate" data-id="${escapeHtml(acc.id)}">设为当前</button>`
                : ""
            }
            <button class="btn btn-sm" data-action="edit" data-id="${escapeHtml(acc.id)}">编辑</button>
          </div>
        </div>
      </div>`;
    })
    .join("");

  root.innerHTML = `
    <div class="container">
      <header class="topbar">
        <div class="title-line">
          <h1>多账号额度监控</h1>
          ${renderBridgePill(payload)}
          ${
            payload.bridgeStatus === "patch_missing"
              ? `<button class="btn btn-sm btn-primary" id="btn-repair-bridge">一键重连美化插件</button>`
              : ""
          }
          ${renderArchiveSwitch(payload)}
        </div>
        <div class="toolbar">
          <button
            class="btn ${sortMode === "recommended" ? "btn-chip-active" : ""}"
            id="btn-sort-mode"
            title="切换按默认档案顺序或综合推荐得分排序"
          >${sortMode === "recommended" ? "排序：推荐优先" : "排序：默认"}</button>
          <button
            class="btn ${onlyReady ? "btn-chip-active" : ""}"
            id="btn-only-ready"
            title="只显示当前仍有可用额度的账号"
          >只看可用</button>
          <button
            class="btn"
            id="btn-refresh"
            title="平时每 10 秒会自动同步；想立刻从本地美化插件快照更新数据时可点此按钮"
          >立即同步</button>
          <button class="btn" id="btn-add-account">+ 添加</button>
        </div>
      </header>

      ${
        statusMessage
          ? `<div class="${statusIsError ? "alert-toast" : "info-toast"}">${escapeHtml(statusMessage)}</div>`
          : ""
      }

      ${bannerHtml}

      <section class="cards-grid">
        ${cardsHtml}
      </section>

      <details class="tier-guide-panel" id="tier-guide-panel" ${guideExpanded ? "open" : ""}>
        <summary class="tier-guide-summary">
          <span>Google Antigravity 账号分类规则与额度说明</span>
          <span class="tier-guide-sub">点击展开 / 收起 · 含 6 类订阅差异与自动识别原理</span>
        </summary>
        <div class="tier-guide-body">
          <div class="tier-table-wrap">
            <table class="tier-table">
              <thead>
                <tr>
                  <th>账号分类</th>
                  <th>常见来源 / 参考价格</th>
                  <th>额度刷新机制</th>
                  <th>可用模型范围</th>
                  <th>额度特点与超额机制</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Free（免费个人版）</strong></td>
                  <td>$0 / 月</td>
                  <td><strong>仅 7 天周额度</strong>（用完需等下周重置）</td>
                  <td>仅基础模型（如 Gemini 4 Hydrogen / Flash 级）</td>
                  <td>基础周配额；不支持 AI Credits 超额兜底</td>
                </tr>
                <tr>
                  <td><strong>Google AI Plus</strong></td>
                  <td>约 $4.99–$9.99 / 月（含部分 0 元入门促销）</td>
                  <td><strong>仅 7 天周额度</strong>（Antigravity 内与免费同刷新机制）</td>
                  <td>基础模型为主，高阶模型通常锁定</td>
                  <td>Antigravity 速率接近 Free 档，主要收益在云盘与常规网页端</td>
                </tr>
                <tr>
                  <td><strong>优惠账号（合作 / 试用）</strong></td>
                  <td>Jio 合作赠品（如 18 个月活动）、Pro Trial 试用</td>
                  <td><strong>5 小时滚动 + 7 天周额度</strong>双窗口</td>
                  <td><strong>模型被锁池</strong>：仅开放 1~2 个基础模型（如只给 Gemini 4 Hydrogen），锁 Neon / Carbon / Claude</td>
                  <td>虽标 Pro - Trial 但速率上限低于正式直购 Pro，不解锁第三方池</td>
                </tr>
                <tr>
                  <td><strong>Google AI Pro（正式付费）</strong></td>
                  <td>约 $19.99 / 月（含付费学生折扣版）</td>
                  <td><strong>5 小时滚动 + 7 天总上限</strong></td>
                  <td>解锁中高阶 Gemini（Hydrogen / Neon / Orchestrator）及 Claude Opus / Sonnet 5.5</td>
                  <td>主力开发配额；支持开启 AI Credits 按量超额补差</td>
                </tr>
                <tr>
                  <td><strong>Google AI Ultra（5× / 20×）</strong></td>
                  <td>5× 约 $99.99 / 月 · 20× 约 $199.99 / 月</td>
                  <td><strong>5 小时滚动 + 7 天总上限</strong></td>
                  <td><strong>全模型旗舰权限</strong>：解锁最高阶 Gemini 4 Carbon 及全套 Orchestrator / Claude</td>
                  <td>拥有 Pro 的 <strong>5 倍或 20 倍</strong>速率上限 + AI Credits 超额兜底</td>
                </tr>
                <tr>
                  <td><strong>企业 / 团队版</strong></td>
                  <td>Google Cloud / Gemini Enterprise（约 $30/席位起）</td>
                  <td>按组织席位策略或 Cloud 计量</td>
                  <td>由管理员配置模型白名单</td>
                  <td>具备企业审计与组织配额管理能力</td>
                </tr>
              </tbody>
            </table>
          </div>
          <ul class="tier-rules-list">
            <li><strong>计量方式（Work Done）</strong>：Google 不公开固定请求数上限，而是综合<strong>模型复杂度 + 上下文长度 + 推理深度 + 多文件/终端操作工作量</strong>动态扣减 5h 与周额度；当 7 天周额度耗尽时，5h 窗口会暂停回血直到周重置。</li>
            <li><strong>本插件自动识别规则</strong>：优先读取美化插件透传的官方 <code>userTier</code>（如 <code>g1-pro-tier</code> / <code>g1-ultra-tier</code>）与 <code>planInfo</code>，并结合<strong>有无 5h 窗口</strong>及<strong>可用模型数量指纹</strong>自动判定（有 5h 窗但仅开放 1~2 个模型自动识别为「优惠账号」）。</li>
            <li><strong>渠道识别边界说明</strong>：Google 下发给客户端的协议不包含具体购买渠道商（如印度 Jio、学生优惠、家庭组或第三方），系统会按权限特征推断性质，具体来源可在对应卡片点击「编辑」进行手工标注。</li>
          </ul>
        </div>
      </details>
    </div>
    ${renderModal(payload)}
    ${renderArchiveModal(payload)}
  `;

  bindEvents();
}

function renderArchiveModal(payload: BoardPayload): string {
  if (!showArchiveModal) return "";
  const isEnabled = payload.archivePatchStatus === "patched";
  const isPrismLive = payload.archiveGuardMode === "prism_live";
  const pending = isPrismLive ? null : payload.archivePendingAction;
  const targetAction: "enable" | "disable" = isEnabled ? "disable" : "enable";
  const actionBtnText = archiveToggleBusy
    ? "正在切换，请稍候..."
    : isEnabled
      ? "关闭防误触（恢复原生悬停归档）"
      : "开启防误触（隐藏悬停归档按钮）";
  const batPath = payload.archivePatchDir
    ? `${payload.archivePatchDir}\\应用待生效的归档切换.bat`
    : "应用待生效的归档切换.bat";

  return `
    <div class="modal-backdrop">
      <div class="modal">
        <h3>左侧栏「归档防误触」设置</h3>
        <div class="detect-diag-box" style="margin-bottom: 12px;">
          <div class="detect-diag-title">功能介绍：它是什么？做什么用？</div>
          <ul class="detect-diag-list">
            <li><strong>解决痛点</strong>：Antigravity 左侧会话列表在鼠标悬停时，右侧会直接浮出「归档」快捷图标，切换对话时容易手滑误触，把正在用的对话藏进归档。</li>
            <li><strong>开启效果</strong>：自动隐藏悬停时直接露出的「归档」快捷图标，彻底避免误触。</li>
            <li><strong>放心保留</strong>：不会删减功能——对话右侧「<code>...</code> 三点菜单」里的归档入口依然完整保留，需要归档时随时可用。</li>
            <li><strong>为什么不会再失效</strong>：${
              isPrismLive
                ? "已接入 Obsidian Prism 美化插件实时守护（默认自动开启），<strong>Antigravity 客户端自动更新不会覆盖本设置</strong>，且点击开关可免重启即时生效。"
                : "通过修改客户端本地资源（<code>app.asar</code>）实现；已自动记住你的开关偏好，后续客户端更新后会自动触发恢复。"
            }</li>
          </ul>
        </div>

        <div class="detect-diag-box" style="margin-bottom: 12px;">
          <div class="detect-diag-title">
            当前状态：${
              isEnabled
                ? isPrismLive
                  ? "✅ 已开启（美化插件实时守护中 · 客户端更新不失效）"
                  : "✅ 已开启（已隐藏悬停归档按钮）"
                : "⚪ 已关闭（显示原生悬停归档按钮）"
            }
          </div>
          ${
            pending
              ? `<div style="color: var(--warn); margin-top: 4px; line-height: 1.45;">
                   ⏳ 检测到已预编译「${pending === "enable" ? "开启防误触" : "关闭防误触"}」切换包。请完全退出 Antigravity 客户端后，双击运行：<br/>
                   <code>${escapeHtml(batPath)}</code><br/>
                   再重新打开客户端即可生效。
                 </div>`
              : ""
          }
        </div>

        <div class="modal-actions">
          <button type="button" class="btn" id="btn-close-archive-modal">关闭窗口</button>
          <button
            type="button"
            class="btn ${isEnabled ? "btn-danger" : "btn-primary"}"
            id="btn-confirm-archive-toggle"
            data-target-action="${targetAction}"
            ${archiveToggleBusy ? "disabled" : ""}
          >${actionBtnText}</button>
        </div>
      </div>
    </div>
  `;
}

function renderModal(payload: BoardPayload): string {
  if (!showAccountModal) return "";
  const target = editingAccountId
    ? payload.accounts.find((a) => a.id === editingAccountId)
    : null;
  const group = target?.groups[modalGroup];
  const fiveMinLeft =
    group && group.fiveHour.remainingMs > 0 ? Math.ceil(group.fiveHour.remainingMs / 60000) : "";
  const weekHoursLeft =
    group && group.weekly.remainingMs > 0
      ? Math.round((group.weekly.remainingMs / 3600000) * 10) / 10
      : "";

  const fivePctInit = group?.fiveHour.effectivePct ?? "";
  const weekPctInit = group?.weekly.effectivePct ?? "";

  return `
    <div class="modal-backdrop">
      <div class="modal">
        <h3>${target ? `编辑「${escapeHtml(target.name)}」` : "手动添加账号"}</h3>
        <form id="account-form">
          <label>显示名称
            <input type="text" name="name" required placeholder="例如：主力号 / 备用号 2" value="${escapeHtml(target?.name || "")}" />
          </label>
          <label>套餐档位
            <select name="plan">
              <option value="ultra" ${target?.plan === "ultra" ? "selected" : ""}>Google AI Ultra</option>
              <option value="pro" ${!target || target.plan === "pro" ? "selected" : ""}>Google AI Pro</option>
              <option value="plus" ${target?.plan === "plus" ? "selected" : ""}>Google AI Plus</option>
              <option value="promo" ${target?.plan === "promo" ? "selected" : ""}>优惠账号</option>
              <option value="free" ${target?.plan === "free" ? "selected" : ""}>Free</option>
            </select>
          </label>
          ${
            target?.planManualOverride
              ? `<label class="checkbox-inline">
                   <input type="checkbox" name="resetAutoPlan" />
                   <span>恢复按可用模型自动识别档位</span>
                 </label>`
              : ""
          }
          <label>来源渠道（可选标注）
            <select name="channel">
              <option value="auto" ${!target || !target.channel || target.channel === "auto" ? "selected" : ""}>自动特征推断（不手工指定）</option>
              <option value="official_paid" ${target?.channel === "official_paid" ? "selected" : ""}>官网直购付费</option>
              <option value="jio_promo" ${target?.channel === "jio_promo" ? "selected" : ""}>Jio / 运营商合作优惠</option>
              <option value="student" ${target?.channel === "student" ? "selected" : ""}>学生 / 教育优惠</option>
              <option value="family" ${target?.channel === "family" ? "selected" : ""}>Google One 家庭组</option>
              <option value="enterprise" ${target?.channel === "enterprise" ? "selected" : ""}>企业 / 团队版</option>
              <option value="trial_free" ${target?.channel === "trial_free" ? "selected" : ""}>试用 / 免费号</option>
              <option value="other" ${target?.channel === "other" ? "selected" : ""}>其他 / 第三方来源</option>
            </select>
          </label>
          ${
            target && (target.channelGuess || target.detectReasons?.length)
              ? `<div class="detect-diag-box">
                   <div class="detect-diag-title">识别结论：${escapeHtml(target.channelGuess || planLabel(target.plan))}</div>
                   ${
                     target.detectReasons?.length
                       ? `<ul class="detect-diag-list">${target.detectReasons
                           .map((r) => `<li>${escapeHtml(r)}</li>`)
                           .join("")}</ul>`
                       : ""
                   }
                 </div>`
              : ""
          }
          <label>备注（可选）
            <input type="text" name="notes" placeholder="例如：长任务专用" value="${escapeHtml(target?.notes || "")}" />
          </label>
          <label class="checkbox-inline">
            <input type="checkbox" name="enabled" ${!target || target.enabled ? "checked" : ""} />
            <span>参与任务分配推荐</span>
          </label>

          ${
            target
              ? `<div class="modal-section-title">手动微调当前数值（通常无需填写，会自动同步）</div>
                 <label>调整模型组
                   <select name="groupKey" id="modal-group-select">
                     <option value="gemini" ${modalGroup === "gemini" ? "selected" : ""}>Gemini</option>
                     <option value="claude_gpt" ${modalGroup === "claude_gpt" ? "selected" : ""}>Claude / GPT</option>
                   </select>
                 </label>
                 <div class="form-grid-2">
                   <label>5h 剩余 (%)
                     <input type="number" step="any" name="fiveHourPct" min="0" max="100" value="${fivePctInit}" data-init="${fivePctInit}" />
                   </label>
                   <label>5h 重置剩余 (分)
                     <input type="number" step="any" name="fiveHourResetMinutes" min="0" max="600" value="${fiveMinLeft}" data-init="${fiveMinLeft}" />
                   </label>
                 </div>
                 <div class="form-grid-2">
                   <label>周额度剩余 (%)
                     <input type="number" step="any" name="weeklyPct" min="0" max="100" value="${weekPctInit}" data-init="${weekPctInit}" />
                   </label>
                   <label>周重置剩余 (小时)
                     <input type="number" step="any" name="weeklyResetHours" min="0" max="336" value="${weekHoursLeft}" data-init="${weekHoursLeft}" />
                   </label>
                 </div>`
              : ""
          }

          <div class="modal-actions">
            ${
              target && payload.accounts.length > 1
                ? `<button type="button" class="btn btn-danger" id="btn-delete-acc" data-id="${escapeHtml(target.id)}">删除</button>`
                : `<span></span>`
            }
            <div class="modal-right-btns">
              <button type="button" class="btn" id="btn-cancel-modal">取消</button>
              <button type="submit" class="btn btn-primary">保存</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;
}

function bindEvents(): void {
  document.getElementById("btn-repair-bridge")?.addEventListener("click", () => {
    statusMessage = "";
    void callAppTool("app_repair_prism_bridge");
  });

  document.getElementById("btn-archive-switch")?.addEventListener("click", () => {
    showArchiveModal = true;
    render();
  });

  document.getElementById("btn-close-archive-modal")?.addEventListener("click", () => {
    if (archiveToggleBusy) return;
    showArchiveModal = false;
    render();
  });

  document.getElementById("btn-confirm-archive-toggle")?.addEventListener("click", async (e) => {
    if (archiveToggleBusy) return;
    const action = (e.currentTarget as HTMLButtonElement).dataset.targetAction as "enable" | "disable";
    if (!action) return;
    archiveToggleBusy = true;
    statusMessage = "";
    render();
    try {
      await callAppTool("app_toggle_archive_patch", { action });
    } finally {
      archiveToggleBusy = false;
      render();
    }
  });

  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    statusMessage = "";
    void callAppTool("app_get_board_state");
  });

  document.getElementById("btn-sort-mode")?.addEventListener("click", () => {
    sortMode = sortMode === "default" ? "recommended" : "default";
    render();
  });

  document.getElementById("btn-only-ready")?.addEventListener("click", () => {
    onlyReady = !onlyReady;
    render();
  });

  document.getElementById("btn-send-advice")?.addEventListener("click", async () => {
    if (!currentPayload) return;
    const gRec = (currentPayload.recommendations.gemini || []).find((r) => r.status === "ready");
    const cRec = (currentPayload.recommendations.claude_gpt || []).find((r) => {
      const a = currentPayload?.accounts.find((x) => x.id === r.accountId);
      return r.status === "ready" && a && accountHasClaudeGpt(a);
    });
    const lines = [
      "当前多账号额度分配简报：",
      gRec
        ? `- Gemini 优先推荐：${gRec.accountName}（${planLabel(gRec.plan)}）— ${gRec.reason}`
        : "- Gemini 暂无可用账号",
    ];
    if (cRec) {
      lines.push(`- Claude/GPT 优先推荐：${cRec.accountName}（${planLabel(cRec.plan)}）— ${cRec.reason}`);
    }
    const text = lines.join("\n");
    try {
      const res = await app.sendMessage({ role: "user", content: [{ type: "text", text }] });
      if (!res?.isError) {
        statusMessage = "已将当前多账号分配建议发送到对话。";
        statusIsError = false;
        render();
        return;
      }
    } catch {
      // 全局独立视图无具体会话上下文时自动降级到剪贴板复制
    }
    try {
      await navigator.clipboard.writeText(text);
      statusMessage = "已复制任务分配建议到剪贴板，可直接在对话中粘贴使用。";
      statusIsError = false;
    } catch {
      statusMessage = text;
      statusIsError = false;
    }
    render();
  });

  document.getElementById("tier-guide-panel")?.addEventListener("toggle", (e) => {
    guideExpanded = (e.currentTarget as HTMLDetailsElement).open;
  });

  document.getElementById("btn-add-account")?.addEventListener("click", () => {
    editingAccountId = null;
    modalGroup = "gemini";
    showAccountModal = true;
    render();
  });

  document.querySelectorAll<HTMLButtonElement>("[data-action='activate']").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      if (id) void callAppTool("app_switch_account", { accountId: id });
    });
  });

  document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target !== backdrop || archiveToggleBusy) return;
      showAccountModal = false;
      showArchiveModal = false;
      editingAccountId = null;
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-action='edit']").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingAccountId = btn.dataset.id || null;
      modalGroup = "gemini";
      showAccountModal = true;
      render();
    });
  });

  document.getElementById("modal-group-select")?.addEventListener("change", (e) => {
    const nextGroup = ((e.currentTarget as HTMLSelectElement).value as ModelGroupKey) || "gemini";
    modalGroup = nextGroup;
    const acc = editingAccountId
      ? currentPayload?.accounts.find((a) => a.id === editingAccountId)
      : null;
    const form = document.getElementById("account-form") as HTMLFormElement | null;
    if (acc && form) {
      const group = acc.groups[nextGroup];
      const setInputVal = (name: string, val: string) => {
        const input = form.elements.namedItem(name) as HTMLInputElement | null;
        if (input) {
          input.value = val;
          input.dataset.init = val;
        }
      };
      setInputVal("fiveHourPct", group.fiveHour.effectivePct !== null ? String(group.fiveHour.effectivePct) : "");
      setInputVal(
        "fiveHourResetMinutes",
        group.fiveHour.remainingMs > 0 ? String(Math.ceil(group.fiveHour.remainingMs / 60000)) : "",
      );
      setInputVal("weeklyPct", group.weekly.effectivePct !== null ? String(group.weekly.effectivePct) : "");
      setInputVal(
        "weeklyResetHours",
        group.weekly.remainingMs > 0 ? String(Math.round((group.weekly.remainingMs / 3600000) * 10) / 10) : "",
      );
    }
  });

  document.getElementById("btn-cancel-modal")?.addEventListener("click", () => {
    showAccountModal = false;
    editingAccountId = null;
    render();
  });

  document.getElementById("btn-delete-acc")?.addEventListener("click", (e) => {
    const id = (e.currentTarget as HTMLButtonElement).dataset.id;
    if (!id) return;
    showAccountModal = false;
    editingAccountId = null;
    void callAppTool("app_delete_account", { accountId: id });
  });

  document.getElementById("account-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const targetId = editingAccountId;
    const upsertArgs: Record<string, unknown> = {
      name: String(form.get("name") || ""),
      plan: String(form.get("plan") || "pro"),
      channel: String(form.get("channel") || "auto"),
      resetAutoPlan: Boolean(form.get("resetAutoPlan")),
      notes: String(form.get("notes") || ""),
      enabled: Boolean(form.get("enabled")),
    };
    if (targetId) upsertArgs.id = targetId;

    showAccountModal = false;
    editingAccountId = null;
    await callAppTool("app_upsert_account", upsertArgs);

    if (targetId) {
      const formEl = e.currentTarget as HTMLFormElement;
      const selectedGroup = (String(form.get("groupKey") || modalGroup) as ModelGroupKey) || "gemini";
      const calArgs: Record<string, unknown> = {
        accountId: targetId,
        groupKey: selectedGroup,
      };
      let hasCalibration = false;
      for (const key of ["fiveHourPct", "fiveHourResetMinutes", "weeklyPct", "weeklyResetHours"]) {
        const inputEl = formEl.elements.namedItem(key) as HTMLInputElement | null;
        const raw = String(form.get(key) || "").trim();
        const initRaw = String(inputEl?.dataset.init ?? "").trim();
        // 仅在用户实际修改了对应数值框时才提交校准，避免改备注/渠道时破坏原始倒计时精度
        if (raw !== initRaw && raw !== "" && Number.isFinite(Number(raw))) {
          calArgs[key] = Number(raw);
          hasCalibration = true;
        }
      }
      if (hasCalibration) {
        await callAppTool("app_calibrate_quota", calArgs);
      }
    }
  });
}

// 支持 Esc 键快速关闭弹窗
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && (showAccountModal || showArchiveModal) && !archiveToggleBusy) {
    showAccountModal = false;
    showArchiveModal = false;
    editingAccountId = null;
    render();
  }
});

// 每秒更新本地倒计时显示
setInterval(() => {
  document.querySelectorAll<HTMLElement>(".countdown[data-reset]").forEach((el) => {
    const resetAt = el.dataset.reset || null;
    const supports = el.dataset.supports !== "0";
    const mode = el.dataset.mode === "weekly" ? "weekly" : "5h";
    const info = formatCountdown(resetAt, supports, mode);
    el.textContent = info.text;
    el.classList.toggle("countdown-expired", info.expired);
  });
}, 1000);

// 每 10 秒自动检查最新快照
setInterval(() => {
  if (!showAccountModal && !showArchiveModal) {
    void callAppTool("app_get_board_state");
  }
}, 10000);

app.ontoolresult = (result) => {
  if (result?.structuredContent) {
    currentPayload = result.structuredContent as unknown as BoardPayload;
    render();
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  render();
  try {
    await app.connect();
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

    if (!currentPayload) {
      await callAppTool("app_get_board_state");
    }
  } catch (err) {
    const root = document.getElementById("app");
    if (root) {
      const msg = err instanceof Error ? err.message : String(err);
      root.innerHTML = `<div class="alert-toast">看板初始化失败：${escapeHtml(msg)}</div>`;
    }
  }
}

void init();
