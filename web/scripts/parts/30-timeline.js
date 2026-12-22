/* ═══════════════════════════════════════════════════════════════
   30-timeline · 时间轴重制（Schedule 排期 + 左侧类型竖轨 + ItemSlot 条目）
   说明：本文件拼接在 app.js 之后、同一个 <script> 内。
   覆盖的函数全部用 function 声明（整体提升，app.js 末尾 init 时即可生效）；
   不依赖任何顶层 const/let/赋值，测量画布惰性挂在函数属性上。
   ═══════════════════════════════════════════════════════════════ */

/* ── 时间轴[类型]：先定几何，再给每个游戏的每种类型排道 ──────
   时间相接可以同行。类型词和系列只决定在空道中选哪条，不额外开道。 */
function tlSigOf(title){
  var types = ['定向','限时','限定','特许','特需','重构','累计','每日','连续','常驻','标准','中坚','高级','新手','新赛季','挑战','sidestory','微型故事集','故事集','联动','合作','寻访','作战演练','区域开放','叙事活动','趣味活动'];
  var tags = ['复刻','返场','春节','夏季','庆典','周年','纪念','回归','预热'];
  var text = String(title || '').toLowerCase().replace(/[「『【“《\[][^」』】”》\]]+[」』】”》\]]/g, '');
  var found = types.filter(function (word) {
    if (!text.includes(word)) return false;
    text = text.split(word).join(' '); // 微型故事集只计一次
    return true;
  });
  return { type: found[0], full: found.concat(tags.filter(function (word) { return text.includes(word); })).join('+') };
}

/* ── 绘制时间吸附 ─────────────────────────────────────────────
   时间轴绘制时，开始统一吸附到所在日 12:00、结束吸附到所在日 04:00，
   让所有条的起止落在固定刻度、间距统一。同日有跨度但结束早于吸附开始则顺延一天；
   零时长点事件（end == start）保持与开始重合，不被撑成区间。
   只作用于时间轴几何与轴内时间文案，不改 EVENTS 真实时刻
   （详情弹窗、列表、雷达与提醒仍按真实时间）。仅依赖 DAY，便于无 DOM 单测。 */
function tlSnapStart(d){
  return new Date(Math.floor(d.getTime() / DAY) * DAY + 12 * (DAY / 24));
}
function tlSnapEnd(d, s){
  var sSnap = tlSnapStart(s).getTime();
  // 零时长点事件（end == start，如终末地「内容更新」）：吸附后仍与开始重合，保持时间点形态
  if (s && d.getTime() <= s.getTime()) return new Date(sSnap);
  var end = Math.floor(d.getTime() / DAY) * DAY + 4 * (DAY / 24);
  if (s && end <= sSnap) end += DAY;
  return new Date(end);
}

/* 兑换期等有明确范围的更新始终保留区间，点状说明牌只向右占位。 */
function tlIsPoint(e, width){
  if (e.kind === 'open' || e.kind === 'permanent') return false;
  return width <= 0 || (width < 44 && catOf(e) !== '更新');
}

// 最后一个点也要能向右展开。只在轴末确有点位时补足整日刻度。
function tlPadEnd(G, events){
  var right = G.W;
  events.forEach(function (e) {
    var sMs = tlSnapStart(e.s).getTime();
    var width = e.e ? (tlSnapEnd(e.e, e.s).getTime() - sMs) / DAY * G.dw : 0;
    if (!tlIsPoint(e, width)) return;
    var x = (sMs - G.vsMs) / DAY * G.dw + Math.max(0, width) / 2;
    right = Math.max(right, x + 210);
  });
  G.totalDays = Math.ceil(right / G.dw);
  G.W = G.totalDays * G.dw;
  G.veMs = G.vsMs + G.totalDays * DAY;
}

/* 常驻条按内容撑开：图标 + 活动名 + 长期开放胶囊 + 尾部渐隐，保证名字完整显示。
   无 DOM 的单元测试环境按字符粗估，浏览器用 canvas 精确测量。 */
function tlPermBarPx(e){
  var name = String(e.title || '');
  if (typeof getComputedStyle !== 'function' || !document || !document.documentElement) {
    var w = 0;
    for (var i = 0; i < name.length; i++) w += name.charCodeAt(i) > 255 ? 13 : 7;
    return Math.max(170, w + 24 + 16 + 90 + 28);
  }
  var m = tlMetrics(), tw = tlMeasurer(m);
  var nameW = tw(name, 600, m.nameFs, 'sans');
  var relW = tw('长期开放', 500, m.relFs, 'tech') + m.relPadX * 2 + 2;
  return Math.max(170, m.padL + m.ico + m.gap + nameW + m.gap + relW + m.padR + 28);
}

