/**
 * TASK-03　建合約單 API：create / list（管理端用）
 * 前端呼叫的入口都走 doGet / doPost。
 */

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function requireAdmin(p) {
  const s = getSettings();
  const pass = String(s['admin.pass'] || '');
  if (!pass) throw new Error('尚未設定管理端通行碼，請先執行 setupAdminPass()');
  if (String(p.pass || '') !== pass) {
    const err = new Error('通行碼錯誤');
    err.code = 401;
    throw err;
  }
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  try {
    switch (p.action) {
      case 'rooms':
        return jsonOut({ ok: true, rooms: ROOMS, equip: EQUIP_ITEMS });
      case 'list':
        requireAdmin(p);
        return jsonOut({ ok: true, contracts: listContracts() });
      case 'contract':
        return jsonOut(getContractByToken(p.token, e));
      case 'handover':
        return jsonOut(getHandoverByToken(p.token, e));
      default:
        return jsonOut({ ok: false, error: '未知的 action：' + p.action });
    }
  } catch (err) {
    return jsonOut({ ok: false, error: err.message, code: err.code || 500 });
  }
}

function doPost(e) {
  const p = Object.assign({}, (e && e.parameter) || {});
  try {
    if (e && e.postData && e.postData.contents) {
      Object.assign(p, JSON.parse(e.postData.contents));
    }
  } catch (err) { /* 非 JSON body 就沿用 parameter */ }

  try {
    switch (p.action) {
      // ── 讀取類：與 doGet 完全相同的四個 action（2026-08-15 新增）──
      // 為什麼要在 doPost 也掛一份：新的集團管理系統一律用 POST 呼叫後端
      // （POST + text/plain 可避開 CORS preflight；用 GET 會讓通行碼出現在
      // 網址列，瀏覽器紀錄與伺服器 log 都會留下）。原本這四個只在 doGet 有，
      // 透過新系統呼叫會落進下面的 default 回「未知的 action」。
      //
      // 這是純新增：doGet 那四個 case 一個字沒動，舊網址與已發出的簽約連結
      // 行為完全不變；這裡只是把同樣的函式再掛一個入口。
      case 'rooms':
        return jsonOut({ ok: true, rooms: ROOMS, equip: EQUIP_ITEMS });
      case 'list':
        requireAdmin(p);
        return jsonOut({ ok: true, contracts: listContracts() });
      case 'contract':
        return jsonOut(getContractByToken(p.token, e));
      case 'handover':
        return jsonOut(getHandoverByToken(p.token, e));

      case 'create':
        requireAdmin(p);
        return jsonOut(createContract(p, e));
      case 'sign':
        return jsonOut(submitSign(p, e));
      case 'handoverCreate':
        return jsonOut(createHandover(p, e));
      case 'handoverSign':
        return jsonOut(submitHandover(p, e));
      // 2026-10-26 純新增（Eason 同意）：送出點交後，管理系統現場把點交 PDF 交給同仁
      case 'handoverPdf':
        requireAdmin(p);
        return jsonOut(getHandoverPdf(p, e));
      case 'terminate':
        return jsonOut(markTerminate(p, e));
      case 'delete':
        requireAdmin(p);
        return jsonOut(deleteContract(p, e));
      case 'cleanupTest':
        requireAdmin(p);
        cleanupE2E();
        return jsonOut({ ok: true });
      case 'setSetting':
        requireAdmin(p);
        if (!p.key) throw new Error('缺少 key');
        setSetting(String(p.key), p.value);
        return jsonOut({ ok: true, key: p.key, value: p.value });
      // 'wipeAll' 端點已於 2026-08-14 移除（Eason 指示）。
      // 原本帶 admin 通行碼＋confirm=WIPE 就能從網路清空所有合約與點交資料。
      // 正式合約是法律文件，這個端點的風險與用途完全不成比例；要清測試資料請用 cleanupTest。
      default:
        return jsonOut({ ok: false, error: '未知的 action：' + p.action });
    }
  } catch (err) {
    return jsonOut({ ok: false, error: err.message, code: err.code || 500 });
  }
}

/**
 * 建立合約單
 * 必填：name, id_no, phone, mail_addr, room, term_start, deposit_type
 * 選填：bed, deposit_amt, fee_mgmt, fee_water, fee_power, force
 */
