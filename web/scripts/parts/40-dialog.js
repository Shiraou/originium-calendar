/* ═══════════════════════════════════════════════════════════════
   40-dialog · 活动详情弹窗的无障碍补充
   只补初始焦点：app.js 的 openDetail 把焦点交给 #drawer 本身，
   这里在弹窗由隐藏变为可见后，把焦点交给正文里第一个可操作元素，
   没有则退回关闭钮。Esc / 点遮罩关闭与 Tab 焦点陷阱仍由 app.js 负责。
   拼接在同一个 <script> 内，用 IIFE 避免与 app.js / 其它 parts 的
   顶层声明冲突（顶层 const/let 会相互撞名或处于 TDZ）。
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';
  var drawer = document.getElementById('drawer');
  var body = document.getElementById('drawerBody');
  var closeBtn = document.getElementById('drawerClose');
  if (!drawer || !body || !closeBtn || typeof MutationObserver !== 'function') return;

  function focusContent() {
    if (drawer.hidden) return;
    var target = body.querySelector('a[href], button:not([disabled])');
    if (!target || target.hidden) target = closeBtn;
    try { target.focus(); } catch (err) { /* ignore */ }
  }

  var observer = new MutationObserver(function (records) {
    var reopen = false;
    for (var i = 0; i < records.length; i++) {
      var r = records[i];
      /* 打开：hidden true → false；回调是微任务，晚于 app.js 的 drawer.focus()，
         因此这里的焦点会接管，且不会破坏 document 上的 Tab 焦点陷阱。 */
      if (r.target === drawer && r.type === 'attributes' && r.attributeName === 'hidden' && !drawer.hidden) {
        reopen = true;
      }
      /* 已打开时再次 openDetail 重渲染正文：补一次初始焦点。 */
      if (r.target === body && r.type === 'childList' && !drawer.hidden) {
        reopen = true;
      }
    }
    if (reopen) focusContent();
  });

  observer.observe(drawer, { attributes: true, attributeFilter: ['hidden'] });
  observer.observe(body, { childList: true });
})();
