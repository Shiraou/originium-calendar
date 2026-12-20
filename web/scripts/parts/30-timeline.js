/* ═══════════════════════════════════════════════════════════════
   30-timeline · 时间轴重制（Schedule 排期 + 左侧类型竖轨 + ItemSlot 条目）
   说明：本文件拼接在 app.js 之后、同一个 <script> 内。
   覆盖的函数全部用 function 声明（整体提升，app.js 末尾 init 时即可生效）；
   不依赖任何顶层 const/let/赋值，测量画布惰性挂在函数属性上。
   ═══════════════════════════════════════════════════════════════ */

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
  gantt.style.setProperty('--dw', G.dw + 'px');
  gantt.style.setProperty('--rail-w', railW + 'px');
  gantt.style.width = (labelW + G.W) + 'px';
  timelineMount = { view: state.view, list: list, labelW: labelW, railW: railW, G: G, sig: '' };

  /* 先画一次让容器有内容可滚动，再定位：首次挂载定位到今天，日历选日定位到所选日期 */
  var targetDate = pendingDate;
  pendingDate = null;
  paintTimeline(true);
  if (targetDate) scrollToDate(targetDate, false);
  else if (prevView === null || prevView === 'list') scrollToToday(false);
  $('#todayBtn').disabled = false;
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
  if (scrollAnim) cancelAnimationFrame(scrollAnim);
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
    if (k < 1) scrollAnim = requestAnimationFrame(step);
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
  if (!force && V.sig === m.sig) { updateTimelineHint(V); return; }
  m.sig = V.sig;
  var G = m.G;
  var t0 = G.vsMs + (V.px0 / G.dw) * DAY;
  var t1 = G.vsMs + (V.px1 / G.dw) * DAY;
  var visList = m.list.filter(function (e) { return eventInRange(e, t0, t1); });
  if (m.view === 'serial') paintSerial(visList, G, V, t0, t1);
  else paintGantt(visList, G, V, t0, t1);
  gantt.classList.toggle('is-scrolled', sc.scrollLeft > 2);
  updateTimelineHint(V);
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

