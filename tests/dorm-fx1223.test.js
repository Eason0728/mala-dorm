// node tests/dorm-fx1223.test.js —— 宿舍合約三件（2026-12-24 主管定案）
//   DM-F1 清潔費 0 不可當沒設（空白才用預設 3000）
//   DM-F6 設備「正常但未歸還」照賠償單價計；單價沒設定的照 0 計並標「未設定單價」
//   DM-F2 連結過期（30 天）未簽的待簽合約不再占床位（不刪資料）；列出張數的檢查指令只讀
// 用真的 Core／Api／Sign／Handover 原始碼，假的試算表放記憶體；不打網路、不連 Google。
// DORM_GAS_DIR=<資料夾> 可改測別的版本（例如 git show 出來的修正前版本，用來證明「修正前會失敗」）。
// 人名一律虛構（甲乙丙）。
'use strict';
const { makeEnv, daysAgo, DIR } = require('./helpers/dorm-env');
const assert = require('assert');

let n = 0, failed = 0;
const ok = (name, fn) => {
  try { fn(); n++; console.log('PASS', name); } catch (e) { failed++; console.log('FAIL', name, '→', String(e.message).split('\n')[0].slice(0, 160)); }
};

// ───────────────── 第 1 件：清潔費 0 ─────────────────
function cleaningCase(setup, needCleaning, want, label) {
  const E = makeEnv();
  setup(E);
  const c = E.addContract({ status: '在住', signed_at: daysAgo(100), created_at: daysAgo(100) });
  const items = [{ item: '書桌', normal: true, returned: true }];
  const r = E.handover(c.contract_id, items, needCleaning);
  const got = r.out.compensation_total;
  assert.strictEqual(got, want, label + '：實際點交金額 ' + got);
  return E;
}
ok('1a 清潔費設 0 ＋ 勾需清潔 → 0 元（不是 3000）', () => cleaningCase((E) => E.set('fee.cleaning', 0), true, 0, '設 0'));
ok('1b 清潔費設字串 "0"（從網址參數寫進去的樣子）→ 0 元', () => cleaningCase((E) => E.set('fee.cleaning', '0'), true, 0, '"0"'));
ok('1c 清潔費空白 → 預設 3000', () => cleaningCase((E) => E.set('fee.cleaning', ''), true, 3000, '空白'));
ok('1d 清潔費整列不存在 → 預設 3000', () => cleaningCase((E) => E.unset('fee.cleaning'), true, 3000, '沒這列'));
ok('1e 清潔費只有空白字元（空格、Tab）→ 維持修正前＝0 元，不當沒設', () => {
  cleaningCase((E) => E.set('fee.cleaning', ' '), true, 0, '一個空格');
  cleaningCase((E) => E.set('fee.cleaning', '  '), true, 0, '兩個空格');
  cleaningCase((E) => E.set('fee.cleaning', '\t'), true, 0, 'Tab');
});
ok('1e2 清潔費不是數字（abc）→ 預設 3000（修正前是 NaN）', () => cleaningCase((E) => E.set('fee.cleaning', 'abc'), true, 3000, 'abc'));
ok('1e3 清潔費只有空白字元：點交頁取單的 cleaning_fee 也是 0（畫面＝實收）', () => {
  [' ', '\t'].forEach((v) => {
    const E = makeEnv(); E.set('fee.cleaning', v);
    const c = E.addContract({ status: '在住' });
    const r = E.ctx.createHandover({ pass: 'pw', contract_id: c.contract_id }, {});
    assert.strictEqual(E.ctx.getHandoverByToken(r.token, {}).cleaning_fee, 0);
  });
});
ok('1f 清潔費 2999／3000／1 → 照設定', () => {
  cleaningCase((E) => E.set('fee.cleaning', 2999), true, 2999, '2999');
  cleaningCase((E) => E.set('fee.cleaning', 3000), true, 3000, '3000');
  cleaningCase((E) => E.set('fee.cleaning', 1), true, 1, '1');
});
ok('1g 沒勾需清潔 → 不收（任何清潔費設定）', () => {
  [0, '', 3000, 2999].forEach((v) => cleaningCase((E) => E.set('fee.cleaning', v), false, 0, '不清潔 ' + JSON.stringify(v)));
});
ok('1h 點交頁取單回的 cleaning_fee：0 就是 0、空白 3000', () => {
  [[0, 0], ['', 3000], [2999, 2999]].forEach(([set, want]) => {
    const E = makeEnv(); E.set('fee.cleaning', set);
    const c = E.addContract({ status: '在住' });
    const r = E.ctx.createHandover({ pass: 'pw', contract_id: c.contract_id }, {});
    assert.strictEqual(E.ctx.getHandoverByToken(r.token, {}).cleaning_fee, want);
  });
});
ok('1i 不追溯：已完成的點交單金額與 PDF 用的存值，不因事後改清潔費而變', () => {
  const E = makeEnv(); E.set('fee.cleaning', 3000);
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '書桌', normal: true, returned: true }], true);
  assert.strictEqual(r.row.compensation_total, 3000);
  E.set('fee.cleaning', 0);                                 // 事後改成 0
  assert.strictEqual(E.tables.handovers.find((h) => h.token === r.create.token).compensation_total, 3000, '已存的金額不變');
  // 已簽署的點交連結只回狀態，不重算
  const again = E.ctx.getHandoverByToken(r.create.token, {});
  assert.strictEqual(again.state, 'signed'); assert.ok(!JSON.stringify(again).includes('compensation'));
  // 已簽的舊合約列也不會被動到
  assert.strictEqual(E.tables.contracts[0].status, '已退宿');
});

