/* ═══════════════════════════════════════════════════════════════
   Calendar 月历 · Endfield UI 规范
   与 app.js 同一 <script>，后声明的同名函数覆盖其 renderCalendar。
   焦点状态挂在 #calDock 节点上，避免顶层 const/let 与其他 part 冲突。
   ═══════════════════════════════════════════════════════════════ */

/* 当前 roving 焦点日：优先复用，越月时回退到选中日 / 今天 / 本月 1 号 */
function calFocusDate(dock) {
  const today = startOfDay(NOW);
  const inMonth = (x) => !!x && gameYear(x) === cal.y && gameMonth(x) === cal.m;
  let d = dock._calFocus;
  if (inMonth(d)) return d;
  if (inMonth(cal.sel)) { dock._calFocus = cal.sel; return cal.sel; }
  if (inMonth(today)) { dock._calFocus = today; return today; }
  d = gameDate(cal.y, cal.m, 1);
  dock._calFocus = d;
  return d;
}

/* 覆盖渲染：标题 + 翻月钮 + 星期 + 永远六行 + 页脚；格子带完整 ARIA 与 roving tabindex */
function renderCalendar() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  const first = gameDate(cal.y, cal.m, 1);
  const lead = (gameDayOfWeek(first) + 6) % 7;   // 周一为一周第一天
  const todayT = startOfDay(NOW).getTime();
  const selT = cal.sel.getTime();
  const focus = calFocusDate(dock);
  const focusT = focus.getTime();

  let rows = '';
  for (let r = 0; r < 6; r++) {
    let cells = '';
    for (let c = 0; c < 7; c++) {
      const i = r * 7 + c;
      const d = gameDate(cal.y, cal.m, 1 - lead + i);
      const out = gameMonth(d) !== cal.m || gameYear(d) !== cal.y;
      const wk = gameDayOfWeek(d) === 0 || gameDayOfWeek(d) === 6;
      const today = d.getTime() === todayT;
      const sel = d.getTime() === selT;
      const isFocus = d.getTime() === focusT;
      const key = fmtDate(d);
      const aria = `${gameYear(d)}年${gameMonth(d) + 1}月${gameDay(d)}日 ${WEEK[gameDayOfWeek(d)]}${today ? ' 今天' : ''}`;
      cells += `<button class="cal-day${out ? ' is-out' : ''}${wk ? ' is-wk' : ''}${today ? ' is-today' : ''}${sel ? ' is-sel' : ''}" type="button" role="gridcell" data-day="${key}" aria-label="${aria}" aria-selected="${sel}"${today ? ' aria-current="date"' : ''} tabindex="${isFocus ? '0' : '-1'}" title="${aria}">${gameDay(d)}</button>`;
    }
    rows += `<div class="cal-row" role="row">${cells}</div>`;
  }

  dock.innerHTML =
    `<div class="cal-head">` +
      `<span class="cal-title">${cal.y}.${pad(cal.m + 1)}</span>` +
      `<div class="cal-nav">` +
        `<button type="button" data-cal="-1" title="上一月" aria-label="上一月">‹</button>` +
        `<button type="button" data-cal="1" title="下一月" aria-label="下一月">›</button>` +
      `</div>` +
    `</div>` +
    `<div class="cal-week" aria-hidden="true">${CAL_WD.map((w) => `<span>${w}</span>`).join('')}</div>` +
    `<div class="cal-grid" role="grid" aria-label="${cal.y} 年 ${cal.m + 1} 月">${rows}</div>` +
    `<div class="cal-foot">` +
      `<span class="cal-sel-txt">${esc(fmtDate(cal.sel))} ${WEEK[gameDayOfWeek(cal.sel)]}</span>` +
      `<button type="button" data-cal-today="1" title="回到今天并定位时间轴">今天</button>` +
    `</div>`;
}

function calRestoreFocus() {
  const dock = document.getElementById('calDock');
  const cell = dock && dock.querySelector('.cal-day[tabindex="0"]');
  if (cell) { try { cell.focus({ preventScroll: true }); } catch (err) { cell.focus(); } }
}

