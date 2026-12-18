import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyAccountFromSnap,
  createDefaultState,
  evaluateWindow,
  loadState,
  recommendAccounts,
  syncFromPrismSnapshot,
} from "../src/shared/store.ts";
import { ensurePrismSidebarNav, getPrismArchiveGuardStatus, setPrismArchiveGuard } from "../src/shared/prism-nav-patch.ts";

test("classifyAccountFromSnap 不会受未解锁引导 modelLabels 污染而误判优惠号", () => {
  const res = classifyAccountFromSnap({
    userTier: { id: "g1-pro-tier", name: "Google AI Pro · Trial" },
    planInfo: { planName: "Pro", teamsTier: "TEAMS_TIER_PRO" },
    // 即使客户端 UI 列出了付费升级引导模型，只要配额池仅含 Gemini 4 Hydrogen 且无 3p 组，必须识别为 promo
    modelLabels: [
      "Gemini 4 Hydrogen (High)",
      "Gemini 4 Hydrogen (XHigh)",
      "Gemini 4 Carbon",
      "Gemini 4 Neon",
      "Claude Opus 5.5",
      "Claude Sonnet 5.5",
    ],
    groups: [
      {
        id: "gemini",
        name: "Gemini Models",
        description: "Models within this group: Gemini 4 Hydrogen",
        windows: {
          "5h": { available: true, remaining: 0.9, resetAt: "2026-12-20T10:00:00.000Z" },
          weekly: { available: true, remaining: 0.8, resetAt: "2026-12-25T10:00:00.000Z" },
        },
      },
    ],
  });

  assert.equal(res.plan, "promo");
  assert.deepEqual(res.models, ["Gemini 4 Hydrogen"]);
  assert.ok(res.detectReasons.some((r) => r.includes("未开放 Claude / GPT 配额组")));
});

test("classifyAccountFromSnap 准确识别全模型正式 Pro 及 XHigh 去重", () => {
  const res = classifyAccountFromSnap({
    userTier: { id: "g1-pro-tier", name: "Google AI Pro" },
    planInfo: { planName: "Pro", teamsTier: "TEAMS_TIER_PRO" },
    groups: [
      {
        id: "gemini",
        description:
          "Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Gemini 4 Hydrogen (XHigh)",
        windows: {
          "5h": { available: true, remaining: 0.86, resetAt: "2026-12-20T10:00:00.000Z" },
          weekly: { available: true, remaining: 0.75, resetAt: "2026-12-25T10:00:00.000Z" },
        },
      },
      {
        id: "3p",
        name: "Claude and GPT models",
        description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
        windows: {
          "5h": { available: true, remaining: 1 },
          weekly: { available: true, remaining: 0.9, resetAt: "2026-12-25T10:00:00.000Z" },
        },
      },
    ],
  });

  assert.equal(res.plan, "pro");
  assert.equal(res.tierBadgeNote, "全模型权限");
  assert.ok(!res.models.includes("Gemini 4 Hydrogen (XHigh)"));
  assert.ok(res.models.includes("Gemini 4 Hydrogen"));
  assert.ok(res.models.includes("Claude Opus 5.5"));
});

test("evaluateWindow 在越过 resetAt 后自动刷新为满血 100%", () => {
  const past = new Date(Date.now() - 60_000).toISOString();
  const ev = evaluateWindow({
    remainingPct: 12,
    resetAt: past,
    lastCalibratedAt: past,
    callsSinceCalibration: 5,
    sessionsSinceCalibration: 2,
  });
  assert.equal(ev.effectivePct, 100);
  assert.equal(ev.resetAt, null);
  assert.equal(ev.isExpiredRefresh, true);
  assert.equal(ev.isExhausted, false);
});