// ───────────────── 第 2 件：正常但未歸還 ─────────────────
ok('2a 正常＋未歸還（有單價 100）→ 計 100', () => {
  const E = makeEnv(); E.set('price.房間鑰匙', 100);
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '房間鑰匙', normal: true, returned: false }], false);
  assert.strictEqual(r.out.compensation_total, 100);
  assert.deepStrictEqual(Array.from(r.out.unpriced), []);
});
ok('2b 異常＋未歸還 → 計單價（舊規則不變）；異常＋已歸還 → 0；正常＋已歸還 → 0', () => {
  const E = makeEnv(); E.set('price.書桌', 2000); E.set('price.椅子', 1000); E.set('price.床架', 3500);
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '書桌', normal: false, returned: false }, { item: '椅子', normal: false, returned: true }, { item: '床架', normal: true, returned: true }], false);
  assert.strictEqual(r.out.compensation_total, 2000);
});
ok('2c 單價沒設定（空白）＋未歸還 → 0 元並標未設定單價（不擋住點交）', () => {
  const E = makeEnv(); E.set('price.房間鑰匙', '');
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '房間鑰匙', normal: true, returned: false }], false);
  assert.strictEqual(r.out.ok, true); assert.strictEqual(r.out.compensation_total, 0);
  assert.deepStrictEqual(Array.from(r.out.unpriced), ['房間鑰匙']);
  assert.ok(E.tables.audit_log.some((a) => a.event === 'handover_sign' && a.detail.includes('未設定單價')), '稽核紀錄寫明未設定單價');
});
ok('2d 單價設成 0（有設）＋未歸還 → 0 元，不標未設定', () => {
  const E = makeEnv(); E.set('price.房間鑰匙', 0);
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '房間鑰匙', normal: true, returned: false }], false);
  assert.strictEqual(r.out.compensation_total, 0); assert.deepStrictEqual(Array.from(r.out.unpriced), []);
});
ok('2e 取單時 equip 帶 price_unset：空白＝true、有設（含 0）＝false', () => {
  const E = makeEnv(); E.set('price.書桌', ''); E.set('price.椅子', 0); E.set('price.床架', 3500);
  const c = E.addContract({ status: '在住' });
  const r = E.ctx.createHandover({ pass: 'pw', contract_id: c.contract_id }, {});
  const eq = E.ctx.getHandoverByToken(r.token, {}).equip; const by = (k) => eq.find((x) => x.item === k);
  assert.strictEqual(by('書桌').price_unset, true); assert.strictEqual(by('椅子').price_unset, false); assert.strictEqual(by('床架').price_unset, false);
  assert.strictEqual(by('書桌').price, 0); assert.strictEqual(by('床架').price, 3500);
});
ok('2f 清潔費＋未歸還混合：總額相加', () => {
  const E = makeEnv(); E.set('price.房間鑰匙', 100); E.set('fee.cleaning', 0);
  const c = E.addContract({ status: '在住' });
  assert.strictEqual(E.handover(c.contract_id, [{ item: '房間鑰匙', normal: true, returned: false }], true).out.compensation_total, 100);
});
ok('2g 不追溯：事後改單價，已完成的點交金額不變', () => {
  const E = makeEnv(); E.set('price.房間鑰匙', 100);
  const c = E.addContract({ status: '在住' });
  const r = E.handover(c.contract_id, [{ item: '房間鑰匙', normal: true, returned: false }], false);
  E.set('price.房間鑰匙', 999);
  assert.strictEqual(E.tables.handovers.find((h) => h.token === r.create.token).compensation_total, 100);
});