/* 键盘：方向键一天/一周、Home/End 周首尾、PageUp/PageDown 换月、Enter/Space 选中；越月自动翻月 */
function calHandleKey(evt) {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  const cell = evt.target.closest('.cal-day');
  if (!cell) return;                       // 翻月/今天按钮保留原生键盘行为

  const [y, m, dd] = cell.dataset.day.split('-').map(Number);
  const base = gameDate(y, m - 1, dd);
  let d = base;
  const key = evt.key;
  const monStart = (gameDayOfWeek(base) + 6) % 7;   // 距本周一的天数

  if (key === 'ArrowLeft')        d = gameDate(y, m - 1, dd - 1);
  else if (key === 'ArrowRight')  d = gameDate(y, m - 1, dd + 1);
  else if (key === 'ArrowUp')     d = gameDate(y, m - 1, dd - 7);
  else if (key === 'ArrowDown')   d = gameDate(y, m - 1, dd + 7);
  else if (key === 'Home')        d = gameDate(y, m - 1, dd - monStart);
  else if (key === 'End')         d = gameDate(y, m - 1, dd + (6 - monStart));
  else if (key === 'PageUp' || key === 'PageDown') {
    const step = key === 'PageUp' ? -1 : 1;
    const tm = (m - 1) + step;
    const lastDay = gameDay(gameDate(y, tm + 1, 0));   // 目标月最后一天
    d = gameDate(y, tm, Math.min(dd, lastDay));
  } else if (key === 'Enter' || key === ' ' || key === 'Spacebar') {
    evt.preventDefault();
    cal.y = gameYear(d); cal.m = gameMonth(d); cal.sel = startOfDay(d);
    dock._calFocus = d;
    renderCalendar();
    calRestoreFocus();
    jumpToDate(cal.sel);
    return;
  } else return;

  evt.preventDefault();
  dock._calFocus = d;
  if (gameYear(d) !== cal.y || gameMonth(d) !== cal.m) {
    // 走出当前月：自动翻月并重绘
    cal.y = gameYear(d); cal.m = gameMonth(d);
    renderCalendar();
    calRestoreFocus();
  } else {
    // 同月：只移动 roving tabindex，不重绘（不丢焦点、不跳高）
    const want = fmtDate(d);
    const cells = dock.querySelectorAll('.cal-day');
    for (let i = 0; i < cells.length; i++) cells[i].tabIndex = cells[i].dataset.day === want ? 0 : -1;
    const target = dock.querySelector('.cal-day[data-day="' + want + '"]');
    if (target) { try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); } }
  }
}

/* 布局对齐：右栏与雷达并排时，把 #calDock 顶边对齐到第二个 .rd-col 的 .rd-scroll 顶边。
   >1100px（右栏单列）或 ≤820px（整栏堆叠）时归零，避免遮挡/溢出。 */
function calAlignDock() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  const radar = document.getElementById('radar');
  const w = window.innerWidth;
  const portrait = window.matchMedia('(min-width:768px) and (orientation:portrait)').matches;
  const stacked = w <= 820;     // ws-side 单列：日历在雷达下方
  const wide = w > 1100;        // workspace 双栏、ws-side 单列：雷达在上日历在下
  if (!portrait || stacked || wide) { dock.style.marginTop = ''; return; }

  const cols = radar ? radar.querySelectorAll('.rd-col') : [];
  const sc = cols.length > 1 ? cols[1].querySelector('.rd-scroll') : null;
  if (!sc) { dock.style.marginTop = ''; return; }

  // 复位到自然位置再测量，避免上一轮 margin 干扰差值
  dock.style.marginTop = '0px';
  const dockRect = dock.getBoundingClientRect();
  const scRect = sc.getBoundingClientRect();
  // 仅当确实并排（日历在「即将开启」列表右侧）时生效
  if (dockRect.left <= scRect.left) { dock.style.marginTop = ''; return; }
  const delta = scRect.top - dockRect.top;
  dock.style.marginTop = delta > 0 ? Math.round(delta) + 'px' : '';
}

(function initCalendarPart() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  dock.addEventListener('keydown', calHandleKey);
  // 入场动画（is-booting 移除后恢复播放，约 300ms）结束会移动 8px，结束后再对齐一次
  dock.addEventListener('animationend', (evt) => { if (evt.target === dock) calAlignDock(); });

  // 加载 / resize / ResizeObserver 三种时机对齐
  calAlignDock();
  window.addEventListener('load', calAlignDock);
  window.addEventListener('resize', calAlignDock, { passive: true });
  // 开屏 is-booting 移除后入场动画会移动日历位置（尺寸不变，ResizeObserver 不触发），
  // 监听 html class 变化在动画收尾后重新对齐
  if ('MutationObserver' in window) {
    try {
      const mo = new MutationObserver(() => calAlignDock());
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    } catch (err) { /* 不支持则忽略 */ }
  }
  if ('ResizeObserver' in window) {
    try {
      const ro = new ResizeObserver(() => calAlignDock());
      ro.observe(dock);
      const radar = document.getElementById('radar');
      if (radar) ro.observe(radar);
    } catch (err) { /* 不支持则忽略 */ }
  }
})();
