const DATA = __CAL_PAYLOAD__;

/* ============ 基础工具 ============ */
const DAY = 86400000, HOUR = 3600000;
const WEEK = ['周日','周一','周二','周三','周四','周五','周六'];
const GAME_TZ_OFFSET_HOURS = Number(DATA.timezoneOffsetHours ?? 8);
const GAME_TZ_OFFSET_MS = GAME_TZ_OFFSET_HOURS * HOUR;
const gameWallTime = (d) => new Date(d.getTime() + GAME_TZ_OFFSET_MS);
const nowGameTime = () => gameWallTime(new Date());
const gameDate = (year, monthIndex, day = 1) => new Date(Date.UTC(year, monthIndex, day));
const gameDayOfWeek = (d) => d.getUTCDay();
const gameYear = (d) => d.getUTCFullYear();
const gameMonth = (d) => d.getUTCMonth();
const gameDay = (d) => d.getUTCDate();
const NOW = nowGameTime();
const STATUS_TEXT = { ongoing:'进行中', upcoming:'即将开始', ended:'已结束', permanent:'常驻' };
const GAME_CODE = { arknights:'ARK', endfield:'ENDF' };

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const pad = (n) => String(n).padStart(2, '0');
const parseDate = (s) => {
  if (!s) return null;
  const raw = String(s).trim();
  const gameTime = raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (gameTime) return new Date(Date.UTC(+gameTime[1], +gameTime[2] - 1, +gameTime[3], +gameTime[4], +gameTime[5], +(gameTime[6] || 0)));
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : gameWallTime(d);
};
const startOfDay = (d) => gameDate(gameYear(d), gameMonth(d), gameDay(d));
const fmtFull = (d) => `${gameYear(d)}-${pad(gameMonth(d) + 1)}-${pad(gameDay(d))} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const fmtDate = (d) => `${gameYear(d)}-${pad(gameMonth(d) + 1)}-${pad(gameDay(d))}`;
const fmtMD = (d) => `${pad(gameMonth(d) + 1)}.${pad(gameDay(d))}`;
const fmtMDHM = (d) => `${pad(gameMonth(d) + 1)}/${pad(gameDay(d))} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
const gameShort = (id) => { const g = DATA.games.find((x) => x.id === id); return g ? (g.short || g.name) : id; };
const gameCode = (id) => GAME_CODE[id] || String(id).slice(0, 4).toUpperCase();
const catOf = (e) => e.catLabel || '活动';
const eventAccessibleName = (e) => `${e.title}，${e.gameName}，${catOf(e)}，${STATUS_TEXT[e.status]}，${fmtFull(e.s)}${e.e ? ` 至 ${fmtFull(e.e)}` : ' 起，长期开放'}`;
const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

/* ============ 类型图标：24 画布、线宽 2、平头端点、尖角、0/45/90° ============ */
const ICONS = {
  activity: '<path d="M12 3l9 9-9 9-9-9z"/><path d="M12 9.5l2.5 2.5-2.5 2.5L9.5 12z"/>',
  gacha:    '<path d="M6 3h12v18H6z"/><path d="M12 8l3 4-3 4-3-4z"/>',
  arsenal:  '<path d="M4 9h16v11H4z"/><path d="M4 9l4-5h8l4 5"/><path d="M12 4v16"/>',
  checkin:  '<path d="M4 5h16v15H4z"/><path d="M8 3v4M16 3v4"/><path d="M8 13l3 3 5-6"/>',
  update:   '<path d="M19 12a7 7 0 1 1-2-4.9"/><path d="M19 4v5h-5"/>',
  season:   '<path d="M8 4h8v6a4 4 0 0 1-8 0z"/><path d="M12 14v3M8 20h8M9 17h6"/>',
  other:    '<circle cx="12" cy="12" r="7"/>'
};
const CAT_ICON_KEY = { '活动':'activity', '寻访':'gacha', '申领':'arsenal', '签到':'checkin', '更新':'update', '赛季':'season' };
const catKey = (label) => CAT_ICON_KEY[label] || 'other';
const catIcon = (label) => {
  const key = catKey(label);
  return `<svg class="ico cat-${key}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true">${ICONS[key]}</svg>`;
};

/* ============ 数据预处理 ============ */
/* 常驻（长期开放）也纳入排期：更新节点要挂在原活动正下方，父活动不能缺位 */
const EVENTS = DATA.events.map((e) => {
  const s = parseDate(e.start);
  const en = parseDate(e.end);
  let kind, status;
  if (en) { kind = 'timed'; status = NOW < s ? 'upcoming' : (NOW > en ? 'ended' : 'ongoing'); }
  else if (s && NOW < s) { kind = 'open'; status = 'upcoming'; }
  else { kind = 'permanent'; status = 'permanent'; }
  return Object.assign({}, e, { s, e: en, kind, status });
}).filter((e) => e.s)
  .map((e, i) => Object.assign(e, { idx: i }));
const TOTAL = EVENTS.length;

/* ============ 更新节点识别与归属 ============
   规则见 docs/design.md「排期整理规范」：
   1. 数据源标 category=update，或标题以「内容更新 / 关卡更新 / 更新 / 兑换截止 / 维护 / 修复 / 调整 / 截止」收尾，
      或标题是「原活动简称·阶段名」→ 列为更新节点候选；
   2. 复刻 / 返场 / 下半 / 上半 等重新开档的独立排期不算更新节点（它们归入同系列行）；
   3. 父活动优先级：结构化 parent 字段 / 备注里的「X 的内容更新」「X 的分段」
      → 去掉更新标记后的主体同名或同核心名 → 主体各段都出现在候选标题里
      → 主体与候选标题互相包含（≥4 字）。
      候选须同游戏、非更新节点、时间窗相容（限时活动：更新时刻落在活动起止 ±2 天内；
      常驻 / 长期：不早于活动开始），同分取时间最近、开始更晚的。
   4. 挂上后改标「更新」并记 updateOf；串行 / 并行都渲染在父活动正下方子行。 */