function tlSlot(e, G){
  var sMs = tlSnapStart(e.s).getTime();
  var start = (sMs - G.vsMs) / DAY * G.dw;
  var end = e.kind === 'permanent' ? start + tlPermBarPx(e)
    : (e.e ? (tlSnapEnd(e.e, e.s).getTime() - G.vsMs) / DAY * G.dw : G.W);
  end = Math.max(start, end);
  var width = end - start;
  var point = tlIsPoint(e, width);
  var x = (start + end) / 2;
  var left = point ? x - 5 : start;
  return { e: e, start: start, end: end, point: point, x: x, sig: tlSigOf(e.title),
    left: left, right: point ? left + 10 + 8 + 144 : end };
}

function tlSlotOrder(a, b){
  return a.start - b.start || b.end - a.end || (a.e.id < b.e.id ? -1 : a.e.id > b.e.id ? 1 : 0);
}

/* 子阶段可能提前占用未来的空档。检查插入点两侧，点位右界已含说明牌。 */
function tlFit(row, slot){
  var i = row.length;
  while (i && row[i - 1].left > slot.left) i--;
  var prev = row[i - 1], next = row[i];
  if ((prev && slot.left < prev.right) || (next && slot.right > next.left)) return null;
  return { at: i, prev: prev };
}

function tlAffinity(prev, slot, dw){
  if (!prev || slot.start - prev.end > 45 * dw) return 0;
  if (slot.e.seriesKey && prev.e.seriesKey === slot.e.seriesKey) return 3;
  if (slot.sig.full && slot.sig.full === prev.sig.full) return 2;
  return slot.sig.type && slot.sig.type === prev.sig.type ? 1 : 0;
}

function tlPack(roots, children, G){
  var rows = [];
  function place(slot, minRow){
    var best = null, kids = children.get(slot.e.id);
    for (var i = minRow; i < rows.length; i++) {
      var fit = tlFit(rows[i], slot);
      if (!fit) continue;
      var affinity = tlAffinity(fit.prev, slot, G.dw);
      // 有子阶段时，在同等条件下选下一行能直接接住子阶段的位置。
      var adjacent = kids && rows[i + 1] && tlFit(rows[i + 1], kids[0]);
      var score = affinity * 2 + (adjacent ? 1 : 0);
      if (!best || score > best.score) best = { lane: i, fit: fit, score: score };
      // 子阶段优先紧贴父项。主项只在可复用的行之间比较，不为匹配系列开新行。
      if (minRow) break;
    }
    if (!best) best = { lane: rows.length, fit: { at: 0 } };
    if (best.lane === rows.length) rows.push([]);
    rows[best.lane].splice(best.fit.at, 0, slot);
    if (kids) kids.forEach(function (kid) { place(kid, best.lane + 1); });
  }
  roots.sort(tlSlotOrder).forEach(function (slot) { place(slot, 0); });
  return rows;
}

function tlBuildPlan(list, G){
  return DATA.games.map(function (game) {
    var items = list.filter(function (e) { return e.game === game.id; });
    var hier = updateHierarchy(items), children = new Map(), roots = new Map();
    hier.childMap.forEach(function (kids, id) {
      children.set(id, kids.map(function (e) { return tlSlot(e, G); }).sort(tlSlotOrder));
    });
    items.forEach(function (e) {
      if (hier.attachedIds.has(e.id)) return;
      // 筛选掉父项时，更新仍留在自己游戏的「活动」竖轨，卡片保留原类别。
      var cat = catOf(e) === '更新' ? '活动' : catOf(e);
      if (!roots.has(cat)) roots.set(cat, []);
      roots.get(cat).push(tlSlot(e, G));
    });
    var lanes = [];
    var cats = new Set(CAT_LABELS.map(function (cat) { return cat === '更新' ? '活动' : cat; }));
    cats.forEach(function (cat) {
      if (!roots.has(cat)) return;
      tlPack(roots.get(cat), children, G).forEach(function (slots) {
        slots.forEach(function (slot, i) {
          if (!slot.point) return;
          slot.limitR = slots[i + 1] ? slots[i + 1].left : G.W;
        });
        lanes.push({ cat: cat, slots: slots });
      });
    });
    return { game: game, lanes: lanes };
  });
}

/* ── 竖轨与度量 ─────────────────────────────────────────────── */
function tlRailW(){ return 48; }

function tlLabelW(){
  var v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--label-w'));
  return (isFinite(v) && v > 0) ? v : 280;
}

function tlMobileQ(){
  return !!(window.matchMedia && window.matchMedia('(max-width:640px)').matches);
}

