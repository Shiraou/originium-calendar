/* ═══════════════════════════════════════════════════════════════
   Calendar 月历 · Endfield UI 规范
   与 app.js 同一 <script>，后声明的同名函数覆盖其 renderCalendar。
   结构只建一次，之后就地更新格子：翻月不重挂 DOM、焦点不受影响。
   状态全部挂在 #calDock 节点上，避免顶层 const/let 与其他 part 冲突。
   ═══════════════════════════════════════════════════════════════ */

/* 翻月动效时长，对应设计规范 --duration-base（本项目的 --d-base） */
const CAL_FLIP_MS = 300;

/* 读屏用完整日期名：WEEK 是「周五」，规范要「星期五」 */
function calDayName(d) {
  return WEEK[gameDayOfWeek(d)].replace('周', '星期');
}

/* roving 焦点日：优先复用，越月时回退到选中日 / 今天 / 本月 1 号 */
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

/* 只建一次骨架：标题（aria-live）命名网格；星期行；六行 × 7 格；页脚 */
function calBuildDock(dock) {
  let rows = '';
  for (let r = 0; r < 6; r++) {
    let cells = '';
    for (let c = 0; c < 7; c++) {
      cells += '<button class="cal-day" type="button" role="gridcell"></button>';
    }
    rows += `<div class="cal-row" role="row">${cells}</div>`;
  }
  dock.innerHTML =
    `<div class="cal-head">` +
      `<button type="button" class="cal-nav" data-cal="-1" title="上一月" aria-label="上一月">‹</button>` +
      `<span class="cal-title" id="calTitle" aria-live="polite"></span>` +
      `<button type="button" class="cal-nav" data-cal="1" title="下一月" aria-label="下一月">›</button>` +
    `</div>` +
    `<div class="cal-week" aria-hidden="true">${CAL_WD.map((w) => `<span>${w}</span>`).join('')}</div>` +
    `<div class="cal-grid" role="grid" aria-labelledby="calTitle">${rows}</div>` +
    `<div class="cal-foot">` +
      `<span class="cal-sel-txt"></span>` +
      `<button type="button" class="btn btn--sm" data-cal-today="1" title="回到今天并定位时间轴">今天</button>` +
    `</div>`;
  dock._calCells = Array.prototype.slice.call(dock.querySelectorAll('.cal-day'));
  dock._calTitle = dock.querySelector('.cal-title');
  dock._calGrid = dock.querySelector('.cal-grid');
  dock._calSelTxt = dock.querySelector('.cal-sel-txt');
  dock._calBuilt = true;
}

/* 就地渲染：标题 + 42 个格子的内容/状态 + 页脚；按月变化触发翻月动效 */
function renderCalendar() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  const first = !dock._calBuilt;
  if (first) calBuildDock(dock);

  const prev = dock._calYM;
  const monthChanged = !first && !!prev && (prev.y !== cal.y || prev.m !== cal.m);
  const now = (window.performance && performance.now) ? performance.now() : Date.now();

  /* 新月份从翻的那一侧来；上一次没播完又翻则直接换（连翻不播，避免格子一直闪） */
  let anim = '';
  if (monthChanged && !reducedMotion()) {
    const forward = (cal.y * 12 + cal.m) > (prev.y * 12 + prev.m);
    if (now >= (dock._calAnimUntil || 0)) {
      anim = forward ? 'cal-anim-next' : 'cal-anim-prev';
      dock._calAnimUntil = now + CAL_FLIP_MS;
    }
  }
  dock._calYM = { y: cal.y, m: cal.m };
  if (first) dock._calAnimUntil = 0;

  /* 标题：以月份标题命名网格，文字变化即被 aria-live 播报 */
  const titleText = `${cal.y}年${cal.m + 1}月`;
  if (dock._calTitle.textContent !== titleText) dock._calTitle.textContent = titleText;

  const firstDay = gameDate(cal.y, cal.m, 1);
  const lead = (gameDayOfWeek(firstDay) + 6) % 7;   // 周一为一周第一天
  const todayT = startOfDay(NOW).getTime();
  const selT = cal.sel.getTime();
  // 选中日变化时把 Tab 停靠点同步到它（没选则今天）；方向键移动只改 roving 焦点，不改动这里
  if (!first && dock._calLastSel !== selT && gameYear(cal.sel) === cal.y && gameMonth(cal.sel) === cal.m) {
    dock._calFocus = cal.sel;
  }
  dock._calLastSel = selT;
  const focusT = calFocusDate(dock).getTime();

  const cells = dock._calCells;
  for (let i = 0; i < 42; i++) {
    const btn = cells[i];
    const d = gameDate(cal.y, cal.m, 1 - lead + i);
    const out = gameMonth(d) !== cal.m || gameYear(d) !== cal.y;
    const wk = gameDayOfWeek(d) === 0 || gameDayOfWeek(d) === 6;
    const today = d.getTime() === todayT;
    const sel = d.getTime() === selT;
    const isFocus = d.getTime() === focusT;
    const key = fmtDate(d);
    const label = `${gameYear(d)}年${gameMonth(d) + 1}月${gameDay(d)}日${calDayName(d)}`;

    btn.className = 'cal-day' + (out ? ' is-out' : '') + (wk ? ' is-wk' : '') +
      (today ? ' is-today' : '') + (sel ? ' is-sel' : '');
    btn.textContent = String(gameDay(d));
    btn.dataset.day = key;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.setAttribute('aria-selected', sel ? 'true' : 'false');
    if (today) btn.setAttribute('aria-current', 'date');
    else btn.removeAttribute('aria-current');
    btn.tabIndex = isFocus ? 0 : -1;
  }

  /* 动效只作用于网格；标题、星期行和页脚不动 */
  if (monthChanged) {
    const grid = dock._calGrid;
    grid.classList.remove('cal-anim-next', 'cal-anim-prev');
    if (anim) { void grid.offsetWidth; grid.classList.add(anim); }
  }

  dock._calSelTxt.textContent = `${fmtDate(cal.sel)} ${WEEK[gameDayOfWeek(cal.sel)]}`;
}