/* ── 并行视图 ───────────────────────────────────────────────── */
function paintGantt(visList, G, V, t0, t1){
  var gantt = $('#gantt');
  var labelW = timelineMount.labelW;
  var vsMs = G.vsMs, veMs = G.veMs, dw = G.dw, W = G.W, todayX = G.todayX;
  var m = tlMetrics();
  var tw = tlMeasurer(m);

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

  var ICO_NEED_EXTRA = 4;
  for (var gi = 0; gi < groups.length; gi++) {
    var g = groups[gi].g, rows = groups[gi].rows;
    var ordered = [];
    rows.filter(function (e) { return !attachedIds.has(e.id); }).sort(byStart).forEach(function (e) {
      ordered.push(e);
      var kids = childMap.get(e.id);
      if (kids) kids.slice().sort(byStart).forEach(function (k) { ordered.push(k); });
    });
    h += '<div class="g-row g-group">' +
      '<div class="g-label">' + groupName(g, rows) + '</div>' +
      '<div class="g-track" style="width:' + W + 'px"></div></div>';

    for (var oi = 0; oi < ordered.length; oi++) {
      var e = ordered[oi];
      var isSub = attachedIds.has(e.id);
      var cat = catOf(e);
      var key = catKey(cat);
      var sT = e.s.getTime();
      var eT = e.e ? e.e.getTime() : (e.kind === 'permanent' ? sT : veMs);
      var clipped = sT < t0 - 1;
      var left = (sT - vsMs) / DAY * dw;
      var width = (eT - sT) / DAY * dw;
      /* 常驻和零时长条目只占开始时刻的一个时间节点 */
      if (e.kind === 'open') {
        width = Math.max(14, (veMs - sT) / DAY * dw - 6);
      } else if (width < 10) {
        left = left + width / 2 - 5;
        width = 10;
      }
      var realW = Math.max(10, width);
      var tail = e.e ? (fmtMDHM(e.e) + ' 截止') : (e.status === 'permanent' ? (fmtMDHM(e.s) + ' 起') : '长期开放');
      /* 并行条内：更新标志 → 类型图标 → 活动名 → 截止时间；不再写文字类型标签与状态胶囊 */
      var isUpd = cat === '更新';
      var updW = isUpd ? tw('↳ 更新', 500, m.bUpdFs, 'sans') + m.bUpdPadX * 2 + 2 : 0;
      var updBadge = isUpd ? '<span class="b-upd">↳ 更新</span>' : '';
      var nameW = tw(e.title, 600, m.bNameFs, 'sans');
      var whenW = tw(tail, 500, m.bWhenFs, 'tech');
      var icoHtml = '<span class="b-ico">' + catIcon(cat) + '</span>';
      var nameHtml = '<span class="b-name">' + esc(e.title) + '</span>';
      var whenHtml = '<span class="b-when">' + esc(tail) + '</span>';
      var needFull = m.bPadL + updW + (isUpd ? m.bGap : 0) + m.barIco + m.bGap + nameW + m.bGap + whenW + m.bPadR + 2;
      var needName = m.bPadL + updW + (isUpd ? m.bGap : 0) + m.barIco + m.bGap + nameW + m.bPadR + 2;
      var needIco = m.bPadL + m.barIco + ICO_NEED_EXTRA;
      var badgeIcoNeed = m.bPadL + updW + (isUpd ? m.bGap : 0) + m.barIco + ICO_NEED_EXTRA;
      var inner = '';
      if (realW + 0.5 >= needFull) {
        inner = updBadge + icoHtml + nameHtml + whenHtml;
      } else if (realW + 0.5 >= (isUpd ? badgeIcoNeed + 26 : needName)) {
        inner = updBadge + icoHtml + nameHtml; // 名称过宽时由 .b-name 省略号收缩，不挤掉更新标志
      } else if (isUpd && realW + 0.5 >= badgeIcoNeed) {
        inner = updBadge + icoHtml;
      } else if (realW + 0.5 >= needIco) {
        inner = icoHtml;
      }
      var narrow = realW < 44;
      var progW = null;
      if (e.status === 'ongoing' && e.e) {
        progW = Math.max(0, Math.min(realW, todayX - left));
      } else if (e.status === 'ended') {
        progW = realW; // 已结束按 100% 铺满底缘信号黄进度
      }
      var urgent = isUrgent(e);
      h += '<div class="g-row g-item cat-' + key + ' st-' + e.status + (isSub ? ' g-sub' : '') + '" data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '">' +
        '<div class="g-label">' +
          '<div class="r-head"><span class="r-ico">' + catIcon(cat) + '</span><span class="r-title"><span class="r-txt" title="' + esc(e.title) + '">' + (isSub ? '<span class="r-branch">↳</span>' : '') + esc(e.title) + '</span></span></div>' +
        '</div>' +
        '<div class="g-track" style="width:' + W + 'px">' +
          '<div class="bar cat-' + key + ' state-' + e.status + ' kind-' + e.kind + (clipped ? ' clip-left' : '') + (urgent ? ' urgent' : '') + (narrow ? ' bar-sm' : '') + '" data-i="' + e.idx + '"' +
               ' style="left:' + left.toFixed(1) + 'px;width:' + realW.toFixed(1) + 'px">' +
            (progW !== null ? '<i class="bar-prog" style="width:' + progW.toFixed(1) + 'px"></i>' : '') + inner +
          '</div>' +
        '</div>' +
      '</div>';
    }
  }

  gantt.innerHTML = h + '<div class="today-line g-today" style="left:' + (labelW + todayX).toFixed(1) + 'px"></div>';
}

