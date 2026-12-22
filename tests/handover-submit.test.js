// tests/handover-submit.test.js —— handover.html 送出：回應丟失後再按一次（後端回 state:'signed'）要顯示完成、不彈失敗；
// 各錯誤碼白話、PDF_PENDING 是成功、不顯示任何 PDF 連結。跑法：node tests/handover-submit.test.js
// 從 handover.html 抽出真正的 submit()／錯誤碼白話／apiCall，在假的 document／fetch 下執行（不打網路）。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'handover.html'), 'utf8');
const sub = /async function submit\(\) \{[\s\S]*?\n\}\n/.exec(html);
const helpers = /const SYS_BUSY_MSG[\s\S]*?\n\}\n(?=\s*async function load)/.exec(html);
const done = /function showDone\(j, pdfPending, already\) \{[\s\S]*?\n\}\n/.exec(html);
assert.ok(sub && helpers && done, '找不到 submit()／錯誤碼白話／showDone()');
assert.ok(!/drive\.google\.com|pdfLink/.test(html.replace(/\/\/.*$/gm, '')), '點交頁不該有 PDF 連結');

async function run(fetchImpl) {
  const btn = { disabled: false, textContent: '確認送出' };
  const alerts = []; const app = { innerHTML: '' };
  const els = { submit: btn, app };
  const sandbox = {
    document: { getElementById: (id) => els[id], querySelector: () => null },
    D: { equip: [{ item: '書桌', price: 1500 }] }, state: [{ normal: true, returned: true }], cleanOn: false,
    padCtl: { dataUrl: () => 'data:image/png;base64,AA' }, qs: new URLSearchParams('t=TOK'), navigator: { userAgent: 'UA' },
    API_URL: 'https://example.test/dorm/api', fetch: fetchImpl, alert: (x) => alerts.push(x),
    JSON, String, Promise, Number, Object, setTimeout, clearTimeout, AbortController,
  };
  vm.createContext(sandbox);
  vm.runInContext(helpers[0] + '\n' + done[0] + '\n' + sub[0] + '\nthis.submit = submit;', sandbox);
  await sandbox.submit();
  return { btn, alerts, app: app.innerHTML };
}
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

(async () => {
  let n = 0;
  let r = await run(async () => { if (n++ === 0) throw new TypeError('Failed to fetch'); });
  assert.deepEqual(r.alerts, ['連線失敗，請檢查網路後再按一次送出']); assert.equal(r.btn.disabled, false);
  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: '這張點交單已經完成了', state: 'signed' }) }));
  assert.deepEqual(r.alerts, []); assert.match(text(r.app), /這張點交單先前已完成/); assert.doesNotMatch(r.app, /<a /);
  console.log('ok 第一次斷線→再按一次回已完成 → 顯示先前已完成、沒有 alert');

  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: '這張點交單已經完成了' }) }));
  assert.deepEqual(r.alerts, ['送出失敗：這張點交單已經完成了']); assert.equal(r.btn.disabled, false);
  console.log('ok 沒有 state 欄位就不靠中文字串判斷');

  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: 'MOVED' }) }));
  assert.deepEqual(r.alerts, ['系統正在更新中，請等幾分鐘後重新整理本頁，再試一次。']); assert.equal(r.btn.disabled, false);
  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: 'PDF_PENDING' }) }));
  assert.deepEqual(r.alerts, []); assert.match(text(r.app), /點交完成/); assert.doesNotMatch(text(r.app), /0 元/);
  r = await run(async () => ({ status: 200, json: async () => ({ ok: true, pdf_url: 'https://drive.google.com/file/d/x/view', compensation_total: 800 }) }));
  assert.match(text(r.app), /800 元.*PDF 由管理人員提供/); assert.doesNotMatch(r.app, /<a |drive\.google/);
  console.log('ok MOVED 白話、PDF_PENDING 成功、後端回 pdf_url 也不出現連結');
})().catch((e) => { console.error(e); process.exit(1); });