const UPDATE_RUN_RE = /(?:复刻|返场|下半|上半|重制|重开|新篇|序章)$/;
const UPDATE_TAIL_RE = /^(.*?)((?:内容|关卡|活动|版本|系统)?更新|兑换截止|兑换关闭|维护|修复|调整|截止)$/;
function titleNorm(s) {
  return String(s || '').toLowerCase()
    .replace(/[「」『』【】《》〈〉“”"'‘’\s]/g, '')
    .replace(/[!！?？、，,。.:：;；·•・\-—–_/\\|]/g, '');
}
function titleCore(s) {
  return titleNorm(s).replace(/^(?:sidestory|story|微型故事集|故事集|限时活动|联动|合作|活动|复刻)+/, '');
}
function updateSubjectOf(title) {
  const raw = String(title || '').trim();
  if (!raw || UPDATE_RUN_RE.test(raw)) return '';
  const m = raw.match(UPDATE_TAIL_RE);
  if (!m) return '';
  const base = m[1].trim()
    .replace(/(?:活动|内容|关卡|版本|系统)$/, '')
    .replace(/[\s·•・\-—–:：]+$/, '')
    .trim();
  return base;
}
function segmentSubjectOf(title) {
  const raw = String(title || '').trim();
  if (!raw || UPDATE_RUN_RE.test(raw) || UPDATE_TAIL_RE.test(raw)) return '';
  const m = raw.match(/^(.+?)[·•・]([^·•・]+)$/);
  if (!m) return '';
  const base = m[1].trim();
  if (!base || /^[「『【“《]/.test(base)) return '';
  return base;
}
function nameParts(base) {
  return String(base || '').split(/[·•・：:]/)
    .map((p) => titleNorm(p).replace(/^(?:sidestory|story)/, ''))
    .filter((p) => p.length >= 2);
}
function parentMatchScore(base, p) {
  const b = titleNorm(base), bc = titleCore(base);
  if (b.length < 2) return 0;
  const pc = titleNorm(p.title), pcore = titleCore(p.title);
  if (b === pc || b === pcore || bc === pc || bc === pcore) return 400 + Math.max(b.length, bc.length);
  const parts = nameParts(base);
  if (parts.length >= 2 && parts.every((x) => pc.includes(x) || pcore.includes(x))) {
    return 250 + parts.reduce((n, x) => n + x.length, 0) + (pc.includes(b) || pcore.includes(bc) ? 30 : 0);
  }
  if (b.length >= 4 && (pc.includes(b) || pcore.includes(b))) return 120 + b.length * 2;
  if (bc.length >= 4 && (pc.includes(bc) || pcore.includes(bc))) return 115 + bc.length * 2;
  if (pcore.length >= 4 && (b.includes(pcore) || bc.includes(pcore))) return 100 + pcore.length * 2;
  if (pc.length >= 4 && (b.includes(pc) || bc.includes(pc))) return 95 + pc.length * 2;
  return 0;
}
function parentTimeGapDays(c, p) {
  const t = c.s.getTime(), ps = p.s.getTime();
  if (p.e) {
    const pe = p.e.getTime();
    if (t < ps) return (ps - t) / DAY;
    if (t > pe) return (t - pe) / DAY;
    return 0;
  }
  return t < ps ? (ps - t) / DAY : 0;
}
function findUpdateParent(c, base, mode, pool) {
  const sameGame = pool.filter((p) => p !== c && p.game === c.game);
  const hints = [];
  if (c.parent) hints.push(String(c.parent));
  const note = String(c.note || '');
  let m = note.match(/^(.+?)\s*的内容更新(?:\s*[；;].*)?$/);
  if (m) hints.push(m[1]);
  m = note.match(/^(.+?)\s*的分段(?:\s*[；;].*)?$/);
  if (m) hints.push(m[1]);
  for (const h of hints) {
    const hn = titleNorm(h), hc = titleCore(h);
    const cands = sameGame.filter((p) => {
      const kn = titleNorm(p.title), kc = titleCore(p.title);
      return kn === hn || kc === hn || kn === hc || kc === hc;
    }).filter((p) => (mode === 'segment'
      ? (!!p.e && p.s.getTime() <= c.s.getTime() && c.s.getTime() <= p.e.getTime())
      : parentTimeGapDays(c, p) <= 2));
    if (cands.length) {
      cands.sort((a, b) => (parentTimeGapDays(c, a) - parentTimeGapDays(c, b)) || (b.s - a.s));
      return cands[0];
    }
  }
  if (!base) return null;
  if (mode === 'segment') {
    const sn = titleNorm(base);
    if (sn.length < 2) return null;
    const cands = sameGame.filter((p) => {
      const kn = titleNorm(p.title), kc = titleCore(p.title);
      return (kn === sn || kc === sn) && !!p.e
        && p.s.getTime() <= c.s.getTime() && c.s.getTime() <= p.e.getTime();
    });
    cands.sort((a, b) => b.s - a.s);
    return cands[0] || null;
  }
  let best = null, bestScore = 0, bestGap = Infinity;
  for (const p of sameGame) {
    const sc = parentMatchScore(base, p);
    if (sc < 100) continue;
    const gap = parentTimeGapDays(c, p);
    if (p.e ? gap > 2 : gap > 1) continue;
    if (sc > bestScore || (sc === bestScore && (gap < bestGap || (gap === bestGap && p.s > best.s)))) {
      best = p; bestScore = sc; bestGap = gap;
    }
  }
  return best;
}
function markUpdateNodes() {
  const sureNode = new Set();
  EVENTS.forEach((e) => { if (e.category === 'update' || updateSubjectOf(e.title)) sureNode.add(e.id); });
  const pool = EVENTS.filter((e) => !sureNode.has(e.id));
  EVENTS.forEach((e) => {
    let base = '', mode = '';
    if (e.category === 'update') mode = 'subject';
    base = updateSubjectOf(e.title);
    if (base) mode = 'subject';
    else if (!mode) {
      base = segmentSubjectOf(e.title);
      if (base) mode = 'segment';
    }
    if (!mode) return;
    const parent = findUpdateParent(e, base, mode, pool);
    if (!parent) {
      if (e.category === 'update') e.catLabel = '更新';
      return;
    }
    e.updateOf = parent.id;
    e.catLabel = '更新';
  });
}

/* 系列名（同类项目归纳）：
   有引号段取首个引号内容并截到内部 ·/： 前的变体主名，否则取开头到第一个分隔符（# ： · － 空格等）的主名；
   先去掉 SideStory / 故事集 / 限时活动 / 联动 等修饰前缀。
   同游戏 + 同类型 + 同系列键归为一组，串行模式里按时间非重叠贪心排道，首尾相接排同一行。 */
function seriesKeyOf(title) {
  let t = String(title || '').trim();
  t = t.replace(/^(?:(?:SideStory|故事集|微型故事集|限时活动|联动|合作)\s*[:：\-]?\s*)+/i, '');
  let name = '';
  const q = t.match(/^[「『【“]([^」』】”]+)[」』】”]/);
  if (q) {
    name = q[1].split(/[·•・：:－\-—–]/)[0];
  } else if (t.startsWith('《')) {
    const work = t.match(/^《([^》]+)》/);
    name = work ? work[1] : t;
  } else {
    const lead = t.match(/^[^#：:·•・\-—–－（(\s「『【“《]+/);
    name = lead ? lead[0] : t;
  }
  let key = titleNorm(name);
  if (key.length < 2) key = titleNorm(t);
  return key || titleNorm(String(title || ''));
}
function assignSeriesKeys() {
  EVENTS.forEach((e) => { e.seriesKey = seriesKeyOf(e.title); });
}
markUpdateNodes();
assignSeriesKeys();

const CAT_ORDER = DATA.categoryOrder || [];
const CAT_LABELS = Array.from(new Set(EVENTS.map(catOf))).sort((a, b) => {
  const ia = CAT_ORDER.indexOf(a), ib = CAT_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b, 'zh');
});

const state = { game:'all', cat:'all', status:'all', q:'', view:'serial' };
let lastFocus = null;

/* ============ 文案 ============ */
function relLabel(e) {
  const nowT = NOW.getTime();
  if (e.status === 'permanent') return '长期开放';
  if (!e.e) {
    const w = e.s.getTime() - nowT;
    return w <= 0 ? '长期开放' : (w <= DAY ? `${Math.max(1, Math.round(w / HOUR))} 小时后开放` : `${Math.ceil(w / DAY)} 天后开放`);
  }
  if (e.status === 'ended') return '已结束';
  if (e.status === 'upcoming') {
    const w = e.s.getTime() - nowT;
    return w <= DAY ? `${Math.max(1, Math.round(w / HOUR))} 小时后开始` : `${Math.ceil(w / DAY)} 天后开始`;
  }
  const rem = e.e.getTime() - nowT;
  return rem <= DAY ? `${Math.max(1, Math.round(rem / HOUR))} 小时后结束` : `剩 ${Math.ceil(rem / DAY)} 天`;
}
function relMini(e) {
  const nowT = NOW.getTime();
  if (e.status === 'permanent') return '长期';
  if (!e.e) {
    const w = e.s.getTime() - nowT;
    if (w <= 0) return '长期';
    return w <= DAY ? `${Math.max(1, Math.round(w / HOUR))} 时` : `${Math.ceil(w / DAY)} 天`;
  }
  if (e.status === 'ended') return '已结束';
  if (e.status === 'upcoming') {
    const w = e.s.getTime() - nowT;
    return w <= DAY ? `${Math.max(1, Math.round(w / HOUR))} 时` : `${Math.ceil(w / DAY)} 天`;
  }
  const rem = e.e.getTime() - nowT;
  return rem <= DAY ? `${Math.max(1, Math.round(rem / HOUR))} 时` : `剩 ${Math.ceil(rem / DAY)} 天`;
}
const isUrgent = (e) => e.status === 'ongoing' && e.e && (e.e.getTime() - NOW.getTime()) <= 3 * DAY;
function progressOf(e) {
  if (!e.s || !e.e) return null;
  const total = e.e.getTime() - e.s.getTime();
  if (total <= 0) return null;
  return Math.max(0, Math.min(1, (NOW.getTime() - e.s.getTime()) / total));
}
function durationText(e) {
  if (!e.s || !e.e) return '';
  const ms = e.e.getTime() - e.s.getTime();
  const days = Math.floor(ms / DAY);
  const hours = Math.round((ms % DAY) / HOUR);
  if (days && hours) return `${days} 天 ${hours} 小时`;
  if (days) return `${days} 天`;
  return `${Math.max(1, hours)} 小时`;
}
function matchQ(e) {
  const q = state.q.trim().toLowerCase();
  if (!q) return true;
  return [e.title, catOf(e), e.note, e.gameName, STATUS_TEXT[e.status]].some((t) => String(t || '').toLowerCase().includes(q));
}
const inScope = (e) => (state.game === 'all' || e.game === state.game) && (state.cat === 'all' || catOf(e) === state.cat);
function visibleTimed() {
  return EVENTS.filter((e) => inScope(e) && (state.status === 'all' || e.status === state.status) && matchQ(e));
}
const hasFilter = () => state.game !== 'all' || state.cat !== 'all' || state.status !== 'all' || state.q.trim() !== '';

function updateHierarchy(list) {
  const visibleIds = new Set(list.map((e) => e.id));
  const childMap = new Map();
  const attachedIds = new Set();
  list.forEach((e) => {
    if (e.updateOf && visibleIds.has(e.updateOf)) {
      if (!childMap.has(e.updateOf)) childMap.set(e.updateOf, []);
      childMap.get(e.updateOf).push(e);
      attachedIds.add(e.id);
    }
  });
  return { childMap, attachedIds };
}

/* ============ 主题：整页交叉淡化一次 ============ */
function commitTheme(mode) {
  document.documentElement.classList.toggle('dark', mode === 'dark');
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'dark' ? '#141414' : '#ffffff');
}
function applyTheme(mode, animate) {
  if (animate && !reducedMotion() && document.startViewTransition) {
    try { document.startViewTransition(() => commitTheme(mode)); return; } catch (err) { /* 不支持就照旧直接切 */ }
  }
  commitTheme(mode);
}
function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem('gcal-theme'); } catch (err) { /* 隐私模式下忽略 */ }
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const mode = saved === 'dark' || saved === 'light' ? saved : (prefersDark ? 'dark' : 'light');
  commitTheme(mode);
  if (!saved && window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (ev) => applyTheme(ev.matches ? 'dark' : 'light', true));
  }
}
function toggleTheme() {
  const next = document.documentElement.classList.contains('dark') ? 'light' : 'dark';
  applyTheme(next, true);
  try { localStorage.setItem('gcal-theme', next); } catch (err) { /* ignore */ }
}

/* ============ 滚动数字：0 → 终值，先快后慢，600ms，只播一次 ============ */
function rollNumber(el, to) {
  if (reducedMotion()) { el.textContent = String(to); return; }
  const t0 = performance.now(), dur = 600;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const eased = 1 - Math.pow(1 - k, 3);
    el.textContent = String(Math.round(to * eased));
    if (k < 1) requestAnimationFrame(step); else el.textContent = String(to);
  };
  requestAnimationFrame(step);
}