test("evaluateWindow 准确计算消耗速率与能否撑到重置的续航预测", () => {
  const now = Date.now();
  // 5h 窗口已过去 1 小时（剩 4 小时），剩余仅 35%（消耗了 65% => 速率 65%/h => 预计 0.54 小时耗尽 < 4h）
  const fastWin = evaluateWindow(
    {
      remainingPct: 35,
      resetAt: new Date(now + 4 * 3600_000).toISOString(),
      lastCalibratedAt: new Date(now).toISOString(),
      callsSinceCalibration: 10,
      sessionsSinceCalibration: 1,
    },
    now,
    "5h",
  );
  assert.equal(fastWin.willExhaustBeforeReset, true);
  assert.ok((fastWin.burnRatePctPerHour ?? 0) > 60);
  assert.ok((fastWin.etaExhaustMs ?? Infinity) < 4 * 3600_000);

  // 5h 窗口已过去 3 小时（剩 2 小时），剩余 85%（仅消耗 15% => 5%/h => 预计 17h 耗尽 >> 2h）
  const safeWin = evaluateWindow(
    {
      remainingPct: 85,
      resetAt: new Date(now + 2 * 3600_000).toISOString(),
      lastCalibratedAt: new Date(now).toISOString(),
      callsSinceCalibration: 2,
      sessionsSinceCalibration: 1,
    },
    now,
    "5h",
  );
  assert.equal(safeWin.willExhaustBeforeReset, false);
  assert.equal(safeWin.burnRatePctPerHour, 5);
});

