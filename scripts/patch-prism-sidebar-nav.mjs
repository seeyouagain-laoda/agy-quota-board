#!/usr/bin/env node
/**
 * 为已安装的 RMvdesi/obsidian-prism 美化插件幂等注入「账号额度监控」左侧边栏保底入口。
 *
 * 适用场景：
 * - Antigravity v2.40.0+ 将左侧栏原生 Plugins 区块挂载在 `pluginSidebarSection` 实验开关下（默认 false），
 *   或用户折叠/隐藏了 Plugins 分区时，导致「账号额度监控」按钮在左侧导航栏不可见。
 * - 本脚本会在 obsidian-prism 中注入 `syncQuotaBoardNav()`：仅在原生按钮不可见时补出一致风格的按钮，
 *   点击通过原生路由无刷新直达 `/view/mcp-app%2Fagy-quota-board_quota%2Fopen_quota_board`；一旦原生按钮可见则自动去重。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MARKER = "syncQuotaBoardNav";

export function resolvePrismRootDir(explicitDir) {
  if (explicitDir) return path.resolve(explicitDir);
  return path.join(os.homedir(), ".gemini", "config", "plugins", "obsidian-prism");
}

function writeWithBackup(filePath, orig, next) {
  const bakPath = `${filePath}.bak_quota_nav`;
  if (!fs.existsSync(bakPath)) {
    fs.writeFileSync(bakPath, orig, "utf-8");
  }
  fs.writeFileSync(filePath, next, "utf-8");
}

const SVG_INSERT = `      else if (kind === 'quotaGauge') {
        svg.appendChild(mkN('path', { d: 'M12 14l4-4' }));
        svg.appendChild(mkN('path', { d: 'M3.34 19a10 10 0 1 1 17.32 0' }));
        svg.appendChild(mkN('circle', { cx: 12, cy: 14, r: 1.3, fill: 'currentColor', stroke: 'none' }));
      }
      return svg;`;

const NAV_HELPER_SNIPPET = `    const QUOTA_BOARD_PATH = '/view/mcp-app%2Fagy-quota-board_quota%2Fopen_quota_board';
    function isQuotaBoardRouteActive() {
      const p = String(win?.location?.pathname || '');
      return p.includes('agy-quota-board_quota') && p.includes('open_quota_board');
    }
    function openQuotaBoardView(ev) {
      if (ev) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
      }
      const targetUrl = QUOTA_BOARD_PATH + String(win?.location?.search || '');
      try {
        if (win?.history?.pushState) {
          if (!isQuotaBoardRouteActive()) win.history.pushState(null, '', targetUrl);
        } else if (win?.location?.assign) {
          win.location.assign(targetUrl);
        }
      } catch {
        try { win?.location?.assign?.(targetUrl); } catch {}
      }
      schedNonDiffTimer(syncQuotaBoardNav, 30);
    }
    /**
     * 当 Antigravity 因实验开关（如 pluginSidebarSection=false）隐藏原生左侧「插件 -> 账号额度监控」入口时，
     * 在侧边栏导航区自动补全一致风格的快捷入口，点击后通过原生路由跳转打开看板。
     */
    function syncQuotaBoardNav() {
      if (isDead() || !doc) return;
      const nav = qs(doc, '[data-testid="sidebar-navigation-items"]');
      const existing = doc.querySelector('.ag-cs-quota-nav');
      if (!nav) return;
      const hasNative = Array.from(doc.querySelectorAll('[data-testid="plugin-sidebar-mcp-app-item"]')).some((el) => {
        if (el.classList?.contains('ag-cs-quota-nav')) return false;
        const href = ga(el, 'href') || '';
        const txt = String(el.textContent || '');
        if (!href.includes('agy-quota-board_quota') && !txt.includes('账号额度监控') && !txt.includes('Quota Monitor')) return false;
        const r = el.getBoundingClientRect?.();
        if (!r || r.width <= 0 || r.height <= 0) return false;
        const st = win?.getComputedStyle?.(el);
        return !st || (st.display !== 'none' && st.visibility !== 'hidden');
      });
      if (hasNative) {
        if (existing) mut(() => existing.remove());
        return;
      }
      const label = getUiText('quotaBoardNav', '账号额度监控');
      const active = isQuotaBoardRouteActive();
      const baseCls = 'ag-cs-quota-nav group/sidebar-button @container/sidebar-button select-none font-normal rounded-lg py-1.5 flex-grow w-full justify-start min-w-0 gap-2 px-2.5 overflow-hidden flex items-center cursor-pointer transition-colors';
      const stateCls = active ? ' bg-sidebar-secondary text-foreground' : ' bg-transparent text-foreground hover:bg-sidebar-muted';
      if (!existing) {
        mut(() => {
          const iconWrap = mk('span', 'flex shrink-0 [&_svg]:size-4', null, mkSvgIcon('quotaGauge', 16));
          const lblSpan = mk('span', 'truncate', label);
          const link = markOwn(markNoTr(mk('a', baseCls + stateCls, null, iconWrap, lblSpan)));
          sa(link, 'href', QUOTA_BOARD_PATH);
          sa(link, 'data-testid', 'ag-prism-quota-board-nav');
          sa(link, 'data-ag-quota-nav', '1');
          sa(link, 'title', label);
          if (active) {
            sa(link, 'aria-current', 'page');
            sa(link, 'data-selected', 'true');
          }
          link.addEventListener('click', openQuotaBoardView);
          const moreWrap = qs(nav, '.ag-cs-sb-more-wrap');
          if (moreWrap && moreWrap.parentElement === nav) nav.insertBefore(link, moreWrap);
          else nav.appendChild(link);
        });
        return;
      }
      mut(() => {
        if (existing.parentElement !== nav) {
          const moreWrap = qs(nav, '.ag-cs-sb-more-wrap');
          if (moreWrap && moreWrap.parentElement === nav) nav.insertBefore(existing, moreWrap);
          else nav.appendChild(existing);
        }
        const lbl = qs(existing, '.truncate');
        if (lbl && lbl.textContent !== label) lbl.textContent = label;
        if (ga(existing, 'title') !== label) sa(existing, 'title', label);
        const wantCls = baseCls + stateCls;
        if (existing.className !== wantCls) existing.className = wantCls;
        if (active) {
          if (ga(existing, 'aria-current') !== 'page') sa(existing, 'aria-current', 'page');
          if (ga(existing, 'data-selected') !== 'true') sa(existing, 'data-selected', 'true');
        } else {
          if (ha(existing, 'aria-current')) ra(existing, 'aria-current');
          if (ha(existing, 'data-selected')) ra(existing, 'data-selected');
        }
      });
    }
