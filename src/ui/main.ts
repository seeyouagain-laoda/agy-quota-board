import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

type PlanTier = "ultra" | "pro" | "plus" | "free";
type ModelGroupKey = "gemini" | "claude_gpt";
type BridgeStatus = "connected" | "waiting_snapshot" | "patch_missing" | "prism_not_found";

interface EvaluatedWindow {
  effectivePct: number | null;
  resetAt: string | null;
  remainingMs: number;
  isExpiredRefresh: boolean;
  isExhausted: boolean;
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
  lastPrismSyncAt?: string | null;
  accounts: AccountView[];
  recommendations: Record<ModelGroupKey, RecommendationItem[]>;
}

const app = new App({ name: "多账号额度监控", version: "1.0.0" }, {});

let currentPayload: BoardPayload | null = null;
let currentGroup: ModelGroupKey = "gemini";
let editingAccountId: string | null = null;
let showAccountModal = false;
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
    free: "Free",
  };
  return map[plan] || plan;
}

function hasClaudeGptData(payload: BoardPayload): boolean {
  return payload.accounts.some(
    (a) =>
      a.groups.claude_gpt.fiveHour.effectivePct !== null ||
      a.groups.claude_gpt.weekly.effectivePct !== null,
  );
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

async function callAppTool(name: string, args: Record<string, unknown> = {}): Promise<void> {
  try {
    const res = await app.callServerTool({ name, arguments: args });
    if (res?.structuredContent) {
      const next = res.structuredContent as unknown as BoardPayload;
      currentPayload = next;
      if (next.bridgeRepairMessage) {
        statusMessage = next.bridgeRepairMessage;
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
  const showGroupTabs = hasClaudeGptData(payload);
  if (!showGroupTabs) currentGroup = "gemini";

  const recs = payload.recommendations[currentGroup] || [];
  const bestRec = recs.find((r) => r.status === "ready");
  const recMap = new Map(recs.map((r) => [r.accountId, r]));

  const bannerHtml = bestRec
    ? `<div class="rec-banner rec-ok">
         推荐优先使用 <strong>${escapeHtml(bestRec.accountName)}</strong>（${planLabel(bestRec.plan)}）— ${escapeHtml(bestRec.reason)}
       </div>`
    : `<div class="rec-banner rec-warn">
         当前暂无可用账号，请等待倒计时刷新或切号刷新。
       </div>`;

  const cardsHtml = payload.accounts
    .map((acc) => {
      const group = acc.groups[currentGroup];
      const five = group.fiveHour;
      const week = group.weekly;
      const rec = recMap.get(acc.id);

      const fiveTimer = formatCountdown(five.resetAt, acc.supports5h, "5h");
      const weekTimer = formatCountdown(week.resetAt, true, "weekly");

      const fiveDisplayPct = fiveTimer.expired ? 100 : five.effectivePct;
      const weekDisplayPct = weekTimer.expired ? 100 : week.effectivePct;
      const isLow5h = acc.supports5h && fiveDisplayPct !== null && fiveDisplayPct > 0 && fiveDisplayPct <= 5;
      const isLowWeek = weekDisplayPct !== null && weekDisplayPct > 0 && weekDisplayPct <= 10;

      const statusBadge = !acc.enabled
        ? `<span class="badge badge-muted">已停用</span>`
        : rec?.status === "weekly_exhausted"
          ? `<span class="badge badge-danger">周额度耗尽</span>`
          : rec?.status === "cooldown_5h"
            ? `<span class="badge badge-warn">5h 冷却</span>`
            : isLow5h || isLowWeek
              ? `<span class="badge badge-warn">即将耗尽</span>`
              : `<span class="badge badge-ok">可用</span>`;

      const isBest = bestRec?.accountId === acc.id;
      const rightTag = acc.isActive
        ? `<span class="pill-active">当前使用中</span>`
        : isBest
          ? `<span class="pill-best">★ 推荐</span>`
          : "";

      const subText = acc.email || acc.label || "";
      const showCustomNotes = acc.notes && acc.notes !== "自动识别自美化插件" && acc.notes !== "主力开发账号";

      return `
      <div class="card ${acc.isActive ? "card-active" : ""} ${!acc.enabled ? "card-disabled" : ""}">
        <div class="card-header">
          <div class="card-title-wrap">
            <div class="card-name-row">
              ${acc.isActive ? `<span class="active-dot" title="当前登录账号"></span>` : ""}
              <span class="card-name">${escapeHtml(acc.name)}</span>
              <span class="badge badge-plan">${planLabel(acc.plan)}</span>
              ${statusBadge}
            </div>
            ${subText ? `<div class="card-sub">${escapeHtml(subText)}</div>` : ""}
          </div>
          ${rightTag}
        </div>

        <div class="quota-block">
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
            <span class="countdown ${fiveTimer.expired ? "countdown-expired" : ""}" data-reset="${escapeHtml(five.resetAt || "")}" data-supports="${acc.supports5h ? "1" : "0"}" data-mode="5h">${escapeHtml(fiveTimer.text)}</span>
          </div>
        </div>

        <div class="quota-block">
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
            <span class="countdown ${weekTimer.expired ? "countdown-expired" : ""}" data-reset="${escapeHtml(week.resetAt || "")}" data-supports="1" data-mode="weekly">${escapeHtml(weekTimer.text)}</span>
          </div>
        </div>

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
          <button class="btn btn-sm" data-action="edit" data-id="${escapeHtml(acc.id)}">编辑</button>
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
        </div>
        <div class="toolbar">
          <button class="btn" id="btn-refresh">刷新</button>
          <button class="btn" id="btn-add-account">+ 添加</button>
        </div>
      </header>

      ${
        statusMessage
          ? `<div class="${statusIsError ? "alert-toast" : "info-toast"}">${escapeHtml(statusMessage)}</div>`
          : ""
      }

      ${
        showGroupTabs
          ? `<div class="tabs-bar">
               <button class="tab ${currentGroup === "gemini" ? "tab-active" : ""}" data-tab="gemini">Gemini</button>
               <button class="tab ${currentGroup === "claude_gpt" ? "tab-active" : ""}" data-tab="claude_gpt">Claude / GPT</button>
             </div>`
          : ""
      }

      ${bannerHtml}

      <section class="cards-grid">
        ${cardsHtml}
      </section>
    </div>
    ${renderModal(payload)}
  `;

  bindEvents();
}

function renderModal(payload: BoardPayload): string {
  if (!showAccountModal) return "";
  const target = editingAccountId
    ? payload.accounts.find((a) => a.id === editingAccountId)
    : null;
  const group = target?.groups[currentGroup];
  const fiveMinLeft =
    group && group.fiveHour.remainingMs > 0 ? Math.ceil(group.fiveHour.remainingMs / 60000) : "";
  const weekHoursLeft =
    group && group.weekly.remainingMs > 0
      ? Math.round((group.weekly.remainingMs / 3600000) * 10) / 10
      : "";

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
              <option value="free" ${target?.plan === "free" ? "selected" : ""}>Free</option>
            </select>
          </label>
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
                 <div class="form-grid-2">
                   <label>5h 剩余 (%)
                     <input type="number" name="fiveHourPct" min="0" max="100" value="${group?.fiveHour.effectivePct ?? ""}" />
                   </label>
                   <label>5h 重置剩余 (分)
                     <input type="number" name="fiveHourResetMinutes" min="0" max="600" value="${fiveMinLeft}" />
                   </label>
                 </div>
                 <div class="form-grid-2">
                   <label>周额度剩余 (%)
                     <input type="number" name="weeklyPct" min="0" max="100" value="${group?.weekly.effectivePct ?? ""}" />
                   </label>
                   <label>周重置剩余 (小时)
                     <input type="number" step="0.5" name="weeklyResetHours" min="0" max="336" value="${weekHoursLeft}" />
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

  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    statusMessage = "";
    void callAppTool("app_get_board_state");
  });

  document.getElementById("btn-add-account")?.addEventListener("click", () => {
    editingAccountId = null;
    showAccountModal = true;
    render();
  });

  document.querySelectorAll<HTMLButtonElement>(".tab[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      currentGroup = (btn.dataset.tab as ModelGroupKey) || "gemini";
      render();
    });
  });

  document.querySelectorAll<HTMLButtonElement>("[data-action='edit']").forEach((btn) => {
    btn.addEventListener("click", () => {
      editingAccountId = btn.dataset.id || null;
      showAccountModal = true;
      render();
    });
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
      notes: String(form.get("notes") || ""),
      enabled: Boolean(form.get("enabled")),
    };
    if (targetId) upsertArgs.id = targetId;

    showAccountModal = false;
    editingAccountId = null;
    await callAppTool("app_upsert_account", upsertArgs);

    if (targetId) {
      const calArgs: Record<string, unknown> = {
        accountId: targetId,
        groupKey: currentGroup,
      };
      let hasCalibration = false;
      for (const key of ["fiveHourPct", "fiveHourResetMinutes", "weeklyPct", "weeklyResetHours"]) {
        const raw = String(form.get(key) || "").trim();
        if (raw !== "" && Number.isFinite(Number(raw))) {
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
  if (!showAccountModal) {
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