test("syncFromPrismSnapshot 拦截冷启动残缺全 0 样本并支持多号排序推荐", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-board-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpDir, "prism_snapshot.json"),
      JSON.stringify({
        version: 1,
        currentAccountKey: "k1",
        updatedAt: "2026-12-15T05:00:00.000Z",
        accounts: {
          k1: {
            accountKey: "k1",
            email: "demo1@example.com",
            updatedAt: "2026-12-15T05:00:00.000Z",
            groups: [
              {
                id: "gemini",
                description: "Models within this group: Gemini 4 Hydrogen",
                windows: {
                  "5h": { available: true, remaining: 0.72, resetAt: "2026-12-20T10:00:00.000Z" },
                  weekly: { available: true, remaining: 0.65, resetAt: "2026-12-25T10:00:00.000Z" },
                },
              },
            ],
          },
        },
      }),
    );

    const state = loadState(tmpDir);
    assert.equal(state.accounts.length, 1);
    assert.equal(state.accounts[0].plan, "promo");
    assert.equal(state.accounts[0].groups.gemini.fiveHour.remainingPct, 72);

    // 写入降级全 0 且无 resetAt 的残缺样本，应当被拦截不覆盖 72%
    fs.writeFileSync(
      path.join(tmpDir, "prism_snapshot.json"),
      JSON.stringify({
        version: 1,
        currentAccountKey: "k1",
        updatedAt: "2026-12-15T05:05:00.000Z",
        accounts: {
          k1: {
            accountKey: "k1",
            email: "demo1@example.com",
            updatedAt: "2026-12-15T05:05:00.000Z",
            groups: [
              {
                id: "gemini",
                description: "Models within this group: Gemini 4 Hydrogen",
                windows: {
                  "5h": { available: true, remaining: 0, resetAt: null },
                  weekly: { available: true, remaining: 0, resetAt: null },
                },
              },
            ],
          },
        },
      }),
    );

    syncFromPrismSnapshot(state, tmpDir);
    assert.equal(state.accounts[0].groups.gemini.fiveHour.remainingPct, 72);

    const recs = recommendAccounts(state, "gemini", Date.parse("2026-12-15T05:06:00.000Z"));
    assert.equal(recs[0].status, "ready");
    assert.equal(recs[0].accountName, "demo1");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("syncFromPrismSnapshot 忽略无邮箱 local 匿名快照并自动清理已有幽灵账号", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-local-dedup-test-"));
  try {
    const baseState = createDefaultState();
    baseState.accounts = [
      {
        ...baseState.accounts[0],
        id: "acc-real",
        name: "realuser",
        label: "realuser@example.com",
        email: "realuser@example.com",
        prismIdentity: "hash1",
      },
      {
        ...baseState.accounts[0],
        id: "acc-ghost",
        name: "谷歌账号 2",
        label: "已联动美化插件",
        email: undefined,
        prismIdentity: "local",
      },
    ];
    baseState.activeAccountId = "acc-ghost";
    fs.writeFileSync(path.join(tmpDir, "state.json"), JSON.stringify(baseState, null, 2));

    fs.writeFileSync(
      path.join(tmpDir, "prism_snapshot.json"),
      JSON.stringify({
        version: 1,
        currentAccountKey: "local",
        updatedAt: "2026-12-18T04:00:00.000Z",
        accounts: {
          hash1: {
            accountKey: "hash1",
            email: "realuser@example.com",
            updatedAt: "2026-12-18T03:00:00.000Z",
            groups: [
              {
                id: "gemini",
                description: "Models within this group: Gemini 4 Hydrogen",
                windows: {
                  "5h": { available: true, remaining: 1, resetAt: null },
                  weekly: { available: true, remaining: 0.5, resetAt: "2026-12-22T06:00:00.000Z" },
                },
              },
            ],
          },
          local: {
            accountKey: "local",
            email: "",
            updatedAt: "2026-12-18T04:00:00.000Z",
            groups: [
              {
                id: "gemini",
                description: "Models within this group: Gemini 4 Hydrogen",
                windows: {
                  "5h": { available: true, remaining: 1, resetAt: null },
                  weekly: { available: true, remaining: 0.5, resetAt: "2026-12-22T06:00:00.000Z" },
                },
              },
            ],
          },
        },
      }),
    );

    const loaded = loadState(tmpDir);
    assert.equal(loaded.accounts.length, 1);
    assert.equal(loaded.accounts[0].id, "acc-real");
    assert.equal(loaded.activeAccountId, "acc-real");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("ensurePrismSidebarNav 与归档防误触实时守护幂等注入、状态切换与默认偏好", () => {
  const tmpPrism = fs.mkdtempSync(path.join(os.tmpdir(), "agy-prism-patch-test-"));
  try {
    fs.writeFileSync(
      path.join(tmpPrism, "host-workbench-enhancer.js"),
      `
      if (kind === 'chevDown') svg.appendChild(mkN('polyline', {}));
      else if (kind === 'moreDots') for (const cx of [6, 12, 18]) svg.appendChild(mkN('circle', { cx, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }));
      return svg;
      const SIDEBAR_MORE_FB = {
        sidebarLessLabel: { 'zh-CN': '收起', en: 'Less' },
      };
    function syncSidebarOverflowTools() {}
win.addEventListener('keydown', onWinKeyDown);
if (isFull || flags.s || flags.r || flags.t || langChanged) syncSidebarOverflowTools();
win.removeEventListener('keydown', onWinKeyDown);
qa(doc, '.ag-cs-code-fold-btn,.ag-cs-nav-outline-popover,.ag-cs-nav-outline-trigger,.ag-cs-sb-more-wrap').forEach((n) => n.remove());
`,
      "utf-8",
    );

    const c1 = ensurePrismSidebarNav({ prismDir: tmpPrism, checkOnly: true });
    assert.equal(c1.ok, true);
    assert.equal(c1.installed, false);

    const r1 = ensurePrismSidebarNav({ prismDir: tmpPrism });
    assert.equal(r1.ok, true);
    assert.equal(r1.installed, true);
    assert.equal(r1.archiveGuardInstalled, true);
    assert.equal(r1.archiveGuardEnabled, true);
    assert.equal(r1.updatedFiles, 1);

    // 二次执行应当幂等不重复修改
    const r2 = ensurePrismSidebarNav({ prismDir: tmpPrism });
    assert.equal(r2.ok, true);
    assert.equal(r2.updatedFiles, 0);

    // 可动态切换归档防误触布尔标志
    setPrismArchiveGuard(false, { prismDir: tmpPrism, hotInject: false });
    assert.deepEqual(getPrismArchiveGuardStatus(tmpPrism), { installed: true, enabled: false });
    setPrismArchiveGuard(true, { prismDir: tmpPrism, hotInject: false });
    assert.deepEqual(getPrismArchiveGuardStatus(tmpPrism), { installed: true, enabled: true });

    const defState = createDefaultState();
    assert.equal(defState.hideSidebarArchive, true);
  } finally {
    fs.rmSync(tmpPrism, { recursive: true, force: true });
  }
});