function tlMetrics(){
  var mob = tlMobileQ();
  var cs = getComputedStyle(document.documentElement);
  return {
    mob: mob,
    ico: mob ? 22 : 24,
    barIco: mob ? 16 : 18,
    fonts: {
      sans: (cs.getPropertyValue('--font-sans') || 'sans-serif').trim(),
      tech: (cs.getPropertyValue('--font-tech') || 'monospace').trim()
    },
    /* 串行条：与 30-timeline.css 中 .sr-in / .sr-ico / .sr-rel 数值同步 */
    padL: mob ? 4 : 5, padR: mob ? 6 : 8, gap: mob ? 5 : 8,
    nameFs: mob ? 12 : 13,
    relFs: mob ? 11 : 12, relPadX: mob ? 6 : 9,
    c2PadL: mob ? 4 : 5, c2PadR: mob ? 5 : 6, c2Gap: mob ? 5 : 6,
    c3Pad: mob ? 4 : 5, c3Gap: mob ? 4 : 5, c3RelFs: 10, c3RelPadX: mob ? 4 : 5,
    nameMin: mob ? 22 : 28,
    /* 并行条：与 .bar / .b-ico / .b-name / .b-when 同步 */
    bPadL: mob ? 3 : 4, bPadR: mob ? 5 : 8, bGap: mob ? 4 : 6,
    bNameFs: mob ? 11.5 : 12.5, bWhenFs: mob ? 10 : 11,
    bUpdFs: mob ? 9.5 : 10, bUpdPadX: mob ? 3 : 4,
    bRelFs: mob ? 11 : 12, bRelPadX: mob ? 5 : 7
  };
}

function tlMeasureCtx(){
  if (!tlMeasureCtx._ctx) tlMeasureCtx._ctx = document.createElement('canvas').getContext('2d');
  return tlMeasureCtx._ctx;
}

/* 返回带缓存的文本宽度测量器；宽度略放大 3% + 2px，给分档留出安全垫 */
function tlMeasurer(m){
  var ctx = tlMeasureCtx();
  var cache = {};
  return function (text, weight, size, fam) {
    var s = String(text == null ? '' : text);
    var key = weight + '|' + size + '|' + fam + '|' + s;
    if (cache[key] !== undefined) return cache[key];
    ctx.font = weight + ' ' + size + 'px ' + m.fonts[fam];
    var w = ctx.measureText(s).width;
    var val = w * 1.03 + s.length * 0.12 + 2;
    cache[key] = val;
    return val;
  };
}

/* ── 竖轨单元 HTML ──────────────────────────────────────────── */
function tlRailHeadHtml(){
  return '<div class="g-rail rail-band rail-head" aria-hidden="true"><span class="rail-txt rail-txt--en">TYPE</span></div>';
}
function tlRailBandHtml(code){
  return '<div class="g-rail rail-band" aria-hidden="true"><span class="rail-txt rail-txt--code">' + esc(code) + '</span></div>';
}
function tlRailPlainHtml(){
  return '<div class="g-rail rail-plain" aria-hidden="true"><span class="rail-txt rail-txt--en">--</span></div>';
}
/* blank=true：同类型连续行的后续行只保留轨道底色，不重复图标与竖排类型名 */
function tlRailCatHtml(cat, blank){
  if (cat === '更新') cat = '活动'; // 竖轨上更新并入活动，不改数据 catLabel 与筛选
  var key = catKey(cat);
  return '<div class="g-rail cat-' + key + '" aria-hidden="true">' +
    (blank ? '' : '<span class="rail-ico">' + catIcon(cat) + '</span><span class="rail-txt">' + esc(cat) + '</span>') +
    '</div>';
}

/* ── 挂载与几何 ─────────────────────────────────────────────── */
function mountTimeline(list){
  var gantt = $('#gantt');
  var isSerial = state.view === 'serial';
  /* 并行模式去掉 48px 竖轨：--rail-w 置 0，标签列回到 --label-w 基准 */
  var railW = isSerial ? tlRailW() : 0;
  var labelW = isSerial ? railW : tlLabelW();
  var prevView = timelineMount ? timelineMount.view : null;
  var G = timelineDomain();
  tlPadEnd(G, EVENTS);
  gantt.style.setProperty('--dw', G.dw + 'px');
  gantt.style.setProperty('--rail-w', railW + 'px');
  gantt.style.width = (labelW + G.W) + 'px';
  timelineMount = { view: state.view, list: list, labelW: labelW, railW: railW, G: G, sig: '', plan: null };
  /* 时间轴[类型]的行归属在挂载时基于完整列表一次算定，滑动视窗只过滤显示。
     并行模式不需要（它每项独占一行，本就稳定）。 */
  if (isSerial) timelineMount.plan = tlBuildPlan(list, G);

  /* 先画一次让容器有内容可滚动，再定位：首次挂载定位到今天，日历选日定位到所选日期 */
  var targetDate = pendingDate;
  pendingDate = null;
  paintTimeline(true);
  if (targetDate) scrollToDate(targetDate, false);
  else if (prevView === null || prevView === 'list') scrollToToday(false);
  syncBackToday();
}

function timelineViewRange(){
  var m = timelineMount, sc = $('#ganttScroll'), G = m.G;
  var viewW = Math.max(60, sc.clientWidth - m.labelW);
  var px0 = sc.scrollLeft, px1 = sc.scrollLeft + viewW;
  var i0 = Math.max(0, Math.min(G.totalDays - 1, Math.floor(px0 / G.dw)));
  var i1 = Math.max(i0, Math.min(G.totalDays - 1, Math.ceil(px1 / G.dw)));
  return { px0: px0, px1: px1, viewW: viewW, i0: i0, i1: i1, sig: i0 + ':' + i1 };
}

