// tests/sign-submit-retry.test.js —— sign.html 送出失敗後按鈕必須恢復可按
// 跑法：node tests/sign-submit-retry.test.js
// 從 sign.html 抽出真正的 submit() 原始碼，在假的 document／fetch 下執行（不打網路）。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'sign.html'), 'utf8');
const m = /async function submit\(data\) \{[\s\S]*?\n\}\n/.exec(html);
assert.ok(m, '找不到 submit()');
// 錯誤碼白話與 apiCall（2026-12 改打公司主機後新增）、PDF_PENDING 判斷：一併抽出來在同一個沙盒執行
const helpers = /const SYS_BUSY_MSG[\s\S]*?\n\}\n(?=\n\/\/ ── 取資料)/.exec(html);
assert.ok(helpers, '找不到錯誤碼白話與 apiCall');
const pend = /function isPdfPending\(j\) \{[^\n]*\}\n/.exec(html);
assert.ok(pend, '找不到 isPdfPending()');

async function run(fetchImpl, timeoutMs) {
  const btn = { disabled: false, textContent: '確認送出' };
  const alerts = [];
  let done = null;
  const els = { submit: btn, f_id_no: { value: 'a123456789' }, f_phone: { value: '0912345678' }, f_mail_addr: { value: 'x' } };
  const sandbox = {
    document: { getElementById: (id) => els[id] },
    qs: new URLSearchParams('t=TOK'), equipBoxes: [], pad: { dataUrl: () => 'data:image/png;base64,AA' },
    navigator: { userAgent: 'UA' }, MOCK: false, API_URL: 'https://example.test/exec',
    fetch: fetchImpl, alert: (x) => alerts.push(x), showDone: (msg, pending, already) => { done = [msg, !!pending, !!already]; },
    JSON, String, Promise, setTimeout, clearTimeout, AbortController, Object,
  };
  vm.createContext(sandbox);
  vm.runInContext(helpers[0].replace('API_TIMEOUT_MS = 60000', 'API_TIMEOUT_MS = ' + (timeoutMs || 60000)) + '\n' + pend[0] + '\n' + m[0] + '\nthis.submit = submit;', sandbox);
  await sandbox.submit();
  return { btn, alerts, done };
}