`;

export function ensurePrismSidebarNav(opts = {}) {
  const rootDir = resolvePrismRootDir(opts.prismDir);
  const checkOnly = Boolean(opts.checkOnly);
  const enhancerPath = path.join(rootDir, "host-workbench-enhancer.js");
  if (!fs.existsSync(enhancerPath)) {
    return { ok: false, installed: false, message: "未找到 obsidian-prism 的 host-workbench-enhancer.js。" };
  }

  const enhOrig = fs.readFileSync(enhancerPath, "utf-8");
  const hasEnh = enhOrig.includes(MARKER);
  if (checkOnly) {
    return {
      ok: true,
      installed: hasEnh,
      message: hasEnh
        ? "obsidian-prism 左侧边栏保底入口已就绪。"
        : "obsidian-prism 尚未注入左侧边栏保底入口。",
    };
  }

  let updatedFiles = 0;

  if (!hasEnh) {
    let next = enhOrig;
    const svgAnchor = "      else if (kind === 'moreDots') for (const cx of [6, 12, 18]) svg.appendChild(mkN('circle', { cx, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }));\n      return svg;";
    if (!next.includes(svgAnchor)) {
      return { ok: false, installed: false, message: "host-workbench-enhancer.js 的图标函数结构不匹配，未做修改。" };
    }
    next = next.replace(
      svgAnchor,
      "      else if (kind === 'moreDots') for (const cx of [6, 12, 18]) svg.appendChild(mkN('circle', { cx, cy: 12, r: 1.2, fill: 'currentColor', stroke: 'none' }));\n" + SVG_INSERT,
    );

    const fbAnchor = "sidebarLessLabel: { 'zh-CN': '收起',";
    const fbIdx = next.indexOf(fbAnchor);
    if (fbIdx !== -1) {
      const lineEnd = next.indexOf("\n", fbIdx);
      if (lineEnd !== -1) {
        next =
          next.slice(0, lineEnd + 1) +
          "      quotaBoardNav: { 'zh-CN': '账号额度监控', 'zh-TW': '帳號額度監控', en: 'Quota Monitor', ja: 'クォータ監視', ko: '계정 할당량', es: 'Monitor de cuota', fr: 'Moniteur quota', de: 'Kontingent', tr: 'Kota İzleyici' },\n" +
          next.slice(lineEnd + 1);
      }
    }

    const overflowAnchor = "    function syncSidebarOverflowTools() {";
    if (!next.includes(overflowAnchor)) {
      return { ok: false, installed: false, message: "未找到 syncSidebarOverflowTools() 挂载点，未做修改。" };
    }
    next = next.replace(overflowAnchor, `${NAV_HELPER_SNIPPET}${overflowAnchor}`);

    next = next.replace(
      "win.addEventListener('keydown', onWinKeyDown);",
      "win.addEventListener('keydown', onWinKeyDown);\nwin.addEventListener('popstate', syncQuotaBoardNav);",
    );
    next = next.replace(
      "win.removeEventListener('keydown', onWinKeyDown);",
      "win.removeEventListener('keydown', onWinKeyDown); win.removeEventListener('popstate', syncQuotaBoardNav);",
    );
    next = next.replace(
      "if (isFull || flags.s || flags.r || flags.t || langChanged) syncSidebarOverflowTools();",
      "syncQuotaBoardNav();\nif (isFull || flags.s || flags.r || flags.t || langChanged) syncSidebarOverflowTools();",
    );
    next = next.replace(
      "qa(doc, '.ag-cs-code-fold-btn,.ag-cs-nav-outline-popover,.ag-cs-nav-outline-trigger,.ag-cs-sb-more-wrap').forEach((n) => n.remove());",
      "qa(doc, '.ag-cs-code-fold-btn,.ag-cs-nav-outline-popover,.ag-cs-nav-outline-trigger,.ag-cs-sb-more-wrap,.ag-cs-quota-nav').forEach((n) => n.remove());",
    );

    writeWithBackup(enhancerPath, enhOrig, next);
    updatedFiles += 1;
  }

  // 补充选中态高亮 CSS
  const stylePath = path.join(rootDir, "style.css");
  if (fs.existsSync(stylePath)) {
    const cssOrig = fs.readFileSync(stylePath, "utf-8");
    if (!cssOrig.includes("a.ag-cs-quota-nav[data-selected=\"true\"]")) {
      const cssAnchor = '[data-testid="sidebar-navigation-items"] :is(button,a):not(.ag-cs-sb-more-btn)';
      const idx = cssOrig.indexOf(cssAnchor);
      if (idx !== -1) {
        const lineEnd = cssOrig.indexOf("\n", idx);
        if (lineEnd !== -1) {
          const cssNext =
            cssOrig.slice(0, lineEnd + 1) +
            '& [data-testid="sidebar-navigation-items"] a.ag-cs-quota-nav[data-selected="true"]{background:var(--_ss)!important;color:var(--foreground)!important;box-shadow:var(--_sy)!important;font-weight:500!important}\n' +
            cssOrig.slice(lineEnd + 1);
          writeWithBackup(stylePath, cssOrig, cssNext);
          updatedFiles += 1;
        }
      }
    }
  }

  // 同步清理选择器列表，确保关闭或卸载侧边栏增强时无残留 DOM
  for (const rel of [
    path.join("src", "channels", "builders-runtime.cjs"),
    path.join("src", "channels", "teardown.cjs"),
    path.join("src", "channels", "channel-teardowns.cjs"),
  ]) {
    const targetPath = path.join(rootDir, rel);
    if (!fs.existsSync(targetPath)) continue;
    const orig = fs.readFileSync(targetPath, "utf-8");
    if (orig.includes(".ag-cs-quota-nav")) continue;
    const next = orig
      .replace(".ag-cs-sb-more-wrap,.ag-cs-mid-scroll-reticle", ".ag-cs-sb-more-wrap,.ag-cs-quota-nav,.ag-cs-mid-scroll-reticle")
      .replace(".ag-cs-diff-ctx-menu, .ag-cs-sb-more-wrap", ".ag-cs-diff-ctx-menu, .ag-cs-sb-more-wrap, .ag-cs-quota-nav");
    if (next !== orig) {
      writeWithBackup(targetPath, orig, next);
      updatedFiles += 1;
    }
  }

  return {
    ok: true,
    installed: true,
    updatedFiles,
    message:
      updatedFiles > 0
        ? `已为 obsidian-prism 注入左侧边栏保底入口（更新 ${updatedFiles} 个文件）。可运行 \`node inject.js\` 热注入或重启 Antigravity 生效。`
        : "obsidian-prism 左侧边栏保底入口已存在，无需重复注入。",
  };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("patch-prism-sidebar-nav.mjs")) {
  const checkOnly = process.argv.includes("--check");
  const res = ensurePrismSidebarNav({ checkOnly });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.ok ? 0 : 1);
}
