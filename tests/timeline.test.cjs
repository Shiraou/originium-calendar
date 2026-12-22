// node --test tests/timeline.test.cjs
// 时间轴[类型]排布的纯函数测试：vm 加载 30-timeline.js 与 app.js 的 updateHierarchy，
// 不依赖浏览器 DOM。几何语义见 docs/design.md「时间轴[类型]的合并与排布」：
// 点位说明牌固定右展（left = x-5，right = left+10+8+144），同行占位由 tlFit 检查
// 左右邻居；slot.limitR 是说明牌可用的右界（同行下一项的 left，轴末为 G.W）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const scripts = path.resolve(__dirname, '../web/scripts');
const app = fs.readFileSync(path.join(scripts, 'app.js'), 'utf8');
const timeline = fs.readFileSync(path.join(scripts, 'parts/30-timeline.js'), 'utf8');
const DAY = 86400000;
const G = { vsMs: 0, dw: 28, W: 120 * 28 };
const ctx = vm.createContext({
  DAY, DATA: { games: [{ id: 'a' }, { id: 'b' }] },
  CAT_LABELS: ['签到', '寻访', '活动', '更新'],
  catOf: e => e.catLabel,
  document: { getElementById: () => null }
});
// 复用应用的父子关联逻辑，跳过需要浏览器 DOM 的启动流程。
vm.runInContext(app.match(/function updateHierarchy\(list\)[\s\S]*?\n}/)[0], ctx);
vm.runInContext(timeline, ctx);

function item(id, start, end, extra = {}) {
  return { id, idx: id, title: id, seriesKey: id, catLabel: '活动', game: 'a',
    s: new Date(start * DAY), e: end == null ? null : new Date(end * DAY), kind: 'timed', ...extra };
}
function rows(plan) {
  return Array.from(plan, g => Array.from(g.lanes, l => Array.from(l.slots, s => s.e.id)));
}

test('同类异名按空档合并，同时开始按时长和 ID 稳定分行', () => {
  const events = [item('b', 1, 15), item('a', 1, 15), item('c', 15, 19), item('d', 1, 8),
    item('e', 20, 28, { catLabel: '签到' }), item('f', 28, 30, { game: 'b' })];
  const expected = [[['e'], ['a', 'c'], ['b'], ['d']], [['f']]];
  assert.deepEqual(rows(ctx.tlBuildPlan(events, G)), expected);
  assert.deepEqual(rows(ctx.tlBuildPlan(events.slice().reverse(), G)), expected);
});

test('同系列和类型签名只影响选道，不为复刻或专名开新行', () => {
  const events = [item('a', 1, 10), item('b', 1, 8, { title: '【限时】定向寻访', seriesKey: 'X' }),
    item('c', 10, 14, { seriesKey: 'X' }), item('d', 14, 20, { title: '微型故事集「限时」' }),
    item('e', 20, 25, { title: '微型故事集「返场」·复刻' })];
  // c 与 b 同系列（seriesKey X）亲和打分更高，优先接在 b 后；不为复刻或
  // 专名开新行：d、e 剥掉引号专名后共享「微型故事集」签名，放得下就不分行。
  assert.deepEqual(rows(ctx.tlBuildPlan(events, G))[0], [['a', 'd', 'e'], ['b', 'c']]);
  assert.equal(ctx.tlSigOf(events[3].title).full, '微型故事集');
  assert.equal(ctx.tlSigOf(events[1].title).full, '定向+寻访');
});

test('更新占父项下方的真实时间段，空档可复用，单筛更新仍分游戏', () => {
  const children = [item('x', 15, 20, { updateOf: 'a', catLabel: '更新' }),
    item('y', 23, 23, { updateOf: 'b', catLabel: '更新', game: 'b' })];
  const events = [item('a', 1, 24), item('b', 5, 30, { game: 'b' }),
    item('c', 5, 12), item('d', 17, 23), ...children];
  // 父项 a 落位后立即安置 x（15-20）；c(5-12) 可复用 x 前方的空档同一行，
  // d(17-23) 与 x 时间重叠只能另起一行；y 是零时长点位，独占一行。
  assert.deepEqual(rows(ctx.tlBuildPlan(events, G)), [[['a'], ['c', 'x'], ['d']], [['b'], ['y']]]);
  // 父项不在筛选结果里时，更新退回本游戏的「活动」竖轨。
  assert.deepEqual(rows(ctx.tlBuildPlan(children, G)), [[['x']], [['y']]]);
});