function createContract(p, e) {
  ['name', 'room', 'term_start'].forEach(function (k) {
    if (!p[k]) throw new Error('缺少必填欄位：' + k);
  });

  const roomDef = ROOMS.filter(function (r) { return r.room === p.room; })[0];
  if (!roomDef) throw new Error('未知房間：' + p.room);
  const bed = String(p.bed || '');
  if (roomDef.beds.length > 0 && roomDef.beds.indexOf(bed) < 0) {
    throw new Error(p.room + ' 必須指定床位：' + roomDef.beds.join('／'));
  }
  if (roomDef.beds.length === 0 && bed) {
    throw new Error(p.room + ' 是整間出租，不應指定床位');
  }
  const occupancy = roomDef.type === '單人房' ? (p.occupancy === '合租' ? '合租' : '自住') : '';

  if (!p.force) {
    const conflict = occupancyConflict(p.room, bed, occupancy);
    if (conflict) return { ok: false, warn: '床位重複', message: conflict + '確定要建立嗎？' };
  }

  const s = getSettings();
  const months = Number(s['term.months'] || 6);
  const start = new Date(p.term_start);
  const end = addMonthsMinusDay(start, months);

  const id = nextId('C', 'contracts', 'contract_id');
  const token = genToken();

  appendRow('contracts', {
    contract_id: id, token: token,
    name: p.name, id_no: '', phone: '', mail_addr: p.mail_addr || '',  // 身分資料由同仁簽署時自填（Eason 2026-07-23）
    room: p.room, bed: bed,
    room_type: occupancy === '合租' ? '單人房合租' : roomDef.type,
    rent: rentOf(p.room, occupancy),
    deposit_type: '免押金', deposit_amt: 0,  // 2026-07-23 Eason：實際未收押金，條文已刪押金敘述
    fee_mgmt: p.fee_mgmt || '由出租人負擔',
    fee_water: p.fee_water || '由出租人負擔',
    fee_power: p.fee_power || '由出租人負擔',
    term_start: fmtDate(start), term_end: fmtDate(end), term_no: 1,
    status: '待簽', terminate_flag: '', notified_at: '',
    equip_json: '', signed_at: '', signed_ip: '', signed_ua: '',
    sign_img_id: '', pdf_id: '',
    terms_ver: TERMS_VERSION, created_at: nowStr(),
  });

  logAudit('create', id, e, (p.room + ' ' + bed).trim() + '／' + p.name);

  return {
    ok: true, contract_id: id, token: token,
    rent: rentOf(p.room, occupancy), term_start: fmtDate(start), term_end: fmtDate(end),
    sign_url: SITE_BASE + 'sign.html?t=' + token,
  };
}

function listContracts() {
  return readSheet('contracts').map(function (r) {
    return {
      contract_id: r.contract_id, name: r.name,
      room: r.room, bed: r.bed, room_type: r.room_type,
      room_bed_display: roomBedDisplay(r), rent: r.rent,
      term_start: fmtDate(r.term_start), term_end: fmtDate(r.term_end), term_no: r.term_no,
      status: r.status, terminate_flag: r.terminate_flag,
      signed_at: fmtDateTime(r.signed_at), pdf_id: r.pdf_id, token: r.token,
      // 2026-12-24：待簽且連結已過 30 天＝「連結已過期」，這種合約不再占床位（Core.gs holdsBed_）
      link_expired: String(r.status) === '待簽' && isLinkExpired_(r),
    };
  });
}

/**
 * 只列出、不動資料：現在有哪些待簽合約因為連結過期而「不再占床位」。
 * 上線前後都可在 Apps Script 編輯器直接執行 checkExpiredPendingReleases()，看日誌裡的張數與房床。
 * 只讀 contracts，不寫任何東西；日誌不含姓名、身分證、電話（只有編號、房床、過期天數）。
 */
function expiredPendingContracts_(now) {
  const t = (now || new Date()).getTime();
  return readSheet('contracts').filter(function (r) {
    return String(r.status) === '待簽' && isLinkExpired_(r, now);
  }).map(function (r) {
    const created = parseCreatedAt_(r.created_at);
    return {
      contract_id: r.contract_id, room: r.room, bed: String(r.bed || ''),
      room_type: r.room_type, created_at: fmtDateTime(r.created_at),
      days_since_created: Math.floor((t - created.getTime()) / 86400000),
    };
  });
}