/* ============ 顶部 ============ */
function freshness() {
  const t = parseDate(DATA.fetchedAtIso);
  if (!t) return { text: '数据时间未知', stale: true };
  const hours = Math.round((NOW.getTime() - t.getTime()) / HOUR);
  if (hours < 1) return { text: '数据刚刚更新', stale: false };
  if (hours < 24) return { text: `数据更新于 ${hours} 小时前`, stale: false };
  return { text: `数据已 ${Math.floor(hours / 24)} 天未更新`, stale: true };
}
let statsRolled = false;
function renderHero() {
  const names = DATA.games.map((g) => g.short || g.name).join(' / ');
  document.title = `ORIGINIUM CALENDAR · ${names}`;
  $('#pageTitle').innerHTML = `<span class="h1-name"><span class="br">[</span>ORIGINIUM CALENDAR<span class="br">]</span></span><span class="h1-tag">活动日历</span>`;
  $('#heroRev').textContent = `REV ${gameYear(NOW)}.${pad(gameMonth(NOW) + 1)}`;
  $('#subtitle').innerHTML =
    `<span class="today-chip">今天 <b>${fmtMD(NOW)}</b> ${WEEK[gameDayOfWeek(NOW)]}</span>` +
    `<span>${esc(names)}</span><span>·</span><span>共 <span class="num">${TOTAL}</span> 项排期</span>`;
  const f = freshness();
  const el = $('#fresh');
  el.className = 'fresh' + (f.stale ? ' stale' : '');
  el.innerHTML = `<i></i><span>${esc(f.text)}</span>`;
  el.title = `缓存快照抓取于 ${DATA.updatedAt}`;
  renderStats();
}
function renderStats() {
  const scope = EVENTS.filter(inScope);
  const counts = { ongoing:0, upcoming:0, ended:0, permanent:0 };
  scope.forEach((e) => { counts[e.status] = (counts[e.status] || 0) + 1; });
  const defs = [
    { label:'全部排期', n: scope.length, key:true },
    { label:'进行中', n: counts.ongoing },
    { label:'即将开始', n: counts.upcoming },
    { label:'常驻', n: counts.permanent },
    { label:'已结束', n: counts.ended }
  ];
  const first = !statsRolled;
  statsRolled = true;
  $('#stats').innerHTML = defs.map((d) =>
    `<div class="stat${d.key ? ' is-key' : ''}">
      <p class="micro"><span class="sl">//</span> ${d.label}</p>
      <p class="stat-val"><span class="stat-num" data-n="${d.n}">${d.n}</span><span class="stat-unit">项</span></p>
    </div>`).join('');
  if (first) $$('#stats .stat-num').forEach((el) => rollNumber(el, +el.dataset.n));
}