function syncGanttWidth(m, gantt){
  var want = m.labelW + m.G.W;
  if (Math.abs((parseFloat(gantt.style.width) || 0) - want) > 0.5) gantt.style.width = want + 'px';
}

function setScrollX(x, animate){
  var sc = $('#ganttScroll');
  var max = Math.max(0, sc.scrollWidth - sc.clientWidth);
  var to = Math.max(0, Math.min(max, x));
  if (scrollAnim) { cancelAnimationFrame(scrollAnim); scrollAnim = 0; }
  var from = sc.scrollLeft;
  if (!animate || reducedMotion() || Math.abs(to - from) > 2600) {
    sc.scrollLeft = to;
    if (timelineMount) paintTimeline(true);
    return;
  }
  var t0 = performance.now(), dur = 300;
  var step = function (now) {
    var k = Math.min(1, (now - t0) / dur);
    var ease = 1 - Math.pow(1 - k, 3);
    sc.scrollLeft = from + (to - from) * ease;
    if (k < 1) {
      if (timelineMount && timelineMount.view === 'serial') paintTimeline(false);
      scrollAnim = requestAnimationFrame(step);
    }
    else { scrollAnim = 0; paintTimeline(true); }
  };
  scrollAnim = requestAnimationFrame(step);
}

function scrollToToday(animate){
  if (!timelineMount) return;
  var sc = $('#ganttScroll');
  var viewW = Math.max(120, sc.clientWidth - timelineMount.labelW);
  setScrollX(timelineMount.G.todayX - viewW * 0.35, animate);
}

/* ── 回到今天：横向滚动偏离今天时浮出，样式与回到顶部共用 ──── */
function syncBackToday(){
  var btn = document.getElementById('backToday');
  if (!btn) return;
  var show = false;
  if (timelineMount && state.view !== 'list' &&
      !document.documentElement.classList.contains('is-booting')) {
    var sc = $('#ganttScroll');
    var viewW = Math.max(120, sc.clientWidth - timelineMount.labelW);
    var max = Math.max(0, sc.scrollWidth - sc.clientWidth);
    var target = Math.max(0, Math.min(max, timelineMount.G.todayX - viewW * 0.35));
    show = Math.abs(sc.scrollLeft - target) > Math.max(60, viewW * 0.12);
  }
  if (btn.hidden === show) btn.hidden = !show;
}

function initBackToday(){
  var btn = document.getElementById('backToday');
  if (!btn) return;
  btn.addEventListener('click', function(){ scrollToToday(true); });
  var sc = $('#ganttScroll');
  if (sc) sc.addEventListener('scroll', syncBackToday, { passive: true });
  window.addEventListener('resize', syncBackToday, { passive: true });
  syncBackToday();
}

function scrollToDate(d, animate){
  if (!timelineMount) return;
  var sc = $('#ganttScroll');
  var G = timelineMount.G;
  var viewW = Math.max(120, sc.clientWidth - timelineMount.labelW);
  var x = (startOfDay(d).getTime() - G.vsMs) / DAY * G.dw;
  setScrollX(x - viewW * 0.12, animate);
}

function paintTimeline(force){
  var m = timelineMount;
  if (!m) return;
  var sc = $('#ganttScroll'), gantt = $('#gantt');
  var V = timelineViewRange();
  syncGanttWidth(m, gantt);
  var G = m.G;
  var t0 = G.vsMs + (V.px0 / G.dw) * DAY;
  if (m.view === 'serial') {
    if (!force && m.px0 === V.px0 && m.viewW === V.viewW) return;
    m.px0 = V.px0;
    m.viewW = V.viewW;
    var view = tlSerialView(m.plan, V, G.dw);
    var sig = V.sig + ':' + view.sig;
    if (force || sig !== m.sig) {
      m.sig = sig;
      paintSerial(view, G, V, t0);
    }
    view.gaps.forEach(function (height, i) { m.gaps[i].style.height = height; });
  } else {
    if (!force && V.sig === m.sig) return;
    m.sig = V.sig;
    var t1 = G.vsMs + (V.px1 / G.dw) * DAY;
    paintGantt(m.list.filter(function (e) { return eventInRange(e, t0, t1); }), G, V, t0, t1);
  }
  gantt.classList.toggle('is-scrolled', sc.scrollLeft > 2);
  syncBackToday();
}