function checkExpiredPendingReleases() {
  const list = expiredPendingContracts_();
  Logger.log('連結已過期、未簽、不再占床位的待簽合約：' + list.length + ' 張');
  list.forEach(function (x) {
    Logger.log('　' + x.contract_id + '　' + (x.room + ' ' + x.bed).trim() + '　建立於 ' + x.created_at + '（' + x.days_since_created + ' 天前）');
  });
  return { count: list.length, contracts: list };
}

var LINK_TTL_DAYS = 30;
var LINK_EXPIRED_MSG = '連結已過期，請洽管理員重發';
var SIGN_PNG_MAX_CHARS = 500 * 1024;  // 簽名圖 data URL 字元數上限（約 500KB）

/** created_at 可能是 'yyyy-MM-dd HH:mm:ss'（台北時間字串）或被試算表轉成 Date；解析不出回 null */
function parseCreatedAt_(v) {
  if (!v) return null;
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? null : v;
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const d = new Date(m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '+08:00');
  return isNaN(d.getTime()) ? null : d;
}

/** 待簽合約是否已超過 30 天（created_at 缺漏或無法解析→視為未過期，避免誤殺） */
function isLinkExpired_(row, now) {
  const created = parseCreatedAt_(row.created_at);
  if (!created) return false;
  return ((now || new Date()).getTime() - created.getTime()) > LINK_TTL_DAYS * 86400000;
}

/** sign_png 必須是 data:image/png;base64, 開頭且大小不超過上限；回傳錯誤訊息或空字串 */
function checkSignPng_(v) {
  const s = String(v || '');
  const prefix = 'data:image/png;base64,';
  if (s.indexOf(prefix) !== 0) return '簽名格式不正確';
  if (s.length > SIGN_PNG_MAX_CHARS) return '簽名圖檔過大';
  const body = s.slice(prefix.length);
  if (!/^[A-Za-z0-9+\/]+={0,2}$/.test(body)) return '簽名格式不正確';
  // 2026-10-12：解碼後前 8 bytes 必須是 PNG 檔頭 89 50 4E 47 0D 0A 1A 0A（取前 12 個 base64 字元＝9 bytes，無需補 =）
  if (body.length < 12) return '簽名格式不正確';
  let head;
  try { head = Utilities.base64Decode(body.slice(0, 12)); } catch (err) { return '簽名格式不正確'; }
  const sig = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
  for (let i = 0; i < 8; i++) { if ((head[i] & 0xFF) !== sig[i]) return '簽名格式不正確'; }
  return '';
}

/** Phase 2 才會用到，這裡先放最小版本供測試 */
function getContractByToken(token, e) {
  if (!token) throw new Error('缺少 token');
  const hit = readSheet('contracts').filter(function (r) { return r.token === token; })[0];
  if (!hit) throw new Error('連結無效');
  logAudit('open', hit.contract_id, e, '');
  // 2026-10-12 Eason 同意：已簽署的連結只回狀態＋簽署日期＋非個資欄位，不回身分證／電話／地址／條文（條文內含個資）
  if (hit.status !== '待簽') {
    return {
      ok: true, state: 'signed',
      contract: {
        // 保留：姓名＋房床＋簽署時間（簽約人本人看完成畫面用）；已不回 contract_id、租期
        name: hit.name, room_bed: roomBedDisplay(hit),
        signed_at: fmtDateTime(hit.signed_at),
      },
    };
  }
  // 2026-10-12 Eason 同意：未簽連結自建立起 30 天到期（用既有欄位 created_at 推算；讀不到就不擋，不影響舊資料）
  if (isLinkExpired_(hit)) {
    return { ok: false, state: 'expired', code: 410, error: LINK_EXPIRED_MSG };
  }
  return {
    ok: true,
    state: 'pending',
    contract: {
      contract_id: hit.contract_id, name: hit.name, id_no: hit.id_no,
      phone: hit.phone, mail_addr: hit.mail_addr,
      room: hit.room, bed: hit.bed, room_bed: roomBedDisplay(hit),
      rent: hit.rent, deposit_type: hit.deposit_type, deposit_amt: hit.deposit_amt,
      term_start: fmtDate(hit.term_start), term_end: fmtDate(hit.term_end),
      terms_ver: hit.terms_ver, pdf_id: hit.pdf_id,
    },
    equip: EQUIP_ITEMS,
    terms: renderTerms(hit),
  };
}

