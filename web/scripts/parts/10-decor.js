/* ═══════════════════════════════════════════════════════════════
   10-decor · 等高线底纹注入 + 回到顶部 + 开屏页 bootIntro()
   说明：本文件拼接在 app.js 之后、同一个 <script> 内执行。
   app.js 末尾会先调用 bootIntro()，因此 bootIntro 只用函数声明、
   DOM 与 app.js 已初始化的全局（reducedMotion / initReveal）。
   ═══════════════════════════════════════════════════════════════ */

/* ── 开屏页 ─────────────────────────────────────────────── */

/* 开屏内容：六边形徽章（独立 sp-hex-* id，不与 brand-logo 的 lg-* 冲突） */
function splashMarkup(){
  var dots = '<i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>';
  return '' +
    '<div class="sp-stage" aria-hidden="true">' +
      '<div class="sp-progress">' +
        '<span class="sp-track"></span>' +
        '<span class="sp-bar"></span>' +
        '<span class="sp-read"><b class="sp-num">0</b><i class="sp-pct">%</i></span>' +
      '</div>' +
      '<p class="sp-status">SYNCING SCHEDULE</p>' +
      '<div class="sp-brand">' +
        '<div class="sp-brand-top">' +
          '<svg class="sp-badge" viewBox="0 0 64 64" aria-hidden="true">' +
            '<defs>' +
              '<pattern id="sp-hex-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">' +
                '<line x1="2" y1="0" x2="2" y2="4" stroke="#fffa00" stroke-width="1.5"/>' +
              '</pattern>' +
              '<clipPath id="sp-hex-clip"><path d="M32 12.9 48.54 22.45 48.54 41.55 32 51.1 15.46 41.55 15.46 22.45Z"/></clipPath>' +
            '</defs>' +
            '<path fill="#fafafa" d="M32 5.6 54.9 18.8 54.9 45.2 32 58.4 9.1 45.2 9.1 18.8Z"/>' +
            '<g clip-path="url(#sp-hex-clip)">' +
              '<path fill="url(#sp-hex-hatch)" d="M14 41 26 35.4 32.2 36.4 32.2 51 13.2 43.6Z"/>' +
              '<path fill="#fffa00" d="M32.2 36.4 38.4 36.6 47.4 40.8 46 43.8 32.2 51Z"/>' +
            '</g>' +
            '<path fill="none" stroke="#141414" stroke-width="2" stroke-linejoin="miter" d="M32 12.6 49.4 22.5 49.4 41.5 32 51.4 14.6 41.5 14.6 22.5Z"/>' +
            '<path fill="#141414" d="M32.2 19.4 37.4 24.6 32.2 29.8 27 24.6Z"/>' +
          '</svg>' +
          '<span class="sp-plus">+</span>' +
          '<span class="sp-micro-lines"><span>ORIGINIUM // TERMINAL 04</span><span>SCHEDULE UPLINK · CH 07</span></span>' +
        '</div>' +
        '<div class="sp-word"><span>ORIGINIUM</span><span>CALENDAR</span></div>' +
        '<div class="sp-dots"><span class="sp-dots-row">' + dots + '</span><span class="sp-dots-row">' + dots + '</span></div>' +
      '</div>' +
      '<p class="sp-tag"><b>//</b> ARKNIGHTS · ENDFIELD　SCHEDULE</p>' +
      '<div class="sp-wipe"></div>' +
    '</div>';
}