/* ── 表头：竖轨(TYPE) + 轴条/日格 + 日期锚 + 视野内引线 ────── */
function headHtml(G, labelW, V, noRail){
  var vsMs = G.vsMs, dw = G.dw, W = G.W;
  var todayStart = startOfDay(NOW).getTime();
  var ov = '';
  var anchors = [];
  for (var i = V.i0; i <= V.i1; i++) {
    var d = new Date(vsMs + i * DAY);
    if (i === 0 || gameDay(d) === 1) anchors.push({ i: i, d: d, today: d.getTime() === todayStart });
  }
  var ti = Math.round((todayStart - vsMs) / DAY);
  if (ti >= V.i0 && ti <= V.i1 && !anchors.some(function (a) { return a.i === ti; })) {
    anchors.push({ i: ti, d: new Date(todayStart), today: true });
  }
  anchors.sort(function (a, b) { return a.i - b.i; });
  anchors.forEach(function (a) { ov += '<i class="ov-lead" style="left:' + (a.i * dw) + 'px"></i>'; });

  var anchorIdx = new Set(anchors.map(function (a) { return a.i; }));
  var h = '<div class="g-overlay" style="left:' + labelW + 'px;width:' + W + 'px">' + ov + '</div>';
  h += '<div class="g-row g-head">' + (noRail ? '' : tlRailHeadHtml()) +
       (noRail ? '<div class="g-label head-label">// 活动</div>' : '') +
       '<div class="g-track head-track" style="width:' + W + 'px"><div class="axis"></div>';
  var step = Math.max(1, Math.ceil(22 / dw));
  for (var j = V.i0; j <= V.i1; j++) {
    if (anchorIdx.has(j)) continue;
    if (j % step !== 0) continue;
    var dd = new Date(vsMs + j * DAY);
    var wk = gameDayOfWeek(dd) === 0 || gameDayOfWeek(dd) === 6;
    h += '<div class="t-day' + (wk ? ' wk' : '') + '" style="left:' + (j * dw) + 'px;width:' + dw + 'px">' + gameDay(dd) + '</div>';
  }
  anchors.forEach(function (a) {
    h += '<div class="t-anchor' + (a.today ? ' is-today' : '') + '" style="left:' + (a.i * dw) + 'px">' + fmtMD(a.d) + '</div>';
  });
  h += '</div></div>';
  return h;
}

/* ── 时间点图标：均沿用 .ico 组件规范（24×24 / currentColor） ── */
/* 通用时间点：向右下的粗箭头（stroke 3，比常规图标更重一口） */
function tlPointIcon(){
  return '<svg class="ico ico-point" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true">' +
    '<path d="M6 6l12 12"/><path d="M18 10v8h-8"/></svg>';
}

/* ── 统一的条目渲染：串行泳道与并行单行都调用它 ──────────────
   时间条、时间点的样式只有这一套标准，避免并行另起一套。
   ctx = { vsMs, veMs, dw, W, todayX, t0 }。 */
function tlBarHtml(e, ctx, slot){
  var vsMs = ctx.vsMs, veMs = ctx.veMs, dw = ctx.dw, W = ctx.W;
  var todayX = ctx.todayX, t0 = ctx.t0;
  var sT = tlSnapStart(e.s).getTime();
  var eT = e.e ? tlSnapEnd(e.e, e.s).getTime() : (e.kind === 'permanent' ? sT : veMs);
  var clipped = sT < t0 - 1;
  var left = slot ? slot.start : (sT - vsMs) / DAY * dw;
  var width = slot ? slot.end - slot.start : (eT - sT) / DAY * dw;
  if (!slot && e.kind === 'permanent') width = tlPermBarPx(e);
  /* 类型模式沿用排道时的几何，避免极短活动滑过视野左边缘时变成条。 */
  var pointLike = slot ? slot.point : tlIsPoint(e, width);
  if (slot && slot.point) {
    width = Math.max(0, width);
  } else if (e.kind === 'open') {
    width = Math.max(14, (veMs - sT) / DAY * dw - 6);
  } else if (width < 10 && !pointLike) {
    left = left + width / 2 - 5;
    width = 10;
  }
  var urgent = isUrgent(e);
  var cat = catOf(e);
  var key = catKey(cat);
  var cls = 'sr-bar cat-' + key + ' state-' + e.status + ' kind-' + e.kind + (clipped ? ' clip-left' : '') + (urgent ? ' urgent' : '');

  if (pointLike) {
    var cx = slot ? slot.x : left + Math.max(0, width) / 2;
    var zLeft = slot ? Math.max(0, Math.min(W - 10, slot.left)) : Math.max(0, Math.min(W - 10, cx - 5));
    var when = cat === '更新' ? '' :
      fmtMDHM(new Date(sT)) + (eT > sT ? ' → ' + fmtMDHM(new Date(eT)) : '');
    var relFull = e.status === 'ended' ? '已结束' : relLabel(e);
    var relMiniTxt = e.status === 'ended' ? '已结束' : relMini(e);
    /* 时间点只保留箭头符号，不再附加文字方框 */
    var pointIco = tlPointIcon();
    var limits = ' data-r="' + (slot ? slot.limitR : W) + '"';
    return '<div class="' + cls + ' sr-point"' + limits + ' data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '" style="left:' + zLeft.toFixed(1) + 'px;width:10px">' +
      pointIco +
      '<div class="sr-note"><span class="sr-note-in">' +
        '<span class="sr-ico">' + catIcon(cat) + '</span>' +
        '<span class="sr-name">' + esc(e.title) + '</span>' +
        (when ? '<span class="sr-when">' + esc(when) + '</span>' : '') +
        '<span class="sr-rel"><span class="sr-full">' + esc(relFull) + '</span><span class="sr-mini">' + esc(relMiniTxt) + '</span></span>' +
      '</span></div>' +
    '</div>';
  }

  /* 更新范围条：左端 ↘ 箭头对齐开始时间，条体从箭头右侧 13px 起（与时间点说明牌一致），右侧仍按结束时间成条 */
  var rangeUpdate = cat === '更新';
  if (rangeUpdate) cls += ' sr-update-range';
  var realW = Math.max(10, width);
  var progW = null;
  if (e.status === 'ongoing' && e.e) {
    progW = Math.max(0, Math.min(realW, todayX - left));
  } else if (e.status === 'ended' || e.status === 'permanent') {
    progW = realW; // 已结束 / 常驻已开始即按 100% 铺满底缘信号黄进度
  }
  if (rangeUpdate && progW !== null) progW = Math.max(0, progW - 13);
  var rel = e.status === 'ended' ? '已结束' : relLabel(e);
  var mini = e.status === 'ended' ? '已结束' : relMini(e);
  return '<div class="' + cls + '" data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '" style="left:' + left.toFixed(1) + 'px;width:' + realW.toFixed(1) + 'px">' +
    '<i class="sr-bg">' + (progW !== null ? '<i class="bar-prog" style="width:' + progW.toFixed(1) + 'px"></i>' : '') + '</i>' +
    (rangeUpdate ? tlPointIcon() : '') +
    '<div class="sr-in">' +
      '<span class="sr-ico">' + catIcon(cat) + '</span>' +
      '<span class="sr-name">' + esc(e.title) + '</span>' +
      '<span class="sr-rel"><span class="sr-full">' + esc(rel) + '</span><span class="sr-mini">' + esc(mini) + '</span></span>' +
    '</div>' +
  '</div>';
}