// ────────────────────────────────────────────
// 本機自測用（在編輯器直接跑，不經 HTTP）
// ────────────────────────────────────────────

/** TASK-02／03 驗收：token、編號、房型費率、床位重複 */
function testPhase1() {
  const t = [];
  for (let i = 0; i < 100; i++) t.push(genToken());
  const uniq = t.filter(function (v, i) { return t.indexOf(v) === i; }).length;
  const fmtOk = t.every(function (v) { return /^[0-9a-f]{32}$/.test(v); });
  Logger.log('① token：100 個產生 ' + uniq + ' 個不重複，格式全部合格＝' + fmtOk);

  const expect = { '二樓單人房': 3500, '二樓四人房': 1500, '三樓單人房': 3500,
                   '三樓1號房': 2000, '三樓2號房': 3500, '三樓3號房': 2000 };
  const rentOk = Object.keys(expect).every(function (r) { return rentOf(r) === expect[r]; });
  Logger.log('② 六種房間租金對照＝' + rentOk +
             '（' + Object.keys(expect).map(function (r) { return r + ':' + rentOf(r); }).join('、') + '）');

  const end = addMonthsMinusDay(new Date('2026-08-01'), 6);
  Logger.log('③ 租期：2026-08-01 起六個月 → ' + fmtDate(end) + '（應為 2027-01-31）');

  const s = getSettings();
  Logger.log('④ settings 讀到 ' + Object.keys(s).length + ' 個 key；清潔費＝' + s['fee.cleaning']);
  Logger.log('　 出租人統編＝「' + (s['lessor.taxid'] || '（未填）') + '」');
}

/** 建三筆測試合約，驗編號流水與床位重複警告 */
function testCreateThree() {
  const pass = getSettings()['admin.pass'];
  const base = { pass: pass, mail_addr: '新竹市測試路1號', term_start: '2026-08-01' };
  const r1 = createContract(Object.assign({}, base, { name: '測試一', room: '二樓單人房' }));
  const r2 = createContract(Object.assign({}, base, { name: '測試二', room: '三樓1號房', bed: '雙人床位A' }));
  const r3 = createContract(Object.assign({}, base, { name: '測試三', room: '三樓1號房', bed: '雙人床位A' }));
  Logger.log('① 第一筆：' + r1.contract_id + '　租金 ' + r1.rent + '　租期 ' + r1.term_start + '~' + r1.term_end);
  Logger.log('② 第二筆：' + r2.contract_id + '　租金 ' + r2.rent);
  Logger.log('③ 第三筆（同床位）：' + JSON.stringify(r3));
  Logger.log('　 → 第三筆應該回 warn:床位重複，而不是建立成功');
}

/**
 * 刪除單一合約——僅限「待簽」（建錯單、還沒簽的）。
 * 已簽合約（在住／已退宿）一律不可刪，保留法律存證（鐵則 5）。
 */
function deleteContract(p, e) {
  if (!p.contract_id) throw new Error('缺少 contract_id');
  const sh = getSheet('contracts');
  const hit = readSheet('contracts').filter(function (r) { return r.contract_id === p.contract_id; })[0];
  if (!hit) throw new Error('找不到合約：' + p.contract_id);
  if (String(hit.status) !== '待簽') {
    throw new Error('只能刪除「待簽」的合約；' + p.contract_id + ' 目前為「' + hit.status + '」，已簽署合約不可刪除。');
  }
  // 待簽通常尚無 PDF／簽名圖，保險起見仍嘗試丟垃圾桶
  [hit.sign_img_id, hit.pdf_id].forEach(function (id) {
    if (id) try { DriveApp.getFileById(id).setTrashed(true); } catch (err) {}
  });
  sh.deleteRow(hit._row);
  logAudit('delete', p.contract_id, e, (hit.room + ' ' + (hit.bed || '')).trim() + '／' + hit.name);
  return { ok: true, contract_id: p.contract_id };
}

/** 清掉測試資料（contracts 裡姓名以「測試」開頭的列） */
function cleanupTestContracts() {
  const sh = getSheet('contracts');
  const rows = readSheet('contracts');
  const del = rows.filter(function (r) { return String(r.name).indexOf('測試') === 0; })
                  .map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
  del.forEach(function (row) { sh.deleteRow(row); });
  Logger.log('清掉 ' + del.length + ' 筆測試合約');
}
