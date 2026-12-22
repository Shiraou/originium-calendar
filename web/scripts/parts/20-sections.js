/* ═══════════════════════════════════════════════════════════════
   20-sections · 统计块 / 近期关注 ScrollArea（与 app.js 拼接在同一 <script>）
   函数声明会被提升（app.js 末尾 init 时即可调用）；顶层不存放 init 阶段
   就被 renderStats / renderRadar 使用的 const/let。
   ═══════════════════════════════════════════════════════════════ */

/* ============ 统计块（Stat 标准） ============ */
function renderStats() {
  const scope = EVENTS.filter(inScope);
  const counts = { ongoing: 0, upcoming: 0, ended: 0, permanent: 0 };
  scope.forEach((e) => { counts[e.status] = (counts[e.status] || 0) + 1; });
  const defs = [
    { label: '全部排期', n: scope.length, key: true, delta: counts.upcoming },
    { label: '进行中', n: counts.ongoing },
    { label: '即将开始', n: counts.upcoming },
    { label: '常驻', n: counts.permanent },
    { label: '已结束', n: counts.ended }
  ];
  $('#stats').innerHTML = defs.map((d) =>
    `<div class="stat${d.key ? ' is-key' : ''}">
      <p class="micro"><span class="sl">//</span> ${d.label}</p>
      <p class="stat-val"><span class="stat-num" data-n="${d.n}">${d.n}</span><span class="stat-unit">项</span>${d.key ? `<span class="stat-delta" title="即将开始 ${d.delta} 项">+${d.delta}</span>` : ''}</p>
    </div>`).join('');
}