test('常驻按内容宽度成条并左对齐开始时间，短条按点位占位，待定结束条保留到轴末', () => {
  const events = [item('a', 2, null, { kind: 'permanent' }), item('b', 2, 2),
    item('c', 10, 11), item('d', 30, null, { kind: 'open' }), item('e', 40, 50)];
  for (const dw of [22, 28]) {
    const g = { ...G, dw, W: 120 * dw };
    const plan = ctx.tlBuildPlan(events, g);
    assert.deepEqual(rows(plan)[0], [['a', 'c', 'd'], ['b', 'e']]);
    const slots = plan[0].lanes.flatMap(l => l.slots);
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(id => slots.find(s => s.e.id === id));
    // 常驻是条：左缘对齐开始时间，宽度按内容撑开，不再当点位。
    assert.ok(!a.point);
    assert.equal(a.left, a.start);
    assert.ok(a.end - a.start >= 170);
    assert.ok(c.point && !d.point);
    // 同起点的常驻条与短点位互斥：常驻占内容宽度，点位让到下一行。
    assert.ok(a.right > b.right);
    // 点位的说明牌右界让位给同行下一项，几何右牌不越过后续条起点。
    assert.equal(c.limitR, d.start);
    assert.ok(c.right <= d.left);
    assert.equal(d.end, 120 * dw);
  }
});

test('点位说明牌按右界收缩，临近轴末不再额外分行', () => {
  const events = [item('a', 1, 8), item('b', 9, 9), item('c', 119, 119)];
  const plan = ctx.tlBuildPlan(events, G);
  assert.deepEqual(rows(plan)[0], [['a', 'b', 'c']]);
  const slots = plan[0].lanes[0].slots;
  const b = slots[1], c = slots[2];
  assert.ok(b.point && c.point);
  assert.equal(b.limitR, c.left);   // b 的说明牌让位给 c 的图标
  assert.equal(c.limitR, G.W);      // 轴末点位：说明牌收缩到轴末为止
  assert.ok(c.right > G.W);         // 右牌几何越界由 limitR 截断，不为它新开一行
});

test('横向往返保留相同行序和间距，跨边缘时空道连续收放', () => {
  const plan = ctx.tlBuildPlan([item('a', 1, 10, { catLabel: '签到' }), item('b', 1, 80)], G);
  const view = px0 => ctx.tlSerialView(plan, { px0, px1: px0 + 12 * G.dw }, G.dw);
  const initial = view(281);
  assert.equal(initial.groups[0].rows[1].lane, 1);
  assert.ok(initial.groups[0].rows[0].weight > .98);
  assert.equal(view(420).groups[0].rows[0].lane, 1);
  assert.deepEqual(view(281), initial);
  assert.equal(view(280).groups[0].rows[0].weight, 1);
  assert.equal(view(3000).groups.length, 0);
});

test('绘制时间吸附：起止统一到当天 12:00 / 04:00，点事件保持零时长', () => {
  const snap = (iso) => new Date(iso);
  const hhmm = (d) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  const ymd = (d) => d.toISOString().slice(0, 10);
  const s = snap('2026-12-16T06:00:00Z'), e = snap('2026-12-30T03:59:00Z');
  const ss = ctx.tlSnapStart(s), ee = ctx.tlSnapEnd(e, s);
  assert.equal(ymd(ss), '2026-12-16');
  assert.equal(hhmm(ss), '12:00');
  assert.equal(ymd(ee), '2026-12-30');
  assert.equal(hhmm(ee), '04:00');
  // 同日有跨度但结束早于吸附开始：结束顺延到次日 04:00
  const s2 = snap('2026-12-01T06:00:00Z'), e2 = snap('2026-12-01T20:00:00Z');
  assert.equal(ymd(ctx.tlSnapEnd(e2, s2)), '2026-12-02');
  assert.equal(hhmm(ctx.tlSnapEnd(e2, s2)), '04:00');
  // 零时长点事件（end == start，如终末地内容更新）：结束与吸附开始重合，保持时间点形态
  const s3 = snap('2026-12-01T16:00:00Z'), e3 = snap('2026-12-01T16:00:00Z');
  assert.equal(ctx.tlSnapEnd(e3, s3).getTime(), ctx.tlSnapStart(s3).getTime());
  const plan = ctx.tlBuildPlan([item('x', 2, 2, { catLabel: '更新' })], G);
  assert.ok(plan[0].lanes[0].slots[0].point);
  // 排道几何也用吸附时刻：item 的真实开始是第 2 天 00:00，吸附到 12:00 即 +0.5 天
  const plan2 = ctx.tlBuildPlan([item('y', 2, 2, { catLabel: '活动' })], G);
  const slot = plan2[0].lanes[0].slots[0];
  assert.equal(slot.start, (2.5 * DAY - G.vsMs) / DAY * G.dw);
});