/* ── 串行视图 ───────────────────────────────────────────────── */
function paintSerial(visList, G, V, t0, t1){
  var gantt = $('#gantt');
  var labelW = timelineMount ? timelineMount.labelW : tlRailW();
  var vsMs = G.vsMs, veMs = G.veMs, dw = G.dw, W = G.W, todayX = G.todayX;

  var h = headHtml(G, labelW, V);
  /* 竖轨合并：相邻同类行只在该组首行显示图标+竖排类型名；「更新」在竖轨上并入「活动」 */
  var railPrev = null;

  var barOf = function (e) {
    var sT = e.s.getTime();
    var eT = e.e ? e.e.getTime() : (e.kind === 'permanent' ? sT : veMs);
    var clipped = sT < t0 - 1;
    var zero = !!e.e && eT <= sT;
    var left = (sT - vsMs) / DAY * dw;
    var width = (eT - sT) / DAY * dw;
    /* 常驻活动与零时长更新节点：菱形节点 + 说明标签 */
    var pointLike = zero || e.kind === 'permanent' || (e.kind === 'timed' && !clipped && width < 44);
    if (e.kind === 'open') {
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
      var cx = left + Math.max(0, width) / 2;
      var zLeft = Math.max(0, Math.min(W - 10, cx - 5));
      var when = zero ? fmtMDHM(e.s) : (e.kind === 'permanent' ? (fmtMDHM(e.s) + ' 起') : (fmtMDHM(e.s) + ' → ' + fmtMDHM(e.e)));
      var relFull = e.status === 'ended' ? '已结束' : relLabel(e);
      var relMiniTxt = e.status === 'ended' ? '已结束' : relMini(e);
      return '<div class="' + cls + ' sr-point" data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '" style="left:' + zLeft.toFixed(1) + 'px;width:10px">' +
        '<i class="sr-dot"></i>' +
        '<div class="sr-note">' +
          '<span class="sr-ico">' + catIcon(cat) + '</span>' +
          '<span class="sr-name">' + esc(e.title) + '</span>' +
          '<span class="sr-when">' + esc(when) + '</span>' +
          '<span class="sr-rel"><span class="sr-full">' + esc(relFull) + '</span><span class="sr-mini">' + esc(relMiniTxt) + '</span></span>' +
        '</div>' +
      '</div>';
    }
    var realW = Math.max(10, width);
    var progW = null;
    if (e.status === 'ongoing' && e.e) {
      progW = Math.max(0, Math.min(realW, todayX - left));
    } else if (e.status === 'ended') {
      progW = realW; // 已结束按 100% 铺满底缘信号黄进度
    }
    var rel = e.status === 'ended' ? '已结束' : relLabel(e);
    var mini = e.status === 'ended' ? '已结束' : relMini(e);
    return '<div class="' + cls + '" data-i="' + e.idx + '" tabindex="0" role="button" aria-label="' + esc(eventAccessibleName(e)) + '" style="left:' + left.toFixed(1) + 'px;width:' + realW.toFixed(1) + 'px">' +
      '<i class="sr-bg">' + (progW !== null ? '<i class="bar-prog" style="width:' + progW.toFixed(1) + 'px"></i>' : '') + '</i>' +
      '<div class="sr-in">' +
        '<span class="sr-ico">' + catIcon(cat) + '</span>' +
        '<span class="sr-name">' + esc(e.title) + '</span>' +
        '<span class="sr-rel"><span class="sr-full">' + esc(rel) + '</span><span class="sr-mini">' + esc(mini) + '</span></span>' +
      '</div>' +
    '</div>';
  };

  var hier = updateHierarchy(visList);
  var childMap = hier.childMap, attachedIds = hier.attachedIds;
  var byStart = function (a, b) { return (a.s - b.s) || ((a.e || a.s) - (b.e || b.s)); };
  var lanesOf = function (items) {
    var lanes = [];
    items.slice().sort(byStart).forEach(function (e) {
      var st = e.s.getTime();
      var en = e.e ? e.e.getTime() : Infinity;
      var lane = lanes.find(function (L) { return L.end <= st; });
      if (!lane) { lane = { end: -Infinity, items: [] }; lanes.push(lane); }
      lane.items.push(e);
      lane.end = Math.max(lane.end, en);
    });
    return lanes.map(function (L) { return L.items; });
  };
  var laneHtml = function (evs, opts) {
    opts = opts || {};
    var cat = opts.sub ? '更新' : catOf(evs[0]);
    var key = catKey(cat);
    /* 竖轨：更新归入活动；连续同类的后续行只保留底色，不重复图标与文字 */
    var railCat = (cat === '更新') ? '活动' : cat;
    var railBlank = (railCat === railPrev);
    railPrev = railCat;
    return '<div class="g-row sr-lane' + (opts.sub ? ' sr-sub' : '') + ' cat-' + key + '">' +
        tlRailCatHtml(railCat, railBlank) +
        '<div class="g-track" style="width:' + W + 'px">' +
          (opts.tag ? '<span class="sr-sub-tag">↳ 更新</span>' : '') +
          evs.map(barOf).join('') +
        '</div>' +
      '</div>';
  };

  for (var gi = 0; gi < DATA.games.length; gi++) {
    var g = DATA.games[gi];
    var rows = visList.filter(function (e) { return e.game === g.id; });
    if (!rows.length) continue;
    h += '<div class="g-row sr-group">' + tlRailBandHtml(gameCode(g.id)) +
      '<div class="sr-group-in">' + groupName(g, rows) + '</div>' +
      '<div class="sr-group-track" aria-hidden="true"></div></div>';
    railPrev = null; // 分组行截断竖轨合并

    CAT_LABELS.forEach(function (cat) {
      if (cat === '更新') {
        var upd = rows.filter(function (e) { return catOf(e) === '更新' && !attachedIds.has(e.id); });
        if (!upd.length) return;
        lanesOf(upd).forEach(function (evs) { h += laneHtml(evs); });
        return;
      }
      var main = rows.filter(function (e) { return catOf(e) === cat && !attachedIds.has(e.id); });
      if (!main.length) return;

      var series = new Map();
      main.forEach(function (e) {
        var key = e.seriesKey || titleNorm(e.title);
        if (!series.has(key)) series.set(key, []);
        series.get(key).push(e);
      });
      var blocks = Array.from(series.values())
        .map(function (evs) { return evs.slice().sort(byStart); })
        .sort(function (a, b) { return (a[0].s - b[0].s) || (a[0].idx - b[0].idx); });

      blocks.forEach(function (evs) {
        lanesOf(evs).forEach(function (laneEvs) {
          h += laneHtml(laneEvs);
          laneEvs.forEach(function (e) {
            var kids = childMap.get(e.id);
            if (!kids || !kids.length) return;
            lanesOf(kids).forEach(function (kevs, ki) { h += laneHtml(kevs, { sub: true, tag: ki === 0 }); });
          });
        });
      });
    });
  }

  if (!visList.length) {
    h += '<div class="g-row sr-none">' + tlRailPlainHtml() + '<span class="sr-none-in">' + EMPTY_VIEW_TEXT + '</span></div>';
  }

  gantt.innerHTML = h + '<div class="today-line g-today" style="left:' + (labelW + todayX).toFixed(1) + 'px"></div>';
  layoutSerialBars(gantt, V.px0, V.px1);
}