// ───────────────── 第 3 件：過期未簽不占床位 ─────────────────
const occ = (E, room, bed, occupancy) => E.ctx.occupancyConflict(room, bed, occupancy);
ok('3a 多床房：待簽 29 天占床、31 天不占床', () => {
  let E = makeEnv(); E.addContract({ room: '三樓1號房', bed: '雙人床位A', room_type: '雙人房', created_at: daysAgo(29) });
  assert.ok(occ(E, '三樓1號房', '雙人床位A'), '29 天仍占床');
  E = makeEnv(); E.addContract({ room: '三樓1號房', bed: '雙人床位A', room_type: '雙人房', created_at: daysAgo(31) });
  assert.strictEqual(occ(E, '三樓1號房', '雙人床位A'), null, '31 天釋放');
});
ok('3b 單人房自住：過期待簽不擋自住、不擋合租；沒過期擋', () => {
  let E = makeEnv(); E.addContract({ created_at: daysAgo(40) });
  assert.strictEqual(occ(E, '二樓單人房', '', '自住'), null); assert.strictEqual(occ(E, '二樓單人房', '', '合租'), null);
  E = makeEnv(); E.addContract({ created_at: daysAgo(5) });
  assert.ok(occ(E, '二樓單人房', '', '自住')); assert.ok(occ(E, '二樓單人房', '', '合租'));
});
ok('3c 合租上限 2：兩份過期待簽不算人數；一過期一有效只算 1', () => {
  let E = makeEnv(); E.addContract({ room_type: '單人房合租', created_at: daysAgo(40) }); E.addContract({ room_type: '單人房合租', created_at: daysAgo(41) });
  assert.strictEqual(occ(E, '二樓單人房', '', '合租'), null);
  E = makeEnv(); E.addContract({ room_type: '單人房合租', created_at: daysAgo(40) }); E.addContract({ room_type: '單人房合租', created_at: daysAgo(2) });
  assert.strictEqual(occ(E, '二樓單人房', '', '合租'), null, '只有 1 份有效，還能再 1 人');
  E.addContract({ room_type: '單人房合租', created_at: daysAgo(2) });
  assert.ok(occ(E, '二樓單人房', '', '合租'), '2 份有效＝滿');
});
ok('3d 在住永遠占床（就算 created_at 很久以前）；已退宿不占', () => {
  let E = makeEnv(); E.addContract({ status: '在住', created_at: daysAgo(400) });
  assert.ok(occ(E, '二樓單人房', '', '自住'));
  E = makeEnv(); E.addContract({ status: '已退宿', created_at: daysAgo(400) });
  assert.strictEqual(occ(E, '二樓單人房', '', '自住'), null);
});
ok('3e created_at 空白／讀不出來 → 視為沒過期（沿用舊規則，仍占床）', () => {
  let E = makeEnv(); E.addContract({ created_at: '' }); assert.ok(occ(E, '二樓單人房', '', '自住'));
  E = makeEnv(); E.addContract({ created_at: 'abc' }); assert.ok(occ(E, '二樓單人房', '', '自住'));
});
ok('3f created_at 被試算表轉成 Date 物件也照算', () => {
  let E = makeEnv(); E.addContract({ created_at: new Date(Date.now() - 40 * 86400e3) }); assert.strictEqual(occ(E, '二樓單人房', '', '自住'), null);
  E = makeEnv(); E.addContract({ created_at: new Date(Date.now() - 2 * 86400e3) }); assert.ok(occ(E, '二樓單人房', '', '自住'));
});
ok('3g 邊界：29.9 天占床、30.1 天不占（與 isLinkExpired_ 同一把尺）', () => {
  let E = makeEnv(); E.addContract({ created_at: daysAgo(29.9) }); assert.ok(occ(E, '二樓單人房', '', '自住'));
  E = makeEnv(); E.addContract({ created_at: daysAgo(30.1) }); assert.strictEqual(occ(E, '二樓單人房', '', '自住'), null);
});
ok('3h 建單走完整路徑：過期待簽占的床可以直接再建單；沒過期的仍警告', () => {
  const E = makeEnv(); E.addContract({ room: '二樓四人房', bed: '1號床位', room_type: '四人房', created_at: daysAgo(35) });
  const r = E.create({ room: '二樓四人房', bed: '1號床位' }); assert.strictEqual(r.ok, true, JSON.stringify(r));
  const r2 = E.create({ room: '二樓四人房', bed: '1號床位' }); assert.strictEqual(r2.warn, '床位重複', '剛建的有效待簽要擋');
});
ok('3i 不刪資料：過期待簽合約的列、token、狀態都還在；清單標 link_expired', () => {
  const E = makeEnv(); E.addContract({ contract_id: 'C-OLD', token: 'tok_old', created_at: daysAgo(40) }); E.addContract({ contract_id: 'C-NEW', token: 'tok_new', room: '三樓單人房', created_at: daysAgo(3) }); E.addContract({ contract_id: 'C-LIVE', token: 'tok_live', room: '三樓2號房', status: '在住', created_at: daysAgo(90) });
  const before = JSON.stringify(E.tables.contracts);
  const list = E.ctx.listContracts(); const by = (id) => list.find((x) => x.contract_id === id);
  assert.strictEqual(by('C-OLD').link_expired, true); assert.strictEqual(by('C-OLD').status, '待簽');
  assert.strictEqual(by('C-NEW').link_expired, false); assert.strictEqual(by('C-LIVE').link_expired, false);
  E.ctx.occupancyConflict('二樓單人房', '', '自住');
  assert.strictEqual(JSON.stringify(E.tables.contracts), before, '算占用與列清單都沒動到任何資料');
});
ok('3j 過期後重新發連結（刪除＋重建）遇到床位已被別人簽走 → 警告床位重複', () => {
  const E = makeEnv(); E.addContract({ contract_id: 'C-A', token: 'tokA', room: '三樓1號房', bed: '雙人床位A', room_type: '雙人房', created_at: daysAgo(35) });
  // 乙在 A 過期後被安排到同一床位，簽了
  const b = E.create({ room: '三樓1號房', bed: '雙人床位A', name: '乙' }); assert.strictEqual(b.ok, true);
  assert.strictEqual(E.sign(b.token).ok, true); assert.strictEqual(E.tables.contracts.find((c) => c.contract_id === b.contract_id).status, '在住');
  // 管理員想幫甲重發連結：舊的過期單刪掉、重建 → 床位已被乙占
  assert.strictEqual(E.ctx.deleteContract({ contract_id: 'C-A' }, {}).ok, true);
  const again = E.create({ room: '三樓1號房', bed: '雙人床位A', name: '甲' });
  assert.strictEqual(again.ok, false); assert.strictEqual(again.warn, '床位重複');
});
ok('3k 過期的連結本來就簽不了（與修正前同）；簽署結果不變', () => {
  const E = makeEnv(); E.addContract({ token: 'tokX', created_at: daysAgo(40) });
  assert.strictEqual(E.sign('tokX').state, 'expired');
  assert.strictEqual(E.tables.contracts[0].status, '待簽');
});
ok('3l 唯讀檢查指令：只列過期待簽，張數正確，不改資料、日誌不含姓名證號', () => {
  const E = makeEnv();
  E.addContract({ contract_id: 'C1', name: '甲', created_at: daysAgo(40) });
  E.addContract({ contract_id: 'C2', name: '乙', room: '二樓四人房', bed: '2號床位', room_type: '四人房', created_at: daysAgo(31) });
  E.addContract({ contract_id: 'C3', name: '丙', room: '三樓單人房', created_at: daysAgo(10) });
  E.addContract({ contract_id: 'C4', name: '丁', room: '三樓2號房', status: '在住', created_at: daysAgo(99) });
  E.addContract({ contract_id: 'C5', name: '戊', room: '三樓3號房', bed: '雙人床位A', status: '待簽', created_at: '' });
  const before = JSON.stringify(E.tables); const calls = [];
  const w = E.ctx.getSheet; E.ctx.getSheet = (nm) => { const s = w(nm); return new Proxy(s, { get: (t, k) => (['appendRow', 'deleteRow'].includes(k) ? () => { calls.push(k); } : t[k]) }); };
  const res = E.ctx.checkExpiredPendingReleases();
  assert.strictEqual(res.count, 2); assert.deepStrictEqual(res.contracts.map((x) => x.contract_id).sort(), ['C1', 'C2']);
  assert.strictEqual(calls.length, 0, '沒有任何寫入呼叫'); assert.strictEqual(JSON.stringify(E.tables), before, '資料原封不動');
  const out = E.logs.join('\n'); assert.ok(out.includes('2 張')); ['甲', '乙', '丙'].forEach((nm) => assert.ok(!out.includes(nm), '日誌不含姓名 ' + nm));
});
// ───────────────── 同仁點交頁（handover.html）預覽要與後端同一規則（字串檢查；畫面實測列在待跑清單）─────────────────
ok('4a handover.html 預覽：未歸還就計價（不再要求異常）、單價未設定有標示', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'handover.html'), 'utf8');
  assert.ok(!/st\.normal===false && st\.returned===false/.test(html), '舊的「異常且未歸還」預覽規則還在');
  assert.ok(/if \(st\.returned===false\) total \+= x\.price/.test(html), '預覽沒有改成未歸還就計價');
  assert.ok(html.includes('price_unset'), '沒有標示未設定單價');
});
console.log(`\n${n} groups passed, ${failed} failed（DIR=${DIR}）`);
if (failed) process.exit(1);