/* 由 app.js 末尾调用；减少动态效果 / 高对比 / 无 #splash 时直接跳过 */
function bootIntro(){
  if (bootIntro._done) return;
  bootIntro._done = true;

  var splash = document.getElementById('splash');
  var root = document.documentElement;
  var skip = !splash ||
    (typeof reducedMotion === 'function' && reducedMotion()) ||
    !!(window.matchMedia && window.matchMedia('(forced-colors: active)').matches);
  if (skip){
    if (typeof initReveal === 'function') initReveal();
    return;
  }

  var finished = false;
  var fallback = 0;
  var numEl = null;

  root.classList.add('is-booting');
  splash.innerHTML = splashMarkup();
  splash.setAttribute('tabindex', '-1');
  numEl = splash.querySelector('.sp-num');

  function finish(){
    if (finished) return;
    finished = true;
    if (fallback) clearTimeout(fallback);
    document.removeEventListener('keydown', trap, true);
    splash.removeEventListener('animationend', onAnim);
    root.classList.remove('is-booting');
    if (splash.parentNode) splash.parentNode.removeChild(splash);
    else splash.hidden = true;
    if (typeof initReveal === 'function') initReveal();
    if (typeof syncBackTop === 'function') syncBackTop();
  }
  function onAnim(evt){
    if (evt.target === splash && evt.animationName === 'splash-master') finish();
  }
  function trap(evt){
    if (evt.key === 'Tab'){
      evt.preventDefault();
      try { splash.focus({ preventScroll: true }); } catch (err) { try { splash.focus(); } catch (e2) {} }
    }
  }

  document.addEventListener('keydown', trap, true);
  splash.addEventListener('animationend', onAnim);
  try { splash.focus({ preventScroll: true }); } catch (err) { try { splash.focus(); } catch (e2) {} }
  void splash.offsetWidth;          /* 强制回流，保证根动画从 0 开始 */
  splash.classList.add('is-on');
  fallback = setTimeout(finish, 1300);   /* 兜底：CSS 动画异常时也能收尾 */

  /* 读数 0 → 100（rAF）；计时器被冻结时数字不动，CSS 进度条仍会走完 */
  var t0 = -1, dur = 520;
  function tick(now){
    if (finished) return;
    if (t0 < 0) t0 = now;
    var k = Math.min(1, (now - t0) / dur);
    var eased = 1 - Math.pow(1 - k, 2.2);
    if (numEl) numEl.textContent = String(Math.round(100 * eased));
    if (k < 1) requestAnimationFrame(tick);
    else if (numEl) numEl.textContent = '100';
  }
  requestAnimationFrame(tick);
}

/* ── 等高线底纹：右下偏下为中心的不规则闭合曲线 ───────────
   viewBox 宽固定 1440、高按页面实测比例换算；圆心 x 略越出右边界，
   y 从首屏底部（900）再往下 240 单位，让曲线主体落在页面下半部。 */
var CONTOUR_CX = 1464;
var CONTOUR_CY = 1140;
function contourPath(ring, idx){
  var cx = CONTOUR_CX + Math.sin(idx * 1.7) * 16;
  var cy = CONTOUR_CY + Math.cos(idx * 1.3) * 14;
  var r = ring[0], rx = ring[1], ry = ring[2];
  var p1 = ring[3], p2 = ring[4], p3 = ring[5];
  var n = 30, pts = [], i, a, wob, rad, x, y;
  for (i = 0; i < n; i++){
    a = (i / n) * Math.PI * 2;
    wob = 1 + 0.085 * Math.sin(2 * a + p1) + 0.055 * Math.sin(3 * a + p2) + 0.028 * Math.sin(5 * a + p3);
    rad = r * wob;
    x = cx + Math.cos(a) * rad * rx;
    y = cy + Math.sin(a) * rad * ry;
    pts.push([x, y]);
  }
  var d = 'M' + pts[0][0].toFixed(1) + ' ' + pts[0][1].toFixed(1);
  for (i = 0; i < n; i++){
    var p0 = pts[(i - 1 + n) % n], q1 = pts[i], q2 = pts[(i + 1) % n], q3 = pts[(i + 2) % n];
    var c1x = q1[0] + (q2[0] - p0[0]) / 6, c1y = q1[1] + (q2[1] - p0[1]) / 6;
    var c2x = q2[0] - (q3[0] - q1[0]) / 6, c2y = q2[1] - (q3[1] - q1[1]) / 6;
    d += 'C' + c1x.toFixed(1) + ' ' + c1y.toFixed(1) + ' ' + c2x.toFixed(1) + ' ' + c2y.toFixed(1) + ' ' + q2[0].toFixed(1) + ' ' + q2[1].toFixed(1);
  }
  return d + 'Z';
}