/* ── 并行视图 ───────────────────────────────────────────────── */
function paintGantt(visList, G, V, t0, t1){
  var gantt = $('#gantt');
  var labelW = timelineMount.labelW;
  var vsMs = G.vsMs, veMs = G.veMs, dw = G.dw, W = G.W, todayX = G.todayX;

  var h = headHtml(G, labelW, V, true);
  if (!visList.length) {
    h += '<div class="g-row g-none">' +
         '<div class="g-label"><span class="head-label">' + EMPTY_VIEW_TEXT + '</span></div>' +
         '<div class="g-track" style="width:' + W + 'px"></div></div>';
  }

  var hier = updateHierarchy(visList);
  var childMap = hier.childMap, attachedIds = hier.attachedIds;
  var byStart = function (a, b) { return (a.s - b.s) || ((a.e || a.s) - (b.e || b.s)); };
  var groups = DATA.games.map(function (g) { return { g: g, rows: visList.filter(function (e) { return e.game === g.id; }) }; })
    .filter(function (x) { return x.rows.length; });

  for (var gi = 0; gi < groups.length; gi++) {
    var g = groups[gi].g, rows = groups[gi].rows;
    var ordered = [];
    rows.filter(function (e) { return !attachedIds.has(e.id); }).sort(byStart).forEach(function (e) {
      ordered.push(e);
      var kids = childMap.get(e.id);
      if (kids) kids.slice().sort(byStart).forEach(function (k) { ordered.push(k); });
    });
    h += '<div class="g-row g-group game-' + esc(g.id) + '">' +
      '<div class="g-label">' + groupName(g, rows) + '</div>' +
      '<div class="g-track" style="width:' + W + 'px"></div></div>';

    for (var oi = 0; oi < ordered.length; oi++) {
      var e = ordered[oi];
      var isSub = attachedIds.has(e.id);
      var cat = catOf(e);
      var key = catKey(cat);
      /* 时间条/时间点完全复用串行的 tlBarHtml，不再保留并行的第二套渲染 */
      var barCtx = { vsMs: vsMs, veMs: veMs, dw: dw, W: W, todayX: todayX, t0: t0 };
      h += '<div class="g-row g-item cat-' + key + ' st-' + e.status + (isSub ? ' g-sub' : '') + '" data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '">' +
        '<div class="g-label">' +
          '<div class="r-head"><span class="r-ico">' + catIcon(cat) + '</span><span class="r-title"><span class="r-txt" title="' + esc(e.title) + '">' + (isSub ? '<span class="r-branch">↳</span>' : '') + esc(e.title) + '</span></span></div>' +
        '</div>' +
        '<div class="g-track" style="width:' + W + 'px">' + tlBarHtml(e, barCtx) + '</div>' +
      '</div>';
    }
  }

  gantt.innerHTML = h + '<div class="today-line g-today" style="left:' + (labelW + todayX).toFixed(1) + 'px"></div>';
  layoutSerialBars(gantt, V.px0, V.px1);
}