/* ── 串行条分档与说明牌避让 ─────────────────────────────────── */
function layoutSerialBars(gantt, px0, px1){
  var m = tlMetrics();
  var tw = tlMeasurer(m);
  var TIERS = ['sr-c1', 'sr-c2', 'sr-c3', 'sr-c4', 'sr-c5'];
  var NEXT = { '': 'sr-c1', 'sr-c1': 'sr-c2', 'sr-c2': 'sr-c3', 'sr-c3': 'sr-c4', 'sr-c4': 'sr-c5' };

  $$('.sr-lane', gantt).forEach(function (row) {
    var bars = $$('.sr-bar:not(.sr-point)', row).map(function (b) {
      return { b: b, l: parseFloat(b.style.left) || 0, w: parseFloat(b.style.width) || 0 };
    });
    var points = $$('.sr-bar.sr-point', row);
    var info = null;
    if (points.length) {
      info = points.map(function (b) {
        var note = b.querySelector('.sr-note');
        return { b: b, note: note, x: (parseFloat(b.style.left) || 0) + 5, w: note ? note.getBoundingClientRect().width : 0 };
      });
      info.forEach(function (p, i) {
        var prevX = i > 0 ? info[i - 1].x : px0;
        var nextX = i < info.length - 1 ? info[i + 1].x : px1;
        var gapL = p.x - prevX, gapR = nextX - p.x;
        var viewL = p.x - px0, viewR = px1 - p.x;
        var need = p.w + 22;
        /* 同一行若混排条与时间节点，标签不能压到条上 */
        var zoneL = p.x - 10 - p.w - 8, zoneR = p.x + 10 + p.w + 8;
        var hitR = bars.some(function (x) { return p.x + 10 < x.l + x.w && zoneR > x.l; });
        var hitL = bars.some(function (x) { return zoneL < x.l + x.w && p.x - 10 > x.l; });
        /* 代价：压条 < 压邻点 < 超出右缘（可滚动） < 超出左缘（会被竖轨遮住） */
        var costR = (hitR ? 8000 : 0) +
          (gapR < need ? 6000 + (need - gapR) : 0) +
          (viewR < need ? 1500 + (need - viewR) : 0);
        var costL = (hitL ? 8000 : 0) +
          (gapL < need ? 6000 + (need - gapL) : 0) +
          (viewL < need ? 12000 + (need - viewL) * 2 : 0);
        p.b.classList.toggle('sr-left', costL < costR);
      });
    }

    /* 更新节点标志：贴到本行第一个时间点标志（菱形/圆点）之前；被条/说明牌压住就收起 */
    var tagEl = row.querySelector('.sr-sub-tag');
    if (tagEl) {
      var tagW = tagEl.offsetWidth;
      if (tagW > 0 && info && info.length) {
        var first = info.reduce(function (a, b) { return b.x < a.x ? b : a; }, info[0]);
        var tagL = first.x - 5 - tagW - 5, tagR = tagL + tagW;
        var hitTag = bars.some(function (x) { return x.l < tagR + 4 && x.l + x.w > tagL - 4; });
        if (!hitTag) {
          hitTag = info.some(function (p) {
            var isLeft = p.b.classList.contains('sr-left');
            var nl = isLeft ? (p.x - 13 - p.w) : (p.x - 5);
            var nr = nl + p.w + (isLeft ? 5 : 18);
            return nl < tagR + 4 && nr > tagL - 4;
          });
        }
        if (tagL < px0 + 4) hitTag = true; // 会被竖轨遮住
        tagEl.classList.toggle('is-tucked', hitTag);
        if (!hitTag) tagEl.style.left = tagL.toFixed(1) + 'px';
      } else {
        tagEl.classList.add('is-tucked');
      }
    }

    if (!bars.length) return;
    bars.forEach(function (x) {
      var b = x.b;
      TIERS.forEach(function (c) { b.classList.remove(c); });
      var e = EVENTS[+b.dataset.i];
      if (!e) return;
      /* 左端被视野裁掉的长条：条内信息只按「从竖轨右缘到条尾」的可见宽度排版 */
      var inEl = b.querySelector('.sr-in');
      var w = x.w;
      if (b.classList.contains('clip-left') && inEl) {
        w = Math.max(0, Math.min(x.w, x.l + x.w - px0));
        inEl.style.maxWidth = w.toFixed(1) + 'px';
      }
      var rel = e.status === 'ended' ? '已结束' : relLabel(e);
      var mini = e.status === 'ended' ? '已结束' : relMini(e);
      var tFull = tw(e.title, 600, m.nameFs, 'sans');
      var relW = tw(rel, 600, m.relFs, 'tech') + m.relPadX * 2 + 2;
      var miniW = tw(mini, 600, m.relFs, 'tech') + m.relPadX * 2 + 2;
      var mini3W = tw(mini, 600, m.c3RelFs, 'tech') + m.c3RelPadX * 2 + 2;
      var nameNeed = Math.min(tFull, m.nameMin);
      var fullNeed = m.padL + m.ico + m.gap + tFull + m.gap + relW + m.padR + 2;
      var c1Need = m.padL + m.ico + m.gap + nameNeed + m.gap + relW + m.padR + 2;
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
  $$('.sr-lane .sr-bar:not(.sr-point) .sr-in', gantt).forEach(function (inEl) {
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