function initDecorContours(){
  var decor = document.querySelector('.page-decor');
  if (!decor || decor.querySelector('.page-contour')) return;
  /* [半径, x 拉伸, y 拉伸, 三个谐波相位]，间距刻意不均匀，共 12 圈 */
  var rings = [
    [90, 1.04, 0.96, 0.4, 1.7, 2.9],
    [145, 1.12, 0.90, 2.1, 0.3, 1.2],
    [215, 0.98, 1.08, 1.2, 2.6, 0.5],
    [300, 1.16, 0.88, 3.0, 1.1, 2.2],
    [405, 1.04, 1.06, 0.8, 2.9, 1.6],
    [535, 1.10, 0.94, 2.4, 0.6, 0.9],
    [700, 0.96, 1.10, 1.7, 2.2, 0.2],
    [910, 1.08, 0.92, 0.6, 1.9, 2.5],
    [1190, 1.02, 1.05, 2.8, 0.9, 1.4],
    [1560, 1.14, 0.90, 1.5, 2.4, 0.7],
    [2050, 0.98, 1.08, 0.3, 1.5, 2.1],
    [2700, 1.10, 0.95, 2.0, 0.7, 1.1]
  ];
  var paths = '';
  for (var i = 0; i < rings.length; i++){
    /* 越往外越透明：内圈 1.00 → 外圈 0.43，再叠 CSS 的右下→左上遮罩 */
    var op = (1 - i * 0.052).toFixed(2);
    paths += '<path opacity="' + op + '" d="' + contourPath(rings[i], i) + '"/>';
  }
  /* SVG 铺满整个装饰层（高度随页面增长）。viewBox 宽度固定 1440、高度按
     容器实测宽高比等比换算，让 1 viewBox 单位 ≈ (容器宽 / 1440) 像素，
     曲线不变形；圆心仍是 (1464,1140) 附近的「右下偏下」位置，页面越高，
     向下延伸的圈越多，不再被 100vh 截断。 */
  decor.insertAdjacentHTML('beforeend',
    '<svg class="page-contour" viewBox="0 0 1440 900" preserveAspectRatio="none" aria-hidden="true" focusable="false">' +
      paths +
    '</svg>');
  resizeDecorContours();
}

/* 按装饰层实测尺寸重算 viewBox 与 mask 几何；首次挂载与页面高度变化时调用 */
function resizeDecorContours(){
  var decor = document.querySelector('.page-decor');
  var svg = decor && decor.querySelector('.page-contour');
  if (!svg) return;
  var host = decor.getBoundingClientRect();
  var w = Math.max(1, host.width);
  var unit = w / 1440;                                   /* 1 viewBox 单位对应的 CSS 像素 */
  var vbH = Math.max(900, Math.round(host.height / unit));/* 整页高度换算成 viewBox 单位 */
  svg.setAttribute('viewBox', '0 0 1440 ' + vbH);
  /* mask 圆心跟随曲线圆心（首屏底部再往下 240 单位），y 半径随页面高度放大 */
  decor.style.setProperty('--contour-cy', (CONTOUR_CY * unit).toFixed(1) + 'px');
  decor.style.setProperty('--contour-ry', Math.max(900, host.height * 1.15).toFixed(1) + 'px');
}

/* ── 回到顶部 ───────────────────────────────────────────── */
var backTopState = null;

function syncBackTop(){
  var st = backTopState;
  if (!st) return;
  var btn = st.btn;
  var y = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
  if (document.documentElement.classList.contains('is-booting')){ btn.hidden = true; return; }
  if (y <= 400) st.lock = false;
  var show = y > 400 && !st.lock;
  if (btn.hidden !== !show) btn.hidden = !show;
}

function initBackTop(){
  var btn = document.getElementById('backTop');
  if (!btn) return;
  var st = { btn: btn, lock: false };
  backTopState = st;

  function focusPage(){
    var body = document.body;
    body.setAttribute('tabindex', '-1');
    try { body.focus({ preventScroll: true }); } catch (err) { try { body.focus(); } catch (e2) {} }
    var clear = function(){
      body.removeAttribute('tabindex');
      body.removeEventListener('blur', clear);
    };
    body.addEventListener('blur', clear);
  }

  btn.addEventListener('click', function(){
    st.lock = true;
    btn.hidden = true;
    var reduce = typeof reducedMotion === 'function' && reducedMotion();
    try {
      window.scrollTo({ top: 0, left: 0, behavior: reduce ? 'auto' : 'smooth' });
    } catch (err) {
      window.scrollTo(0, 0);
    }
    focusPage();
  });

  window.addEventListener('scroll', syncBackTop, { passive: true });
  window.addEventListener('resize', syncBackTop, { passive: true });
  syncBackTop();
}

/* 顶层语句在 app.js 调用 bootIntro() 之后执行 */
initDecorContours();
initBackTop();
/* 筛选、视图切换、字体加载都会改变页面高度；防抖重算等高线几何 */
if (window.addEventListener){
  var contourRz = 0;
  window.addEventListener('resize', function(){
    if (contourRz) clearTimeout(contourRz);
    contourRz = setTimeout(resizeDecorContours, 120);
  }, { passive: true });
}
if (typeof ResizeObserver === 'function' && document.body){
  try {
    var contourObs = new ResizeObserver(function(){
      if (contourRz) clearTimeout(contourRz);
      contourRz = setTimeout(resizeDecorContours, 120);
    });
    contourObs.observe(document.body);
  } catch (err) {}
}