/* ── 时间轴[类型]：横滚只裁切既定的行，绝不重排 ───────────────
   在视窗外用一小段水平距离连续收放空道。高度只取决于卷动位置，
   往返、拖动滚动条、直接选日结果相同。日期刻度没变时只更新留白。 */
function tlSerialView(plan, V, dw){
  var groups = [], key = [], gaps = [];
  var buffer = 4 * dw;
  plan.forEach(function (group) {
    var rows = [], items = [], nearest = Infinity;
    group.lanes.forEach(function (lane, index) {
      var visible = [], distance = Infinity;
      lane.slots.forEach(function (slot) {
        var d = Math.max(slot.start - V.px1, V.px0 - slot.end);
        distance = Math.min(distance, d);
        if (d > 0) return;
        visible.push(slot);
        items.push(slot.e);
        key.push(slot.e.idx + (slot.start < V.px0 ? '-' : '+'));
      });
      if (distance >= buffer) return;
      nearest = Math.min(nearest, distance);
      var weight = Math.min(1, 1 - distance / buffer);
      rows.push({ lane: index, cat: lane.cat, slots: visible, weight: weight });
      if (!visible.length) key.push(group.game.id + '/' + index);
    });
    if (!rows.length) return;
    if (!items.length) gaps.push((1 - nearest / buffer) * 36 + 'px');
    rows.forEach(function (row) {
      if (!row.slots.length) gaps.push('calc(var(--row-h) * ' + row.weight.toFixed(4) + ')');
    });
    groups.push({ game: group.game, items: items, rows: rows });
  });
  if (!groups.some(function (group) { return group.items.length; })) return { groups: [], gaps: [], sig: '' };
  return { groups: groups, gaps: gaps, sig: key.join(',') };
}

function paintSerial(view, G, V, t0){
  var gantt = $('#gantt'), labelW = timelineMount.labelW;
  var barCtx = { vsMs: G.vsMs, veMs: G.veMs, dw: G.dw, W: G.W, todayX: G.todayX, t0: t0 };
  var h = headHtml(G, labelW, V);
  var focus = document.activeElement;
  var focusId = gantt.contains(focus) && focus.matches('.sr-bar') ? focus.dataset.i : null;
  view.groups.forEach(function (group) {
    var g = group.game, prev = null;
    if (group.items.length) {
      h += '<div class="g-row sr-group game-' + esc(g.id) + '">' + tlRailBandHtml(gameCode(g.id)) +
        '<div class="sr-group-in">' + groupName(g, group.items) + '</div>' +
        '<div class="sr-group-track" aria-hidden="true"></div></div>';
    } else {
      h += '<div class="sr-gap" aria-hidden="true"></div>';
    }
    group.rows.forEach(function (row) {
      if (!row.slots.length) {
        h += '<div class="sr-gap" aria-hidden="true">' + tlRailCatHtml(row.cat, true) + '</div>';
        return;
      }
      var sub = row.slots.every(function (s) { return catOf(s.e) === '更新'; });
      h += '<div class="g-row sr-lane cat-' + catKey(row.cat) + (sub ? ' sr-sub' : '') +
        '" data-lane="' + row.lane + '">' + tlRailCatHtml(row.cat, prev === row.cat) +
        '<div class="g-track" style="width:' + G.W + 'px">' +
        row.slots.map(function (s) { return tlBarHtml(s.e, barCtx, s); }).join('') + '</div></div>';
      prev = row.cat;
    });
  });
  if (!view.groups.length) {
    h += '<div class="g-row sr-none">' + tlRailPlainHtml() + '<span class="sr-none-in">' + EMPTY_VIEW_TEXT + '</span></div>';
  }
  gantt.innerHTML = h + '<div class="today-line g-today" style="left:' + (labelW + G.todayX).toFixed(1) + 'px"></div>';
  timelineMount.gaps = $$('.sr-gap', gantt);
  layoutSerialBars(gantt, V.px0, V.px1);
  if (focusId != null) {
    var next = gantt.querySelector('.sr-bar[data-i="' + focusId + '"]');
    if (next) next.focus({ preventScroll: true });
  }
}

/* 瞬时说明牌始终位于图标右侧。按同行下一项和视野右缘缩短，禁止镜像。 */
function tlPointNotes(points, px1){
  points.forEach(function (b) {
    var start = parseFloat(b.style.left) + 5 + 10;
    var available = Number(b.dataset.r) - start - 4;
    var width = Math.floor(Math.min(available, Math.max(0, px1 - start)));
    b.classList.toggle('sr-brief', width < 320);
    b.classList.toggle('sr-title-only', width < 210);
    var note = b.querySelector('.sr-note');
    note.style.maxWidth = width + 'px';
    note.style.display = width < 30 ? 'none' : '';
  });
}