/* ============ 近期关注：ScrollArea + 单一「查看全部」 ============ */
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

  const col = (title, sub, items, kind) => {
    const head = `<div class="rd-head"><span class="rd-title">${title}</span><span class="rd-n">${items.length}</span><span class="rd-sub">${sub}</span></div>`;
    let inner;
    if (!items.length) {
      inner = `<div class="rd-scroll"><div class="rd-empty">这段时间没有${kind === 'end' ? '要截止' : '要开启'}的活动。</div></div>`;
    } else {
      const rows = items.map((it) => {
        const e = it.e;
        const urgent = kind === 'end' && it.rem <= 3 * DAY;
        const big = kind === 'end'
          ? (it.rem <= DAY ? `<b>${Math.max(1, Math.round(it.rem / HOUR))} Hours</b><small>后截止</small>` : `<b>${Math.ceil(it.rem / DAY)} Days</b><small>后截止</small>`)
          : (it.wait <= DAY ? `<b>${Math.max(1, Math.round(it.wait / HOUR))} Hours</b><small>后开启</small>` : `<b>${Math.ceil(it.wait / DAY)} Days</b><small>后开启</small>`);
        const when = kind === 'end' ? fmtMDHM(e.e) : fmtMDHM(e.s);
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
      inner = `<div class="rd-scroll"><div class="rd-list">${rows}</div></div>`;
    }
    return `<div class="rd-col" data-kind="${kind}">${head}<div class="rd-body">${inner}<div class="rd-rail" aria-hidden="true"><i class="rd-thumb"></i></div></div></div>`;
  };

  const total = ends.length + starts.length;
  $('#radar').innerHTML =
    `<div class="rd-cols">` +
      col('即将截止', '未来 7 天', ends, 'end') +
      col('即将开启', '未来 14 天', starts, 'start') +
    `</div>` +
    `<div class="rd-foot"><button class="rd-more" type="button" title="查看全部 ${total} 项">查看全部<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="butt" stroke-linejoin="miter" aria-hidden="true"><path d="M5 5l14 14M19 7v12H7"/></svg></button></div>`;
  ocSyncRadarScroll();
}

/* 自定义滚动条滑块同步：长度=可见比例（最短 16px），位置随 scrollTop */
function ocUpdateRadarThumb(sc) {
  if (!sc) return;
  const col = sc.closest('.rd-col');
  if (!col || !col.classList.contains('is-scroll')) return;
  const body = sc.parentElement;
  const rail = body ? body.querySelector('.rd-rail') : null;
  const thumb = rail ? rail.querySelector('.rd-thumb') : null;
  if (!rail || !thumb) return;
  const trackH = sc.clientHeight;
  if (trackH <= 0) return;
  const scrollH = sc.scrollHeight;
  const maxScroll = scrollH - trackH;
  const thumbH = Math.max(16, Math.min(trackH, trackH * trackH / Math.max(scrollH, 1)));
  const top = maxScroll > 1
    ? (trackH - thumbH) * Math.max(0, Math.min(1, sc.scrollTop / maxScroll))
    : 0;
  thumb.style.height = thumbH.toFixed(2) + 'px';
  thumb.style.top = top.toFixed(2) + 'px';
}

function ocHandleRadarScroll(evt) {
  const sc = evt.currentTarget;
  if (sc && sc.classList && sc.classList.contains('rd-scroll')) ocUpdateRadarThumb(sc);
}

/* 滚动穿透：滚动区已到顶且继续上滚、或已到底且继续下滚时，不调用 preventDefault，
   把滚轮/触摸交还原生滚动，让整页继续滚动。区内部同样交给原生滚动，滑块仍由
   scroll 事件同步；不在 document/body 上挂全局 wheel，避免影响页面其它区域。 */
function ocBindRadarScrollThrough(sc) {
  if (sc.__ocThroughBound) return;
  sc.__ocThroughBound = true;

  // dy > 0 表示向下滚（内容上移）；dy < 0 表示向上滚
  const atEdge = (dy) => dy < 0
    ? sc.scrollTop <= 0
    : sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1;

  sc.addEventListener('wheel', (evt) => {
    if (!sc.classList || !sc.classList.contains('rd-scroll')) return;
    const dy = evt.deltaMode === 1 ? evt.deltaY * 16 : evt.deltaY;
    if (!dy) return;
    if (atEdge(dy)) return;            // 边界：放行，滚动穿透到整页
    // 区内部：仍放行，由原生滚动处理，scroll 事件负责同步自定义滚动条
  }, { passive: false });

  let startY = null;
  sc.addEventListener('touchstart', (evt) => {
    startY = evt.touches.length ? evt.touches[0].clientY : null;
  }, { passive: true });
  sc.addEventListener('touchmove', (evt) => {
    if (startY == null || !evt.touches.length) return;
    const dy = startY - evt.touches[0].clientY; // 手指向上滑 dy>0，等价向下滚
    if (!dy) return;
    if (atEdge(dy)) return;            // 边界：放行，触摸滚动穿透到整页
  }, { passive: false });
  const clearTouch = () => { startY = null; };
  sc.addEventListener('touchend', clearTouch, { passive: true });
  sc.addEventListener('touchcancel', clearTouch, { passive: true });
}

/* 溢出检测：仅真正溢出时给 .rd-col 加 .is-scroll、给 .rd-scroll 可聚焦语义 */
function ocSyncRadarScroll() {
  const radar = document.getElementById('radar');
  if (!radar) return;
  $$('#radar .rd-col').forEach((col) => {
    const sc = col.querySelector('.rd-scroll');
    if (!sc) return;
    if (!sc.__ocScrollBound) {
      sc.__ocScrollBound = true;
      sc.addEventListener('scroll', ocHandleRadarScroll, { passive: true });
    }
    ocBindRadarScrollThrough(sc);
    const measure = () => sc.scrollHeight - sc.clientHeight > 1;
    let overflow = measure();
    col.classList.toggle('is-scroll', overflow);
    const again = measure();
    if (again !== overflow) {
      overflow = again;
      col.classList.toggle('is-scroll', overflow);
    }
    if (overflow) {
      sc.setAttribute('tabindex', '0');
      sc.setAttribute('role', 'region');
      sc.setAttribute('aria-label', col.dataset.kind === 'start' ? '即将开启活动列表' : '即将截止活动列表');
      ocUpdateRadarThumb(sc);
    } else {
      sc.removeAttribute('tabindex');
      sc.removeAttribute('role');
      sc.removeAttribute('aria-label');
      sc.scrollTop = 0;
    }
  });
}

/* 顶层 IIFE：在 app.js 初始化之后执行，绑定滚动条点击/拖动、resize 与 ResizeObserver */
(function initSections() {
  const radar = document.getElementById('radar');
  if (!radar) return;

  let drag = null;
  const endDrag = (evt) => {
    if (!drag) return;
    const rail = drag.rail;
    rail.classList.remove('is-dragging');
    if (evt && evt.pointerId != null) {
      try {
        if (rail.hasPointerCapture && rail.hasPointerCapture(evt.pointerId)) rail.releasePointerCapture(evt.pointerId);
      } catch (err) { /* ignore */ }
    }
    drag = null;
  };

  radar.addEventListener('pointerdown', (evt) => {
    if (evt.button != null && evt.button !== 0) return;
    const target = evt.target;
    if (!target || !target.closest) return;
    const rail = target.closest('.rd-rail');
    if (!rail) return;
    const col = rail.closest('.rd-col');
    const sc = col ? col.querySelector('.rd-scroll') : null;
    if (!sc || !col.classList.contains('is-scroll')) return;
    const maxScroll = sc.scrollHeight - sc.clientHeight;
    if (maxScroll <= 1) return;
    const r = rail.getBoundingClientRect();
    const trackH = r.height;
    if (trackH <= 0) return;
    const thumbH = Math.max(16, Math.min(trackH, trackH * sc.clientHeight / sc.scrollHeight));
    if (target.closest('.rd-thumb')) {
      evt.preventDefault();
      drag = { rail, sc, startY: evt.clientY, startTop: sc.scrollTop, trackH, thumbH, pointerId: evt.pointerId };
      rail.classList.add('is-dragging');
      try { rail.setPointerCapture(evt.pointerId); } catch (err) { /* ignore */ }
    } else {
      evt.preventDefault();
      const y = evt.clientY - r.top;
      const span = Math.max(1, trackH - thumbH);
      const top = Math.max(0, Math.min(span, y - thumbH / 2));
      sc.scrollTop = (top / span) * maxScroll;
      ocUpdateRadarThumb(sc);
    }
  });

  radar.addEventListener('pointermove', (evt) => {
    if (!drag) return;
    if (!drag.sc.isConnected) { endDrag(evt); return; }
    evt.preventDefault();
    const span = Math.max(1, drag.trackH - drag.thumbH);
    const maxScroll = Math.max(0, drag.sc.scrollHeight - drag.sc.clientHeight);
    const dy = evt.clientY - drag.startY;
    drag.sc.scrollTop = Math.max(0, Math.min(maxScroll, drag.startTop + (dy / span) * maxScroll));
    ocUpdateRadarThumb(drag.sc);
  });
  radar.addEventListener('pointerup', endDrag);
  radar.addEventListener('pointercancel', endDrag);

  let rzRaf = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(rzRaf);
    rzRaf = requestAnimationFrame(ocSyncRadarScroll);
  });
  if (window.ResizeObserver) {
    let roRaf = 0;
    try {
      const ro = new ResizeObserver(() => {
        cancelAnimationFrame(roRaf);
        roRaf = requestAnimationFrame(ocSyncRadarScroll);
      });
      ro.observe(radar);
    } catch (err) { /* ignore */ }
  }
  ocSyncRadarScroll();
})();