/* ============ 筛选控件 ============ */
let segKey = null;
function renderControls() {
  const perGame = {};
  DATA.games.forEach((g) => { perGame[g.id] = EVENTS.filter((e) => e.game === g.id).length; });
  let html = `<button class="seg-btn ${state.game === 'all' ? 'active' : ''}" data-game="all" type="button" aria-pressed="${state.game === 'all'}">全部 <span class="cnt">${TOTAL}</span></button>`;
  html += DATA.games.map((g) =>
    `<button class="seg-btn ${state.game === g.id ? 'active' : ''}" data-game="${esc(g.id)}" type="button" aria-pressed="${state.game === g.id}"><i class="gmark game-${esc(g.id)}"></i>${esc(g.short || g.name)} <span class="cnt">${perGame[g.id] || 0}</span></button>`
  ).join('');
  $('#gameSeg').innerHTML = html;
  syncSegIndicator(state.game);

  const scope = EVENTS.filter((e) => state.game === 'all' || e.game === state.game);
  const catCount = {};
  scope.forEach((e) => { catCount[catOf(e)] = (catCount[catOf(e)] || 0) + 1; });
  const cats = CAT_LABELS.filter((c) => catCount[c]);
  $('#catChips').innerHTML = `<span class="chip-label">// 类型</span>` +
    `<button class="chip ${state.cat === 'all' ? 'active' : ''}" data-cat="all" type="button">全部</button>` +
    cats.map((c) => `<button class="chip cat-${catKey(c)} ${state.cat === c ? 'active' : ''}" data-cat="${esc(c)}" type="button" title="${esc(c)}">${catIcon(c)}${esc(c)} <span class="cnt">${catCount[c]}</span></button>`).join('');

  const stCount = { ongoing:0, upcoming:0, ended:0, permanent:0 };
  scope.forEach((e) => { stCount[e.status] = (stCount[e.status] || 0) + 1; });
  $('#statusChips').innerHTML = `<span class="chip-label">// 状态</span>` +
    `<button class="chip ${state.status === 'all' ? 'active' : ''}" data-st="all" type="button">全部</button>` +
    ['ongoing','upcoming','permanent','ended'].map((k) =>
      `<button class="chip ${state.status === k ? 'active' : ''}" data-st="${k}" type="button">${STATUS_TEXT[k]} <span class="cnt">${stCount[k]}</span></button>`).join('');

  $$('#viewSeg .seg-btn').forEach((b) => {
    const active = b.dataset.view === state.view;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  const wrap = $('#searchWrap');
  wrap.classList.toggle('has-val', !!state.q);
  $('#searchClear').hidden = !state.q;
}
/* 选中指示：同一块墨底滑过去；只有「换了一项」才滑 */
function syncSegIndicator(key) {
  const seg = $('#gameSeg');
  const act = $('.seg-btn.active', seg);
  if (!act) return;
  const changed = segKey !== null && segKey !== key;
  segKey = key;
  if (!changed) seg.classList.remove('is-ready');
  seg.style.setProperty('--ind-x', act.offsetLeft + 'px');
  seg.style.setProperty('--ind-w', act.offsetWidth + 'px');
  if (changed) requestAnimationFrame(() => seg.classList.add('is-ready'));
}

/* ============ 近期关注 ============ */
function renderRadar() {
  const nowT = NOW.getTime();
  const ends = [], starts = [];
  EVENTS.forEach((e) => {
    if (!e.s) return;
    if (e.status === 'ongoing' && e.e) {
      const rem = e.e.getTime() - nowT;
      if (rem > 0 && rem <= 7 * DAY) ends.push({ e, at: e.e.getTime(), rem });
    } else if (e.status === 'upcoming') {
      const w = e.s.getTime() - nowT;
      if (w > 0 && w <= 14 * DAY) starts.push({ e, at: e.s.getTime(), wait: w });
    }
  });
  ends.sort((a, b) => a.at - b.at);
  starts.sort((a, b) => a.at - b.at);

  $('#radarTag').textContent = `${ends.length} 项截止 · ${starts.length} 项开启`;
  $('#radarHint').textContent = `全部游戏 · 未来 7 天要截止、14 天内要开启的活动，按时间从近到远。点击任意一项查看详情。`;

  const col = (title, sub, items, kind) => {
    const head = `<div class="rd-head"><span class="rd-title">${title}</span><span class="rd-n">${items.length}</span><span class="rd-sub">${sub}</span></div>`;
    if (!items.length) {
      return `<div class="rd-col">${head}<div class="rd-empty">这段时间没有${kind === 'end' ? '要截止' : '要开启'}的活动。</div></div>`;
    }
    const rows = items.slice(0, 5).map((it) => {
      const e = it.e;
      const urgent = kind === 'end' && it.rem <= 3 * DAY;
      const big = kind === 'end'
        ? (it.rem <= DAY ? `<b>${Math.max(1, Math.round(it.rem / HOUR))}</b><small>小时后截止</small>` : `<b>${Math.ceil(it.rem / DAY)}</b><small>天后截止</small>`)
        : (it.wait <= DAY ? `<b>${Math.max(1, Math.round(it.wait / HOUR))}</b><small>小时后开启</small>` : `<b>${Math.ceil(it.wait / DAY)}</b><small>天后开启</small>`);
      const when = kind === 'end' ? `${fmtMDHM(e.e)} 截止` : `${fmtMDHM(e.s)} 开启`;
      const p = kind === 'end' ? progressOf(e) : null;
      return `<button class="rd-item cat-${catKey(catOf(e))} ${urgent ? 'urgent' : ''}" type="button" data-i="${e.idx}" title="${esc(e.title)}">
        <span class="rd-when">${big}</span>
        <span class="rd-main">
          <span class="rd-title">${esc(e.title)}</span>
          <span class="rd-meta"><i class="gmark game-${esc(e.game)}"></i><span class="gcode">${esc(gameCode(e.game))}</span><span class="sep">·</span>${catIcon(catOf(e))}<span>${esc(catOf(e))}</span><span class="sep">·</span><span class="num">${when}</span></span>
        </span>
        ${p !== null ? `<span class="rd-prog"><i style="width:${(p * 100).toFixed(1)}%"></i></span>` : ''}
      </button>`;
    }).join('');
    const more = items.length > 5
      ? `<button class="rd-more" type="button">查看全部 ${items.length} 项<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true"><path d="M5 5l14 14M19 7v12H7"/></svg></button>`
      : '';
    return `<div class="rd-col">${head}<div class="rd-list">${rows}</div>${more}</div>`;
  };
  $('#radar').innerHTML =
    col('即将截止', '未来 7 天', ends, 'end') +
    col('即将开启', '未来 14 天', starts, 'start');
}

/* ============ 排期 ============ */
/* 近期活动列表：只显示「时间点为一个月前的日期及之后」的活动。
   时间轴（串行 / 并行）展示全部活动，但只渲染当前视野内的条目。 */
const RECENT_CUTOFF = (() => {
  const d = startOfDay(NOW);
  d.setUTCMonth(gameMonth(d) - 1);
  return d.getTime();
})();
function inRecentList(e) {
  return (e.e || e.s).getTime() >= RECENT_CUTOFF;
}

function renderTimeline() {
  const list = visibleTimed();
  const isGantt = state.view === 'gantt' || state.view === 'serial';
  const viewList = isGantt ? list : list.filter(inRecentList);
  const hiddenRecent = list.length - viewList.length;
  $('#timelineTag').textContent = isGantt
    ? `${list.length} 项`
    : (hiddenRecent ? `近一月 ${viewList.length} / 共 ${list.length} 项` : `${viewList.length} 项`);
  $('#timelineCard').classList.toggle('view-list', !isGantt);
  $$('#viewSeg .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));

  if (!list.length) {
    timelineMount = null;
    $('#ganttScroll').hidden = true; $('#gantt').innerHTML = '';
    $('#listView').hidden = true; $('#listView').innerHTML = '';
    $('#timelineEmpty').hidden = false;
    const q = state.q.trim();
    $('#timelineEmpty').innerHTML = `<b>${q ? `没有找到「${esc(q)}」` : '当前筛选下没有活动'}</b>` +
      (hasFilter() ? '可以放宽筛选条件，或点下面的按钮重置。' : '数据源暂时没有可展示的排期。') +
      (hasFilter() ? `<div><button class="btn btn--sm" type="button" data-reset="1">清除筛选</button></div>` : '');
    $('#timelineHint').textContent = '暂无内容';
    $('#todayBtn').disabled = true;
    return;
  }
  if (!isGantt && !viewList.length) {
    // 当前筛选只剩一个月以前的历史：列表不展示，引导去时间轴
    timelineMount = null;
    $('#ganttScroll').hidden = true; $('#gantt').innerHTML = '';
    $('#listView').hidden = true; $('#listView').innerHTML = '';
    $('#timelineEmpty').hidden = false;
    $('#timelineEmpty').innerHTML = `<b>近一个月内没有活动</b>` +
      `当前筛选有 ${list.length} 项更早的历史记录，切到时间轴视图可以左右平移查看全部。` +
      `<div><button class="btn btn--sm" type="button" data-view-serial="1">切到时间轴视图</button></div>`;
    $('#timelineHint').textContent = '近期活动列表只包含近一个月内结束及未来的活动';
    $('#todayBtn').disabled = true;
    return;
  }
  $('#timelineEmpty').hidden = true;
  if (isGantt) {
    $('#listView').hidden = true; $('#listView').innerHTML = '';
    $('#ganttScroll').hidden = false;
    mountTimeline(list);
  } else {
    timelineMount = null;
    $('#ganttScroll').hidden = true; $('#gantt').innerHTML = '';
    $('#listView').hidden = false;
    $('#todayBtn').disabled = true;
    renderList(viewList, hiddenRecent);
  }
}

/* ── 时间轴几何：覆盖全部活动与今天的固定域，像素/天固定 ───── */
const TL_DW = () => (window.matchMedia && window.matchMedia('(max-width:640px)').matches ? 22 : 28);
let timelineMount = null;   // { view, list, labelW, G, sig }
let pendingDate = null;     // 日历选中的日期：挂载时直接滚到该位置
let scrollAnim = 0;

function timelineDomain() {
  let minS = NOW.getTime(), maxE = NOW.getTime();
  EVENTS.forEach((e) => {
    const s = e.s.getTime();
    const en = e.e ? e.e.getTime() : s;
    if (s < minS) minS = s;
    if (en > maxE) maxE = en;
  });
  const todayStart = startOfDay(NOW).getTime();
  const vsMs = startOfDay(new Date(Math.min(minS, todayStart))).getTime() - DAY;
  const veMs = startOfDay(new Date(Math.max(maxE, todayStart))).getTime() + 2 * DAY;
  const totalDays = Math.max(1, Math.round((veMs - vsMs) / DAY));
  const dw = TL_DW();
  const W = totalDays * dw;
  return { vsMs, veMs, totalDays, dw, W, todayX: (NOW.getTime() - vsMs) / DAY * dw };
}

function setScrollX(x, animate) {
  const sc = $('#ganttScroll');
  const max = Math.max(0, sc.scrollWidth - sc.clientWidth);
  const to = Math.max(0, Math.min(max, x));
  if (scrollAnim) cancelAnimationFrame(scrollAnim);
  const from = sc.scrollLeft;
  if (!animate || reducedMotion() || Math.abs(to - from) > 2600) {
    sc.scrollLeft = to;
    if (timelineMount) paintTimeline(true);
    return;
  }
  const t0 = performance.now(), dur = 300;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const ease = 1 - Math.pow(1 - k, 3);
    sc.scrollLeft = from + (to - from) * ease;
    if (k < 1) scrollAnim = requestAnimationFrame(step);
    else { scrollAnim = 0; paintTimeline(true); }
  };
  scrollAnim = requestAnimationFrame(step);
}
function scrollToToday(animate) {
  if (!timelineMount) return;
  const sc = $('#ganttScroll');
  const viewW = Math.max(120, sc.clientWidth - timelineMount.labelW);
  setScrollX(timelineMount.G.todayX - viewW * 0.35, animate);
}
function scrollToDate(d, animate) {
  if (!timelineMount) return;
  const sc = $('#ganttScroll');
  const G = timelineMount.G;
  const viewW = Math.max(120, sc.clientWidth - timelineMount.labelW);
  const x = (startOfDay(d).getTime() - G.vsMs) / DAY * G.dw;
  setScrollX(x - viewW * 0.12, animate);
}

function mountTimeline(list) {
  const gantt = $('#gantt');
  const isSerial = state.view === 'serial';
  const labelW = isSerial ? 0 : (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--label-w')) || 280);
  const prevView = timelineMount ? timelineMount.view : null;
  const G = timelineDomain();
  gantt.style.setProperty('--dw', G.dw + 'px');
  gantt.style.width = (labelW + G.W) + 'px';
  timelineMount = { view: state.view, list, labelW, G, sig: '' };

  /* 先画一次让容器有内容可滚动，再定位：首次挂载定位到今天，日历选日定位到所选日期 */
  const targetDate = pendingDate;
  pendingDate = null;
  paintTimeline(true);
  if (targetDate) scrollToDate(targetDate, false);
  else if (prevView === null || prevView === 'list') scrollToToday(false);
  $('#todayBtn').disabled = false;
}

function timelineViewRange() {
  const m = timelineMount, sc = $('#ganttScroll'), G = m.G;
  const viewW = Math.max(60, sc.clientWidth - m.labelW);
  const px0 = sc.scrollLeft, px1 = sc.scrollLeft + viewW;
  const i0 = Math.max(0, Math.min(G.totalDays - 1, Math.floor(px0 / G.dw)));
  const i1 = Math.max(i0, Math.min(G.totalDays - 1, Math.ceil(px1 / G.dw)));
  return { px0, px1, viewW, i0, i1, sig: i0 + ':' + i1 };
}

const eventInRange = (e, t0, t1) => {
  const s = e.s.getTime();
  if (s > t1) return false;
  // 常驻活动按开始时刻的时间节点展示：起点滑出视野即隐藏，不再横贯整段时间轴
  if (!e.e) return e.kind === 'permanent' ? s >= t0 : true;
  return e.e.getTime() >= t0;
};

function paintTimeline(force) {
  const m = timelineMount;
  if (!m) return;
  const sc = $('#ganttScroll'), gantt = $('#gantt');
  const V = timelineViewRange();
  syncGanttWidth(m, gantt);
  if (!force && V.sig === m.sig) { updateTimelineHint(V); return; }
  m.sig = V.sig;
  const G = m.G;
  const t0 = G.vsMs + (V.px0 / G.dw) * DAY;
  const t1 = G.vsMs + (V.px1 / G.dw) * DAY;
  const visList = m.list.filter((e) => eventInRange(e, t0, t1));
  if (m.view === 'serial') paintSerial(visList, G, V, t0, t1);
  else paintGantt(visList, G, V, t0, t1);
  gantt.classList.toggle('is-scrolled', sc.scrollLeft > 2);
  updateTimelineHint(V);
}
/* 窗口缩放后同步总宽 */
function syncGanttWidth(m, gantt) {
  const want = m.labelW + m.G.W;
  if (Math.abs((parseFloat(gantt.style.width) || 0) - want) > 0.5) gantt.style.width = want + 'px';
}

function updateTimelineHint(V) {
  const m = timelineMount;
  if (!m) return;
  const G = m.G;
  const a = new Date(G.vsMs + V.i0 * DAY), b = new Date(G.vsMs + V.i1 * DAY);
  const order = m.view === 'serial' ? '按活动类型排列' : '按开始时间排列';
  $('#timelineHint').textContent = `${order} · 视野 ${fmtDate(a)} → ${fmtDate(b)} · 滚轮左右平移时间轴，只加载视野内的活动 · 底黄线为已过进度，红底为 3 天内截止 · 点击任意一行查看详情`;
}

/* 表头：轴条 + 日号 + 日期锚；只生成视野内的格子与引线 */
function headHtml(G, labelW, V) {
  const { vsMs, dw, W } = G;
  const todayStart = startOfDay(NOW).getTime();
  let ov = '';
  const anchors = [];
  for (let i = V.i0; i <= V.i1; i++) {
    const d = new Date(vsMs + i * DAY);
    if (i === 0 || gameDay(d) === 1) anchors.push({ i, d, today:d.getTime() === todayStart });
  }
  const ti = Math.round((todayStart - vsMs) / DAY);
  if (ti >= V.i0 && ti <= V.i1 && !anchors.some((a) => a.i === ti)) {
    anchors.push({ i: ti, d: new Date(todayStart), today:true });
  }
  anchors.sort((a, b) => a.i - b.i);
  anchors.forEach((a) => { ov += `<i class="ov-lead" style="left:${a.i * dw}px"></i>`; });

  const anchorIdx = new Set(anchors.map((a) => a.i));
  let h = `<div class="g-overlay" style="left:${labelW}px;width:${W}px">${ov}</div>`;
  h += `<div class="g-row g-head">` +
       (labelW ? `<div class="g-label head-label">// 活动</div>` : '') +
       `<div class="g-track head-track" style="width:${W}px"><div class="axis"></div>`;
  const step = Math.max(1, Math.ceil(22 / dw));
  for (let i = V.i0; i <= V.i1; i++) {
    if (anchorIdx.has(i)) continue;
    if (i % step !== 0) continue;
    const d = new Date(vsMs + i * DAY);
    const wk = gameDayOfWeek(d) === 0 || gameDayOfWeek(d) === 6;
    h += `<div class="t-day${wk ? ' wk' : ''}" style="left:${i * dw}px;width:${dw}px">${gameDay(d)}</div>`;
  }
  anchors.forEach((a) => {
    h += `<div class="t-anchor${a.today ? ' is-today' : ''}" style="left:${a.i * dw}px">${fmtMD(a.d)}</div>`;
  });
  h += `</div></div>`;
  return h;
}

function groupMini(rows) {
  const cnt = { ongoing:0, upcoming:0, ended:0 };
  rows.forEach((e) => { cnt[e.status] = (cnt[e.status] || 0) + 1; });
  return ['ongoing','upcoming','ended'].filter((k) => cnt[k])
    .map((k) => `<span>${STATUS_TEXT[k]} ${cnt[k]}</span>`).join('');
}
const groupName = (g, rows) =>
  `<span class="g-name"><i class="gmark game-${esc(g.id)}"></i>${esc(g.name)}<span class="gcode">${esc(gameCode(g.id))}</span><em>${rows.length} 项</em><span class="g-mini">${groupMini(rows)}</span></span>`;

const EMPTY_VIEW_TEXT = '// 此时间段无活动 · 滚轮左右平移';

function paintGantt(visList, G, V, t0, t1) {
  const gantt = $('#gantt');
  const labelW = timelineMount.labelW;
  const { vsMs, veMs, dw, W, todayX } = G;

  let h = headHtml(G, labelW, V);
  if (!visList.length) {
    h += `<div class="g-row g-none"><div class="g-label"><span class="head-label">${EMPTY_VIEW_TEXT}</span></div>` +
         `<div class="g-track" style="width:${W}px"></div></div>`;
  }

  const { childMap, attachedIds } = updateHierarchy(visList);
  const byStart = (a, b) => (a.s - b.s) || ((a.e || a.s) - (b.e || b.s));
  const groups = DATA.games.map((g) => ({ g, rows: visList.filter((e) => e.game === g.id) })).filter((x) => x.rows.length);

  for (const { g, rows } of groups) {
    const ordered = [];
    rows.filter((e) => !attachedIds.has(e.id)).sort(byStart).forEach((e) => {
      ordered.push(e);
      const kids = childMap.get(e.id);
      if (kids) kids.slice().sort(byStart).forEach((k) => ordered.push(k));
    });
    h += `<div class="g-row g-group"><div class="g-label">${groupName(g, rows)}</div>` +
      `<div class="g-track" style="width:${W}px"></div></div>`;

    for (const e of ordered) {
      const isSub = attachedIds.has(e.id);
      const key = catKey(catOf(e));
      const sT = e.s.getTime();
      const eT = e.e ? e.e.getTime() : (e.kind === 'permanent' ? sT : veMs);
      const clipped = sT < t0 - 1;
      let left = (sT - vsMs) / DAY * dw;
      let width = (eT - sT) / DAY * dw;
      // 常驻和已结束的零时长条目一样，只占开始时刻的一个时间节点
      if (e.kind === 'open') {
        width = Math.max(14, (veMs - sT) / DAY * dw - 6);
      } else if (width < 10) {
        left = left + width / 2 - 5;
        width = 10;
      }
      let txt = '';
      if (width >= 86 && e.status !== 'ended') txt = relLabel(e);
      else if (width >= 130 && e.status === 'ended') txt = '已结束';
      const tail = e.e ? `${fmtMDHM(e.e)} 截止` : (e.status === 'permanent' ? `${fmtMDHM(e.s)} 起` : '长期开放');
      let progW = null;
      if (e.status === 'ongoing' && e.e) {
        progW = Math.max(0, Math.min(width, todayX - left));
      }
      const urgent = isUrgent(e);
      h += `<div class="g-row g-item cat-${key} st-${e.status}${isSub ? ' g-sub' : ''}" data-i="${e.idx}" tabindex="0" role="button" aria-label="${esc(eventAccessibleName(e))}">
        <div class="g-label">
          <div class="r-head"><span class="r-ico">${catIcon(catOf(e))}</span><span class="r-title"><span class="r-txt" title="${esc(e.title)}">${isSub ? '<span class="r-branch">↳</span>' : ''}${esc(e.title)}</span></span></div>
          <div class="r-meta"><span class="m-rel">${esc(relLabel(e))}</span><span class="sep">·</span><span>${esc(catOf(e))}</span>${tail ? `<span class="sep">·</span><span class="num">${tail}</span>` : ''}</div>
        </div>
        <div class="g-track" style="width:${W}px">
          <div class="bar cat-${key} state-${e.status} kind-${e.kind}${clipped ? ' clip-left' : ''}${urgent ? ' urgent' : ''}" data-i="${e.idx}"
               style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px">${progW !== null ? `<i class="bar-prog" style="width:${progW.toFixed(1)}px"></i>` : ''}${txt ? `<span>${esc(txt)}</span>` : ''}</div>
        </div>
      </div>`;
    }
  }

  gantt.innerHTML = h + `<div class="today-line g-today" style="left:${(labelW + todayX).toFixed(1)}px"></div>`;
}

/* ============ 时间轴串行 ============ */
function paintSerial(visList, G, V, t0, t1) {
  const gantt = $('#gantt');
  const { vsMs, veMs, dw, W, todayX } = G;

  let h = headHtml(G, 0, V);

  const barOf = (e) => {
    const sT = e.s.getTime();
    const eT = e.e ? e.e.getTime() : (e.kind === 'permanent' ? sT : veMs);
    const clipped = sT < t0 - 1;
    const zero = !!e.e && eT <= sT;
    let left = (sT - vsMs) / DAY * dw;
    let width = (eT - sT) / DAY * dw;
    // 常驻活动与零时长更新节点采用同一套时间节点式展示（菱形节点 + 说明标签）
    const pointLike = zero || e.kind === 'permanent' || (e.kind === 'timed' && !clipped && width < 44);
    if (e.kind === 'open') {
      width = Math.max(14, (veMs - sT) / DAY * dw - 6);
    } else if (width < 10 && !pointLike) {
      left = left + width / 2 - 5;
      width = 10;
    }
    const urgent = isUrgent(e);
    const cat = catOf(e);
    const key = catKey(cat);
    const cls = `sr-bar cat-${key} state-${e.status} kind-${e.kind}${clipped ? ' clip-left' : ''}${urgent ? ' urgent' : ''}`;
    if (pointLike) {
      const cx = left + Math.max(0, width) / 2;
      const zLeft = Math.max(0, Math.min(W - 10, cx - 5));
      const when = zero ? fmtMDHM(e.s) : (e.kind === 'permanent' ? `${fmtMDHM(e.s)} 起` : `${fmtMDHM(e.s)} → ${fmtMDHM(e.e)}`);
      return `<div class="${cls} sr-point" data-i="${e.idx}" tabindex="0" role="button" aria-label="${esc(eventAccessibleName(e))}" style="left:${zLeft.toFixed(1)}px;width:10px">
        <i class="sr-dot"></i>
        <div class="sr-note">
          <span class="sr-ico">${catIcon(cat)}</span>
          <span class="sr-name">${esc(e.title)}</span>
          <span class="sr-cat">${esc(cat)}</span>
          <span class="sr-when">${esc(when)}</span>
          <span class="sr-rel">${esc(relLabel(e))}</span>
        </div>
      </div>`;
    }
    let progW = null;
    if (e.status === 'ongoing' && e.e) {
      progW = Math.max(0, Math.min(width, todayX - left));
    }
    return `<div class="${cls}" data-i="${e.idx}" tabindex="0" role="button" aria-label="${esc(eventAccessibleName(e))}" style="left:${left.toFixed(1)}px;width:${width.toFixed(1)}px">
      <i class="sr-bg">${progW !== null ? `<i class="bar-prog" style="width:${progW.toFixed(1)}px"></i>` : ''}</i>
      <div class="sr-in">
        <span class="sr-ico">${catIcon(cat)}</span>
        <span class="sr-name">${esc(e.title)}</span>
        <span class="sr-cat">${esc(cat)}</span>
        <span class="sr-rel"><span class="sr-full">${esc(relLabel(e))}</span><span class="sr-mini">${esc(relMini(e))}</span></span>
      </div>
    </div>`;
  };

  const { childMap, attachedIds } = updateHierarchy(visList);
  const byStart = (a, b) => (a.s - b.s) || ((a.e || a.s) - (b.e || b.s));
  const lanesOf = (items) => {
    const lanes = [];
    items.slice().sort(byStart).forEach((e) => {
      const st = e.s.getTime();
      const en = e.e ? e.e.getTime() : Infinity;
      let lane = lanes.find((L) => L.end <= st);
      if (!lane) { lane = { end: -Infinity, items: [] }; lanes.push(lane); }
      lane.items.push(e);
      lane.end = Math.max(lane.end, en);
    });
    return lanes.map((L) => L.items);
  };
  const laneHtml = (evs, opts = {}) => `<div class="g-row sr-lane${opts.sub ? ' sr-sub' : ''}">
        <div class="g-track" style="width:${W}px">
          ${opts.tag ? '<span class="sr-sub-tag">↳ 更新节点</span>' : ''}
          ${evs.map(barOf).join('')}
        </div>
      </div>`;

  for (const g of DATA.games) {
    const rows = visList.filter((e) => e.game === g.id);
    if (!rows.length) continue;
    h += `<div class="g-row sr-group"><div class="sr-group-in">${groupName(g, rows)}</div></div>`;

    CAT_LABELS.forEach((cat) => {
      if (cat === '更新') {
        const upd = rows.filter((e) => catOf(e) === '更新' && !attachedIds.has(e.id));
        if (!upd.length) return;
        lanesOf(upd).forEach((evs) => { h += laneHtml(evs); });
        return;
      }
      const main = rows.filter((e) => catOf(e) === cat && !attachedIds.has(e.id));
      if (!main.length) return;

      const series = new Map();
      main.forEach((e) => {
        const key = e.seriesKey || titleNorm(e.title);
        if (!series.has(key)) series.set(key, []);
        series.get(key).push(e);
      });
      const blocks = Array.from(series.values())
        .map((evs) => evs.slice().sort(byStart))
        .sort((a, b) => (a[0].s - b[0].s) || (a[0].idx - b[0].idx));

      blocks.forEach((evs) => {
        lanesOf(evs).forEach((laneEvs) => {
          h += laneHtml(laneEvs);
          laneEvs.forEach((e) => {
            const kids = childMap.get(e.id);
            if (!kids || !kids.length) return;
            lanesOf(kids).forEach((kevs, ki) => { h += laneHtml(kevs, { sub: true, tag: ki === 0 }); });
          });
        });
      });
    });
  }

  if (!visList.length) {
    h += `<div class="g-row sr-none"><span class="sr-none-in">${EMPTY_VIEW_TEXT}</span></div>`;
  }

  gantt.innerHTML = h + `<div class="today-line g-today" style="left:${todayX.toFixed(1)}px"></div>`;
  layoutSerialBars(gantt, V.px0, V.px1);
}

/* 串行条信息布局：行高与条宽都不变，放不下就按档位精简，文字永不溢出条框 */
const SR_FONT = getComputedStyle(document.body).fontFamily;
let srMeasureCtx = null;
function srTextW(text, weight, size) {
  if (!srMeasureCtx) srMeasureCtx = document.createElement('canvas').getContext('2d');
  srMeasureCtx.font = `${weight} ${size}px ${SR_FONT}`;
  return srMeasureCtx.measureText(String(text)).width;
}
/* px0 / px1：当前视野在轨道里的左右边界，用来决定瞬时节点说明朝左还是朝右 */
function layoutSerialBars(gantt, px0, px1) {
  $$('.sr-lane', gantt).forEach((row) => {
    const bars = $$('.sr-bar:not(.sr-point)', row).map((b) => ({
      b, l: parseFloat(b.style.left) || 0, w: parseFloat(b.style.width) || 0
    }));
    const points = $$('.sr-bar.sr-point', row);
    if (points.length) {
      const info = points.map((b) => {
        const note = b.querySelector('.sr-note');
        return { b, note, x: (parseFloat(b.style.left) || 0) + 5, w: note ? note.getBoundingClientRect().width : 0 };
      });
      info.forEach((p, i) => {
        const prevX = i > 0 ? info[i - 1].x : px0;
        const nextX = i < info.length - 1 ? info[i + 1].x : px1;
        const freeL = p.x - prevX, freeR = nextX - p.x;
        const need = p.w + 16;
        const fitR = freeR >= need, fitL = freeL >= need;
        // 同一行若混排条与时间节点，标签不能压到条上
        const zoneL = p.x - 10 - p.w - 8, zoneR = p.x + 10 + p.w + 8;
        const hitR = bars.some((x) => p.x + 10 < x.l + x.w && zoneR > x.l);
        const hitL = bars.some((x) => zoneL < x.l + x.w && p.x - 10 > x.l);
        let leftSide;
        if (!hitR && fitR) leftSide = false;
        else if (!hitL && fitL) leftSide = true;
        else if (!hitR && !hitL) leftSide = freeL > freeR;
        else if (!hitR) leftSide = false;
        else if (!hitL) leftSide = true;
        else leftSide = freeL > freeR;
        p.b.classList.toggle('sr-left', leftSide);
      });
    }

    if (!bars.length) return;
    const TIERS = ['sr-c1', 'sr-c2', 'sr-c3', 'sr-c4', 'sr-c5'];
    bars.forEach((x) => {
      const b = x.b;
      TIERS.forEach((c) => b.classList.remove(c));
      const e = EVENTS[+b.dataset.i];
      const title = e.title, cat = catOf(e), rel = relLabel(e), mini = relMini(e);
      const tw = (t, weight, size) => srTextW(t, weight, size) + String(t).length * 0.1;
      const tFull = tw(title, 500, 12.5);
      const catW = tw(cat, 500, 11) + 12;        // 标签：左右内边距 5+5，描边 2
      const relW = tw(rel, 500, 11) + 14;        // 胶囊：左右内边距 7+7
      const miniW = tw(mini, 500, 11) + 14;
      const miniW3 = tw(mini, 500, 10) + 10;     // c3 紧凑胶囊：内边距 5+5
      const w = x.w;
      const fullNeed = 14 + 24 + 18 + tFull + catW + relW + 2;   // 左右 padding 6+8，三个 gap 6
      const noCatNeed = 14 + 24 + 12 + tFull + relW + 2;         // 隐藏类型标签
      const compactBase = 12 + 24 + 10 + miniW + 2;              // c2：padding 6+6，两个 gap 5
      const tightBase = 8 + 24 + 4 + miniW3 + 1;                 // c3：padding 4+4，gap 4
      if (w + 0.5 >= fullNeed) return;
      if (w + 0.5 >= noCatNeed) { b.classList.add('sr-c1'); return; }
      if (w + 0.5 >= compactBase + 34) { b.classList.add('sr-c2'); return; }
      if (w + 0.5 >= tightBase) { b.classList.add('sr-c3'); return; }
      if (w + 0.5 >= 30) { b.classList.add('sr-c4'); return; }
      b.classList.add('sr-c5');
    });
  });
}

function renderList(list, hiddenMore) {
  const byEnd = (a, b) => ((a.e ? a.e.getTime() : Infinity) - (b.e ? b.e.getTime() : Infinity));
  const groups = [
    { key:'ongoing', title:'进行中', note:'按截止时间由近到远', rows: list.filter((e) => e.status === 'ongoing').sort(byEnd) },
    { key:'upcoming', title:'即将开始', note:'按开始时间由近到远', rows: list.filter((e) => e.status === 'upcoming').sort((a, b) => a.s - b.s) },
    { key:'permanent', title:'常驻', note:'长期开放，没有固定截止时间', rows: list.filter((e) => e.status === 'permanent').sort((a, b) => b.s - a.s) },
    { key:'ended', title:'已结束', note:'最近结束的在前', rows: list.filter((e) => e.status === 'ended').sort((a, b) => ((b.e || b.s) - (a.e || a.s))) }
  ].filter((g) => g.rows.length);

  $('#timelineHint').textContent = `近一个月内结束及未来的活动 · 按状态分组 · 点击任意一行查看详情` +
    (hiddenMore ? ` · 另有 ${hiddenMore} 项更早历史见时间轴视图` : '');
  $('#listView').innerHTML = groups.map((g) => `
    <div class="l-group">
      <div class="l-group-head"><span class="l-gt">${g.title}</span><em>${g.rows.length} 项 · ${g.note}</em></div>
      <div class="l-items">${g.rows.map(listItemHtml).join('')}</div>
    </div>`).join('');
}

function listItemHtml(e) {
  const range = e.kind === 'open'
    ? `${fmtFull(e.s)} 起 · 长期`
    : e.kind === 'permanent'
      ? `${fmtFull(e.s)} 起 · 常驻`
      : (e.e ? `${fmtFull(e.s)} → ${fmtFull(e.e)}` : `${fmtFull(e.s)} 起`);
  const p = e.status === 'ongoing' ? progressOf(e) : null;
  const key = catKey(catOf(e));
  const urgent = isUrgent(e);
  return `<div class="l-item cat-${key} st-${e.status}${urgent ? ' is-urgent' : ''}" data-i="${e.idx}" tabindex="0" role="button">
    <span class="l-tile">${catIcon(catOf(e))}</span>
    <div class="l-main">
      <div class="l-title">${esc(e.title)}</div>
      <div class="l-meta"><span class="l-game"><i class="gmark game-${esc(e.game)}"></i><span class="gcode">${esc(gameCode(e.game))}</span>${esc(e.gameName)}</span><span>·</span><span class="l-cat">${catIcon(catOf(e))}${esc(catOf(e))}</span>${e.note ? `<span>·</span><span>${esc(e.note)}</span>` : ''}</div>
    </div>
    <div class="l-side">
      <span class="l-rel">${esc(relLabel(e))}</span>
      <span class="l-range">${range}</span>
    </div>
    ${p !== null ? `<span class="l-prog"><i style="width:${(p * 100).toFixed(1)}%"></i></span>` : ''}
  </div>`;
}

/* ============ 悬浮提示 ============ */
function showTip(evt, e) {
  const tip = $('#tooltip');
  const time = e.kind === 'permanent'
    ? (e.s ? `始于 ${fmtFull(e.s)}` : '长期开放')
    : (e.e ? `${fmtMDHM(e.s)} → ${fmtMDHM(e.e)}` : `${fmtMDHM(e.s)} 起 · 长期`);
  tip.innerHTML = `<div class="tt-title">${esc(e.title)}</div>` +
    `<div class="tt-line cat-${catKey(catOf(e))}"><b>${esc(relLabel(e))}</b><span>·</span>${catIcon(catOf(e))}<span>${esc(catOf(e))}</span></div>` +
    `<div class="tt-line">${time}</div><div class="tt-more">// 点击查看详情</div>`;
  tip.hidden = false;
  moveTip(evt);
}
function moveTip(evt) {
  const tip = $('#tooltip');
  if (tip.hidden) return;
  const r = tip.getBoundingClientRect();
  const gap = 14;
  let x = evt.clientX + gap, y = evt.clientY + gap;
  if (x + r.width > window.innerWidth - 8) x = evt.clientX - r.width - gap;
  if (y + r.height > window.innerHeight - 8) y = evt.clientY - r.height - gap;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}
function hideTip() { $('#tooltip').hidden = true; }

/* ============ 详情抽屉：先走完退场，再卸载 ============ */
function isImageUrl(u) { return /\.(webp|png|jpe?g|gif|avif)(\?|$)/i.test(u || ''); }
let drawerTimer = null;
function openDetail(i) {
  const e = EVENTS[i];
  if (!e) return;
  hideTip();
  lastFocus = document.activeElement;
  clearTimeout(drawerTimer);
  const p = progressOf(e);
  const rows = [];
  rows.push(`<div class="dv-row"><span>开始</span><b>${e.s ? fmtFull(e.s) : '未知'}</b></div>`);
  rows.push(`<div class="dv-row"><span>结束</span><b>${e.e ? fmtFull(e.e) : '长期开放'}</b></div>`);
  const dur = durationText(e);
  if (dur) rows.push(`<div class="dv-row"><span>时长</span><b>${dur}</b></div>`);
  if (p !== null) rows.push(`<div class="dv-row"><span>进度</span><b>${Math.round(p * 100)}%</b></div>`);

  const banner = (e.url && isImageUrl(e.url))
    ? `<img class="dv-banner" src="${esc(e.url)}" alt="" loading="lazy" onerror="this.remove()">` : '';
  const link = (e.url && !isImageUrl(e.url))
    ? `<a class="btn" href="${esc(e.url)}" target="_blank" rel="noopener noreferrer">查看原文
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"/></svg></a>` : '';

  const countHint = { ongoing:'距离结束', upcoming:'距离开始', ended:'这项活动已经结束', permanent:'没有固定截止时间' }[e.status] || '';
  const urgent = isUrgent(e);
  const key = catKey(catOf(e));
  $('#drawerCode').textContent = `// ${gameCode(e.game)}`;
  $('#drawerBody').innerHTML = `
    ${banner}
    <div class="dv-tags cat-${key}">
      <span class="tag solid">${esc(e.gameName)}</span>
      <span class="tag outline">${catIcon(catOf(e))}${esc(catOf(e))}</span>
      <span class="tag st st-${e.status}">${STATUS_TEXT[e.status]}</span>
    </div>
    <h3 class="dv-title" id="drawerTitle">${esc(e.title)}</h3>
    <div class="dv-count st-${e.status}${urgent ? ' is-urgent' : ''}">
      <p class="micro"><span class="sl">//</span> ${countHint}</p>
      <b>${esc(relLabel(e))}</b>
    </div>
    ${p !== null ? `<div class="dv-prog"><i style="width:${(p * 100).toFixed(1)}%"></i></div>` : ''}
    <div class="dv-rows">${rows.join('')}</div>
    ${e.note ? `<div class="dv-note">${esc(e.note)}</div>` : ''}
    <div class="dv-actions">
      <button class="btn btn--light" type="button" data-copy="${e.idx}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true"><path d="M9 9h11v11H9z"/><path d="M5 15V5h10"/></svg>
        <span class="div" aria-hidden="true"></span><span>复制时间</span>
      </button>
      ${link}
    </div>`;
  $('#drawer').classList.remove('is-leaving');
  $('#backdrop').classList.remove('is-leaving');
  $('#backdrop').hidden = false;
  $('#drawer').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#drawer').focus();
}
function closeDetail() {
  const dr = $('#drawer'), bd = $('#backdrop');
  if (dr.hidden || dr.classList.contains('is-leaving')) return;
  /* 状态先变，画面后到：退场中的东西点不到 */
  dr.classList.add('is-leaving');
  bd.classList.add('is-leaving');
  document.body.style.overflow = '';
  if (lastFocus && lastFocus.focus) { try { lastFocus.focus(); } catch (err) { /* ignore */ } }
  clearTimeout(drawerTimer);
  drawerTimer = setTimeout(() => {
    dr.hidden = true; bd.hidden = true;
    dr.classList.remove('is-leaving'); bd.classList.remove('is-leaving');
  }, reducedMotion() ? 0 : 200);
}
function copyText(text, btn) {
  const done = () => { const s = btn.querySelector('span:last-child'); if (s) { s.textContent = '已复制'; setTimeout(() => { s.textContent = '复制时间'; }, 1400); } };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, cb) {
  const ta = document.createElement('textarea');
  ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try {
    if (document.execCommand('copy')) cb();
    else window.alert('复制失败，请手动选择时间文本。');
  } catch (err) { window.alert('复制失败，请手动选择时间文本。'); }
  ta.remove();
}

/* ============ 右下角日历：调年月、选日期、定位时间轴 ============ */
const CAL_WD = ['一','二','三','四','五','六','日'];
const cal = { y: gameYear(NOW), m: gameMonth(NOW), sel: startOfDay(NOW) };

function renderCalendar() {
  const first = gameDate(cal.y, cal.m, 1);
  const lead = (gameDayOfWeek(first) + 6) % 7;   // 周一为每周第一天
  const todayT = startOfDay(NOW).getTime();
  let cells = '';
  for (let i = 0; i < 42; i++) {
    const d = gameDate(cal.y, cal.m, 1 - lead + i);
    const out = gameMonth(d) !== cal.m;
    const wk = gameDayOfWeek(d) === 0 || gameDayOfWeek(d) === 6;
    const today = d.getTime() === todayT;
    const sel = d.getTime() === cal.sel.getTime();
    const key = `${gameYear(d)}-${pad(gameMonth(d) + 1)}-${pad(gameDay(d))}`;
    cells += `<button class="cal-day${out ? ' is-out' : ''}${wk ? ' is-wk' : ''}${today ? ' is-today' : ''}${sel ? ' is-sel' : ''}" type="button" data-day="${key}" aria-pressed="${sel}" title="${key}${today ? ' · 今天' : ''}">${gameDay(d)}</button>`;
  }
  $('#calDock').innerHTML = `
    <div class="cal-head">
      <span class="cal-code">// Date</span>
      <span class="cal-title">${cal.y}.${pad(cal.m + 1)}</span>
      <div class="cal-nav">
        <button type="button" data-cal="-12" title="上一年" aria-label="上一年">«</button>
        <button type="button" data-cal="-1" title="上一月" aria-label="上一月">‹</button>
        <button type="button" data-cal="1" title="下一月" aria-label="下一月">›</button>
        <button type="button" data-cal="12" title="下一年" aria-label="下一年">»</button>
      </div>
    </div>
    <div class="cal-week" aria-hidden="true">${CAL_WD.map((w) => `<span>${w}</span>`).join('')}</div>
    <div class="cal-grid" role="group" aria-label="${cal.y} 年 ${cal.m + 1} 月">${cells}</div>
    <div class="cal-foot">
      <span class="cal-sel-txt">${esc(fmtDate(cal.sel))} ${WEEK[gameDayOfWeek(cal.sel)]}</span>
      <button type="button" data-cal-today="1" title="回到今天并定位时间轴">今天</button>
    </div>`;
}

function jumpToDate(d) {
  if (state.view === 'list') { state.view = 'serial'; renderControls(); }
  pendingDate = d;
  renderTimeline();
}

$('#calDock').addEventListener('click', (evt) => {
  const nav = evt.target.closest('[data-cal]');
  if (nav) {
    const d = gameDate(cal.y, cal.m + Number(nav.dataset.cal), 1);
    cal.y = gameYear(d); cal.m = gameMonth(d);
    renderCalendar();
    return;
  }
  if (evt.target.closest('[data-cal-today]')) {
    cal.y = gameYear(NOW); cal.m = gameMonth(NOW); cal.sel = startOfDay(NOW);
    renderCalendar();
    jumpToDate(cal.sel);
    return;
  }
  const day = evt.target.closest('.cal-day');
  if (!day) return;
  const [y, m, dd] = day.dataset.day.split('-').map(Number);
  const d = gameDate(y, m - 1, dd);
  cal.y = gameYear(d); cal.m = gameMonth(d); cal.sel = startOfDay(d);
  renderCalendar();
  jumpToDate(cal.sel);
});

/* ============ 渲染总控 ============ */
function renderAll() {
  renderHero();
  renderControls();
  renderRadar();
  renderTimeline();
}
function renderSoft() {
  renderControls();
  renderTimeline();
}

/* ============ 入场：进视口才播，只播一次 ============ */
function initReveal() {
  const targets = [$('#hero'), $('#radarCard'), $('#timelineCard')];
  if (!('IntersectionObserver' in window) || reducedMotion()) {
    targets.forEach((t) => t && t.classList.add('is-in'));
    return;
  }
  const io = new IntersectionObserver((entries) => {
    entries.forEach((en) => {
      if (!en.isIntersecting) return;
      en.target.classList.add('is-in');
      io.unobserve(en.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.02 });
  targets.forEach((t) => t && io.observe(t));
}

/* ============ 事件绑定 ============ */
$('#themeBtn').addEventListener('click', toggleTheme);

$('#gameSeg').addEventListener('click', (evt) => {
  const btn = evt.target.closest('.seg-btn');
  if (!btn) return;
  state.game = btn.dataset.game;
  if (state.cat !== 'all' && !EVENTS.some((e) => inScope(e) && catOf(e) === state.cat)) state.cat = 'all';
  renderAll();
});
$('#catChips').addEventListener('click', (evt) => {
  const btn = evt.target.closest('.chip');
  if (!btn) return;
  state.cat = btn.dataset.cat;
  renderAll();
});
$('#statusChips').addEventListener('click', (evt) => {
  const btn = evt.target.closest('.chip');
  if (!btn) return;
  state.status = btn.dataset.st;
  renderAll();
});
$('#viewSeg').addEventListener('click', (evt) => {
  const btn = evt.target.closest('.seg-btn');
  if (!btn || btn.dataset.view === state.view) return;
  state.view = btn.dataset.view;
  hideTip();
  renderTimeline();
  renderControls();
});
function resetFilters() {
  state.game = 'all'; state.cat = 'all'; state.status = 'all'; state.q = '';
  $('#searchInput').value = '';
  renderAll();
}

const searchInput = $('#searchInput');
searchInput.addEventListener('input', () => { state.q = searchInput.value; renderSoft(); });
searchInput.addEventListener('keydown', (evt) => {
  if (evt.key === 'Escape') { state.q = ''; searchInput.value = ''; renderSoft(); searchInput.blur(); }
});
$('#searchClear').addEventListener('click', () => {
  state.q = ''; searchInput.value = ''; renderSoft(); searchInput.focus();
});

$('#radar').addEventListener('click', (evt) => {
  const more = evt.target.closest('.rd-more');
  if (more) {
    /* 只跳到「近期活动列表」：不锁死可见集合，回到全部筛选条件即可看到完整列表 */
    state.game = 'all'; state.cat = 'all'; state.status = 'all'; state.q = '';
    searchInput.value = '';
    state.view = 'list';
    renderAll();
    $('#timelineCard').scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block:'start' });
    return;
  }
  const item = evt.target.closest('.rd-item');
  if (item) openDetail(+item.dataset.i);
});

const ganttScroll = $('#ganttScroll');
let scrollRaf = 0;
/* scroll 事件本身已按帧节流；这里只做「视野是否跨天」的判断与重绘 */
ganttScroll.addEventListener('scroll', () => {
  const g = $('#gantt');
  g.classList.toggle('is-scrolled', ganttScroll.scrollLeft > 2);
  hideTip();
  if (scrollAnim) return;   // 动画滚动由 setScrollX 收尾时统一重绘
  paintTimeline(false);
}, { passive:true });
/* 时间轴模块内滚轮 = 左右平移时间范围（到边界时把滚动交还整页） */
ganttScroll.addEventListener('wheel', (evt) => {
  if (state.view === 'list' || !timelineMount) return;
  const unit = evt.deltaMode === 1 ? 16 : (evt.deltaMode === 2 ? ganttScroll.clientWidth : 1);
  const raw = Math.abs(evt.deltaX) > Math.abs(evt.deltaY) ? evt.deltaX : evt.deltaY;
  if (!raw) return;
  const d = raw * unit * 1.4;
  const max = Math.max(0, ganttScroll.scrollWidth - ganttScroll.clientWidth);
  const atStart = ganttScroll.scrollLeft <= 0 && d < 0;
  const atEnd = ganttScroll.scrollLeft >= max - 1 && d > 0;
  if (atStart || atEnd) return;
  evt.preventDefault();
  ganttScroll.scrollLeft += d;
  paintTimeline(false);
}, { passive:false });
$('#gantt').addEventListener('click', (evt) => {
  const row = evt.target.closest('.g-row.g-item');
  if (row) { openDetail(+row.dataset.i); return; }
  const bar = evt.target.closest('.bar, .sr-bar');
  if (bar) openDetail(+bar.dataset.i);
});
$('#gantt').addEventListener('keydown', (evt) => {
  if (evt.key !== 'Enter' && evt.key !== ' ') return;
  const item = evt.target.closest('.g-row.g-item, .sr-bar');
  if (item) { evt.preventDefault(); openDetail(+item.dataset.i); }
});
$('#gantt').addEventListener('mouseover', (evt) => {
  const bar = evt.target.closest('.bar, .sr-bar');
  if (!bar) return;
  const ev = EVENTS[+bar.dataset.i];
  if (ev) showTip(evt, ev);
});
$('#gantt').addEventListener('mousemove', (evt) => { if (evt.target.closest('.bar, .sr-bar')) moveTip(evt); });
$('#gantt').addEventListener('mouseout', (evt) => {
  const bar = evt.target.closest('.bar, .sr-bar');
  if (!bar) return;
  const to = evt.relatedTarget;
  if (to && to.closest && to.closest('.bar, .sr-bar') === bar) return;
  hideTip();
});
$('#todayBtn').addEventListener('click', () => scrollToToday(true));

$('#listView').addEventListener('click', (evt) => {
  const item = evt.target.closest('.l-item');
  if (item) openDetail(+item.dataset.i);
});
$('#listView').addEventListener('keydown', (evt) => {
  if (evt.key !== 'Enter' && evt.key !== ' ') return;
  const item = evt.target.closest('.l-item');
  if (item) { evt.preventDefault(); openDetail(+item.dataset.i); }
});
$('#timelineEmpty').addEventListener('click', (evt) => {
  if (evt.target.closest('[data-reset]')) resetFilters();
  if (evt.target.closest('[data-view-serial]')) { state.view = 'serial'; renderTimeline(); renderControls(); }
});

$('#drawerClose').addEventListener('click', closeDetail);
$('#backdrop').addEventListener('click', closeDetail);
$('#drawerBody').addEventListener('click', (evt) => {
  const btn = evt.target.closest('[data-copy]');
  if (!btn) return;
  const e = EVENTS[+btn.dataset.copy];
  if (!e) return;
  const span = e.e ? `${fmtFull(e.s)} → ${fmtFull(e.e)}` : `${fmtFull(e.s)} 起 · 长期开放`;
  copyText(`【${e.gameName}】${e.title}　${span}`, btn);
});

document.addEventListener('keydown', (evt) => {
  if (evt.key === 'Escape' && !$('#drawer').hidden) { closeDetail(); return; }
  const drawer = $('#drawer');
  if (!drawer.hidden && evt.key === 'Tab') {
    const focusable = $$('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])', drawer).filter((el) => !el.hidden);
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (!first) { evt.preventDefault(); drawer.focus(); }
    else if (evt.shiftKey && document.activeElement === first) { evt.preventDefault(); last.focus(); }
    else if (!evt.shiftKey && document.activeElement === last) { evt.preventDefault(); first.focus(); }
    else if (!drawer.contains(document.activeElement)) { evt.preventDefault(); first.focus(); }
    return;
  }
  if (!drawer.hidden) return;
  const tag = (evt.target && evt.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || evt.metaKey || evt.ctrlKey || evt.altKey) return;
  if (evt.key === '/') { evt.preventDefault(); searchInput.focus(); }
  else if (evt.key === 't' || evt.key === 'T') { if (state.view === 'gantt' || state.view === 'serial') scrollToToday(true); }
});
window.addEventListener('scroll', hideTip, { passive:true });

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.view === 'gantt' || state.view === 'serial') renderTimeline();
    syncSegIndicator(state.game);
  }, 150);
});

/* ============ 启动 ============ */
initTheme();
renderCalendar();
renderAll();
initReveal();
$('#foot').innerHTML =
  `<div>数据来源：${(DATA.sources || []).map((s) => `${esc(s.gameName)} · ${esc(s.labels.join(' / '))}`).join('　|　')}</div>` +
  `<div>页面构建于 ${esc(DATA.generatedAt)}</div>` +
  `<div class="keys"><span>点击任意活动查看详情</span><span>·</span><kbd>/</kbd><span>搜索</span><kbd>T</kbd><span>回到今天</span><kbd>Esc</kbd><span>关闭</span></div>`;