/* ── 串行条分档与说明牌避让 ─────────────────────────────────── */
function layoutSerialBars(gantt, px0, px1){
  var m = tlMetrics();
  var tw = tlMeasurer(m);
  var TIERS = ['sr-c1', 'sr-c2', 'sr-c3', 'sr-c4', 'sr-c5'];
  var NEXT = { '': 'sr-c1', 'sr-c1': 'sr-c2', 'sr-c2': 'sr-c3', 'sr-c3': 'sr-c4', 'sr-c4': 'sr-c5' };

  /* 两种时间轴共用宽度分档，类型模式还要处理同一行的条和点。 */
  var rows = $$('.sr-lane', gantt).concat($$('.g-row.g-item:not(.sr-lane)', gantt));
  rows.forEach(function (row) {
    var bars = $$('.sr-bar:not(.sr-point)', row).map(function (b) {
      return { b: b, l: parseFloat(b.style.left) || 0, w: parseFloat(b.style.width) || 0 };
    });
    var points = $$('.sr-bar.sr-point', row);
    if (points.length) tlPointNotes(points, px1);

    if (!bars.length) return;
    bars.forEach(function (x) {
      var b = x.b;
      TIERS.forEach(function (c) { b.classList.remove(c); });
      var e = EVENTS[+b.dataset.i];
      if (!e) return;
      /* 左端被视野裁掉的长条：条内信息只按「从竖轨右缘到条尾」的可见宽度排版 */
      var inEl = b.querySelector('.sr-in');
      var w = x.w;
      if (row.classList.contains('sr-lane') && inEl) {
        w = Math.max(0, Math.min(x.l + x.w, px1) - Math.max(px0, x.l));
        inEl.style.maxWidth = w.toFixed(1) + 'px';
      } else if (b.classList.contains('clip-left') && inEl) {
        w = Math.max(0, Math.min(x.w, x.l + x.w - px0));
        inEl.style.maxWidth = w.toFixed(1) + 'px';
      }
      // 更新范围条的 ↘ 占左端 13px，条内文字随条体左缘让位，起止及进度不变。
      if (b.classList.contains('sr-update-range')) w -= 13 + m.gap;
      var rel = e.status === 'ended' ? '已结束' : relLabel(e);
      var mini = e.status === 'ended' ? '已结束' : relMini(e);
      var whenEl = b.querySelector('.sr-when');
      var whenW = whenEl ? tw(whenEl.textContent, 500, m.bWhenFs, 'tech') + m.gap : 0;
      var tFull = tw(e.title, 600, m.nameFs, 'sans');
      var relW = tw(rel, 600, m.relFs, 'tech') + m.relPadX * 2 + 2;
      var miniW = tw(mini, 600, m.relFs, 'tech') + m.relPadX * 2 + 2;
      var mini3W = tw(mini, 600, m.c3RelFs, 'tech') + m.c3RelPadX * 2 + 2;
      var nameNeed = Math.min(tFull, m.nameMin);
      var fullNeed = m.padL + m.ico + m.gap + tFull + whenW + m.gap + relW + m.padR + 2;
      var c1Need = m.padL + m.ico + m.gap + nameNeed + whenW + m.gap + relW + m.padR + 2;
      var c2Need = m.c2PadL + m.ico + m.c2Gap + nameNeed + m.c2Gap + miniW + m.c2PadR + 2;
      var c3Need = m.c3Pad * 2 + m.ico + m.c3Gap + mini3W + 2;
      var c4Need = m.ico + 8;
      if (w + 0.5 >= fullNeed) return;
      if (w + 0.5 >= c1Need) { b.classList.add('sr-c1'); return; }
      if (w + 0.5 >= c2Need) { b.classList.add('sr-c2'); return; }
      if (w + 0.5 >= c3Need) { b.classList.add('sr-c3'); return; }
      if (w + 0.5 >= c4Need) { b.classList.add('sr-c4'); return; }
      b.classList.add('sr-c5');
    });
  });

  /* 兜底：真实渲染后仍有文字超出条框，就降一档（先批量读，再批量写） */
  var fixes = [];
  $$('.sr-bar:not(.sr-point) .sr-in', gantt).forEach(function (inEl) {
    if (!inEl.clientWidth) return;
    if (inEl.scrollWidth > inEl.clientWidth + 0.5) fixes.push(inEl.parentNode);
  });
  fixes.forEach(function (bar) {
    if (!bar || !bar.classList) return;
    var cur = TIERS.find(function (c) { return bar.classList.contains(c); }) || '';
    var next = NEXT[cur];
    if (!next) return;
    if (cur) bar.classList.remove(cur);
    bar.classList.add(next);
  });
}

/* 顶层语句在 app.js 拼接完成后执行 */
initBackToday();