function calRestoreFocus() {
  const dock = document.getElementById('calDock');
  const cell = dock && dock.querySelector('.cal-day[tabindex="0"]');
  if (cell) { try { cell.focus({ preventScroll: true }); } catch (err) { cell.focus(); } }
}

/* 键盘：方向键一天/一周、Home/End 周首尾、PageUp/PageDown 换月（Shift 换年）、
   Enter/Space 选中；走出当前月当场翻月并重定焦点，不等动效。 */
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
    if (evt.shiftKey) {
      // Shift + PageUp/PageDown 换年，日号夹到目标月最后一天
      const lastDay = gameDay(gameDate(y + step, m, 0));
      d = gameDate(y + step, m - 1, Math.min(dd, lastDay));
    } else {
      const tm = (m - 1) + step;
      const lastDay = gameDay(gameDate(y, tm + 1, 0));
      d = gameDate(y, tm, Math.min(dd, lastDay));
    }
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
    // 走出当前月：当场翻月重绘并移动焦点
    cal.y = gameYear(d); cal.m = gameMonth(d);
    renderCalendar();
    calRestoreFocus();
  } else {
    // 同月：只移动 roving tabindex 与焦点，不重绘（不丢焦点、不跳高、不播动效）
    const want = fmtDate(d);
    const cells = dock.querySelectorAll('.cal-day');
    for (let i = 0; i < cells.length; i++) cells[i].tabIndex = cells[i].dataset.day === want ? 0 : -1;
    const target = dock.querySelector('.cal-day[data-day="' + want + '"]');
    if (target) { try { target.focus({ preventScroll: true }); } catch (err) { target.focus(); } }
  }
}

/* 布局对齐：.ws-side 双栏（日历并排在雷达右侧）时，把 #calDock 顶边对齐到
   左侧「即将截止 / 即将开启」表头（.rd-head）顶边；堆叠/宽屏时归零，避免遮挡/溢出。 */
function calAlignDock() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  const radar = document.getElementById('radar');
  if (!radar) { dock.style.marginTop = ''; return; }

  // 复位到自然位置再测量，避免上一轮 margin 干扰差值
  dock.style.marginTop = '0px';
  const dockRect = dock.getBoundingClientRect();
  const radarRect = radar.getBoundingClientRect();
  // 仅当确实并排（日历在雷达右侧）时生效；≤820 堆叠时日历在雷达下方，归零
  if (dockRect.left < radarRect.right - 1) { dock.style.marginTop = ''; return; }

  const head = radar.querySelector('.rd-col .rd-head');
  if (!head) { dock.style.marginTop = ''; return; }
  const delta = head.getBoundingClientRect().top - dockRect.top;
  dock.style.marginTop = delta > 0.5 ? Math.round(delta) + 'px' : '';
}

(function initCalendarPart() {
  const dock = document.getElementById('calDock');
  if (!dock) return;
  // app.js 末尾先用自己的 renderCalendar 画过一次；这里用本 part 的覆盖版本重建结构
  renderCalendar();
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