(async () => {
  let r = await run(async () => { throw new TypeError('Failed to fetch'); });
  assert.deepEqual(r.alerts, ['連線失敗，請檢查網路後再按一次送出']);
  assert.equal(r.btn.disabled, false); assert.equal(r.btn.textContent, '確認送出'); assert.equal(r.done, null);
  console.log('ok 網路錯誤 → 提示連線失敗、按鈕恢復');

  r = await run(async () => ({ json: async () => { throw new SyntaxError('not json'); } }));
  assert.deepEqual(r.alerts, ['連線失敗，請檢查網路後再按一次送出']);
  assert.equal(r.btn.disabled, false); assert.equal(r.btn.textContent, '確認送出');
  console.log('ok 回應不是 JSON → 提示連線失敗、按鈕恢復');

  r = await run(async () => ({ json: async () => ({ ok: false, error: 'E' }) }));
  assert.deepEqual(r.alerts, ['送出失敗：E']);
  assert.equal(r.btn.disabled, false); assert.equal(r.btn.textContent, '確認送出');
  console.log('ok 後端 ok:false → 原提示、按鈕恢復');

  r = await run(async () => ({ json: async () => ({ ok: true, pdf_url: 'https://drive.google.com/x' }) }));
  assert.deepEqual(r.done, ['簽署完成', false, false]); assert.deepEqual(r.alerts, []);
  console.log('ok 成功流程不變');

  // ── 2026-12 改打公司主機：各錯誤碼顯示白話、按鈕都要能再按；PDF_PENDING 是成功 ──
  const BUSY_TXT = '系統正在更新中，請等幾分鐘後重新整理本頁，再試一次。';
  for (const code of ['MOVED', 'MIRROR_READONLY', 'READONLY']) {
    r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: code }) }));
    assert.deepEqual(r.alerts, [BUSY_TXT]); assert.equal(r.btn.disabled, false); assert.equal(r.done, null);
  }
  console.log('ok MOVED／MIRROR_READONLY／READONLY → 系統更新中白話');

  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: 'LOCAL_ONLY' }) }));
  assert.match(r.alerts[0], /^這個功能目前無法從這裡使用/); assert.equal(r.btn.disabled, false);
  r = await run(async () => ({ status: 413, json: async () => ({ ok: false, error: 'TOO_LARGE' }) }));
  assert.match(r.alerts[0], /^簽名資料太大/); assert.equal(r.btn.disabled, false);
  r = await run(async () => ({ status: 413, json: async () => { throw new SyntaxError('x'); } }));
  assert.match(r.alerts[0], /^簽名資料太大/); assert.equal(r.btn.disabled, false);
  r = await run(async () => ({ status: 429, json: async () => ({ ok: false, error: 'RATE_LIMIT' }) }));
  assert.match(r.alerts[0], /^操作太頻繁/);
  r = await run(async () => ({ status: 503, json: async () => ({ ok: false, error: 'BUSY' }) }));
  assert.match(r.alerts[0], /^系統目前忙碌中/);
  console.log('ok LOCAL_ONLY／413／429／BUSY → 白話、按鈕恢復');

  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: '身分證字號格式不正確（英文字母開頭，共 10 碼）' }) }));
  assert.deepEqual(r.alerts, ['送出失敗：身分證字號格式不正確（英文字母開頭，共 10 碼）']);
  console.log('ok 後端原文錯誤（格式不符）照舊顯示');

  r = await run((url, init) => new Promise((_, rej) => { init.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))); }), 30);
  assert.match(r.alerts[0], /^連線逾時。請先不要重複送出/); assert.equal(r.btn.disabled, false); assert.equal(r.done, null);
  console.log('ok 逾時 → 提示先重新整理確認、按鈕恢復');

  for (const body of [{ ok: false, error: 'PDF_PENDING' }, { ok: true, pdf_pending: true, pdf_url: '' }]) {
    r = await run(async () => ({ status: 200, json: async () => body }));
    assert.deepEqual(r.alerts, []); assert.deepEqual(r.done, ['簽署完成', true, false]);
  }
  console.log('ok PDF_PENDING → 顯示簽署完成（不是失敗）、不彈警示');

  // 第一次回應丟失（斷線）→ 第二次後端回「已簽署過」(state:'signed')：顯示完成、不彈警示
  let n = 0;
  r = await run(async () => { if (n++ === 0) throw new TypeError('Failed to fetch'); return { status: 200, json: async () => ({ ok: false, error: '這份合約已經簽署過了', state: 'signed' }) }; });
  assert.deepEqual(r.alerts, ['連線失敗，請檢查網路後再按一次送出']);   // 第一次：只有連線失敗提示
  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: '這份合約已經簽署過了', state: 'signed' }) }));
  assert.deepEqual(r.alerts, []); assert.deepEqual(r.done, ['這份合約先前已完成簽署', false, true]);
  console.log('ok 再按一次後端回已簽署 → 顯示先前已完成、沒有 alert');

  // 沒有 state 欄位、只有同樣中文訊息：不比對字串，照一般失敗處理
  r = await run(async () => ({ status: 200, json: async () => ({ ok: false, error: '這份合約已經簽署過了' }) }));
  assert.deepEqual(r.alerts, ['送出失敗：這份合約已經簽署過了']); assert.equal(r.done, null);
  console.log('ok 沒有 state 欄位就不靠中文字串判斷');

  // 後端回了 pdf_url（任何值）：完成畫面不帶連結參數
  r = await run(async () => ({ status: 200, json: async () => ({ ok: true, pdf_url: 'minifile:abc' }) }));
  assert.deepEqual(r.done, ['簽署完成', false, false]);
  console.log('ok pdf_url 不傳給完成畫面');
})().catch((e) => { console.error(e); process.exit(1); });
