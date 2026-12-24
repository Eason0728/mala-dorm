/**
 * TASK-09／10　退宿點交：建單、取單、簽署、賠償計算、PDF
 *
 * 賠償規則（2026-12-24 主管定案）：設備「未歸還」→ 計該項單價（不管正常或異常；鑰匙沒還也照賠）；
 * 已歸還＝0（異常也不收）；勾「需清潔」→ 加清潔費。
 * 金額一律以後端 settings 重算，不信任前端傳來的總額。
 */

const DEFAULT_CLEANING_FEE = 3000;

/** 賠償單價有沒有「真的設」：沒這個 key、空白、只有空白字元＝沒設；數字 0、字串 '0' 是有設（0 就是 0）。
 *  （清潔費不用這支：只有空白字元的清潔費維持舊行為＝0，見 cleaningFeeOf_） */
function settingIsSet_(v) {
  return !(v === undefined || v === null || String(v).trim() === '');
}

/** 清潔費：沒設（沒這一列、null、空字串）或不是數字，用預設 3000；設成 0 就是 0。
 *  只有空白字元（空格、Tab）維持修正前行為＝Number(' ')＝0（2026-12-24 大腦定案：不當沒設，免得多收）。 */
function cleaningFeeOf_(s) {
  const v = s['fee.cleaning'];
  if (v === undefined || v === null || String(v) === '') return DEFAULT_CLEANING_FEE;
  const n = Number(v);
  return isNaN(n) ? DEFAULT_CLEANING_FEE : n;
}

/** 設備賠償單價：回 {price, unset}；沒設（或不是數字）照 0 計並標 unset；設成 0 是有設（unset=false） */
function equipPriceOf_(s, item) {
  const v = s['price.' + item];
  if (!settingIsSet_(v)) return { price: 0, unset: true };
  const n = Number(v);
  return isNaN(n) ? { price: 0, unset: true } : { price: n, unset: false };
}

const SITE_BASE = 'https://eason0728.github.io/mala-dorm/';

function createHandover(p, e) {
  requireAdmin(p);
  if (!p.contract_id) throw new Error('缺少 contract_id');
  const c = readSheet('contracts').filter(function (r) { return r.contract_id === p.contract_id; })[0];
  if (!c) throw new Error('找不到合約：' + p.contract_id);
  if (c.status !== '在住') throw new Error('狀態為「' + c.status + '」，只有在住合約可以開點交單');

  // 已有未完成的點交單就直接回同一張，避免重複開
  const existing = readSheet('handovers').filter(function (h) {
    return h.contract_id === p.contract_id && !h.signed_at;
  })[0];
  if (existing) {
    return { ok: true, handover_id: existing.handover_id, token: existing.token,
             url: SITE_BASE + 'handover.html?t=' + existing.token, reused: true };
  }

  const id = nextId('H', 'handovers', 'handover_id');
  const token = genToken();
  appendRow('handovers', {
    handover_id: id, contract_id: p.contract_id, token: token,
    items_json: '', need_cleaning: '', compensation_total: '',
    signed_at: '', signed_ip: '', signed_ua: '', sign_img_id: '', pdf_id: '',
    created_at: nowStr(),
  });
  logAudit('handover_create', id, e, p.contract_id + '／' + c.name);
  return { ok: true, handover_id: id, token: token, url: SITE_BASE + 'handover.html?t=' + token };
}

function getHandoverByToken(token, e) {
  if (!token) throw new Error('缺少 token');
  const h = readSheet('handovers').filter(function (r) { return r.token === token; })[0];
  if (!h) throw new Error('連結無效');
  logAudit('handover_open', h.handover_id, e, '');
  // 2026-10-12：已簽署的點交連結只回狀態＋簽署日期，不回姓名、房床、品項、賠償、PDF
  if (h.signed_at) {
    return { ok: true, state: 'signed', handover: { signed_at: fmtDateTime(h.signed_at) } };
  }
  // 2026-10-12：未簽點交連結自建立（created_at）起 30 天到期，與合約同一支 isLinkExpired_
  if (isLinkExpired_(h)) {
    return { ok: false, state: 'expired', code: 410, error: LINK_EXPIRED_MSG };
  }
  const c = readSheet('contracts').filter(function (r) { return r.contract_id === h.contract_id; })[0];
  if (!c) throw new Error('找不到對應合約');
  const s = getSettings();
  return {
    ok: true,
    state: 'pending',
    handover: {
      handover_id: h.handover_id, contract_id: c.contract_id,
      name: c.name, room_bed: roomBedDisplay(c),
      term_start: fmtDate(c.term_start), term_end: fmtDate(c.term_end),
      signed_at: h.signed_at ? fmtDateTime(h.signed_at) : '',
      pdf_url: h.pdf_id ? 'https://drive.google.com/file/d/' + h.pdf_id + '/view' : '',
      items: h.items_json ? JSON.parse(h.items_json) : null,
      compensation_total: h.compensation_total,
    },
    equip: (function () {
      // 只列簽約時點收「有提供」的設備；舊資料沒有 equip_json 就全列
      let provided = null;
      try {
        const ej = JSON.parse(c.equip_json || '[]');
        if (ej.length) provided = {};
        ej.forEach(function (x) { provided[x.item] = !!x.ok; });
      } catch (err) {}
      return EQUIP_ITEMS
        .filter(function (k) { return !provided || provided[k]; })
        .map(function (k) { const pr = equipPriceOf_(s, k); return { item: k, price: pr.price, price_unset: pr.unset }; });
    })(),
    cleaning_fee: cleaningFeeOf_(s),
  };
}

/**
 * 後端重算賠償金額（唯一的權威計算）
 * 2026-12-24 主管定案：只要「未歸還」就照賠償單價計（正常但未歸還也計，例如鑰匙沒還）；已歸還＝0。
 * 單價沒設定的設備照 0 計，並放進 unpriced（點交單標示「未設定單價」），不擋住點交。
 */
function calcCompensation(items, needCleaning) {
  const s = getSettings();
  let total = 0;
  const lines = [];
  const unpriced = [];
  items.forEach(function (it) {
    if (it.returned === false) {
      const pr = equipPriceOf_(s, it.item);
      total += pr.price;
      if (pr.unset) { unpriced.push(it.item); lines.push(it.item + '：0（未設定單價）'); }
      else lines.push(it.item + '：' + pr.price);
    }
  });
  if (needCleaning) {
    const fee = cleaningFeeOf_(s);
    total += fee; lines.push('清潔費：' + fee);
  }
  return { total: total, lines: lines, unpriced: unpriced };
}

function submitHandover(p, e) {
  if (!p.token) throw new Error('缺少 token');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const h = readSheet('handovers').filter(function (r) { return r.token === p.token; })[0];
    if (!h) throw new Error('連結無效');
    if (h.signed_at) return { ok: false, error: '這張點交單已經完成了', state: 'signed' };
    if (!p.sign_png) throw new Error('缺少簽名');
    const pngErr = checkSignPng_(p.sign_png);  // 2026-10-12：與合約共用同一支簽名圖檢查
    if (pngErr) throw new Error(pngErr);
    if (isLinkExpired_(h)) return { ok: false, error: LINK_EXPIRED_MSG, state: 'expired' };

    const items = p.items || [];
    if (!items.length) throw new Error('設備清單不完整');
    items.forEach(function (it) {
      if (EQUIP_ITEMS.indexOf(it.item) < 0) throw new Error('未知設備：' + it.item);
    });

    const comp = calcCompensation(items, !!p.need_cleaning);

    const folder = DriveApp.getFolderById(String(getSettings()['drive.folder_id']));
    const b64 = String(p.sign_png).replace(/^data:image\/png;base64,/, '');
    const signFile = folder.createFile(
      Utilities.newBlob(Utilities.base64Decode(b64), 'image/png', 'sign_' + h.handover_id + '.png'));

    const ts = nowStr();
    updateRow('handovers', h._row, {
      items_json: JSON.stringify(items),
      need_cleaning: p.need_cleaning ? 'TRUE' : '',
      compensation_total: comp.total,
      signed_at: ts, signed_ip: '（不收集）', signed_ua: String(p.ua || ''),
      sign_img_id: signFile.getId(),
    });

    const c = readSheet('contracts').filter(function (r) { return r.contract_id === h.contract_id; })[0];
    updateRow('contracts', c._row, { status: '已退宿' });

    logAudit('handover_sign', h.handover_id, e,
      '賠償 ' + comp.total + '（' + (comp.lines.join('、') || '無') + '）');

    const pdfUrl = buildHandoverPdf(h.handover_id);
    // 已退宿的合約 PDF 重製為完整版（末頁附點交內容），一份檔案交代完整生命週期
    try { buildContractPdf(h.contract_id); } catch (err) {
      logAudit('pdf_rebuild_fail', h.contract_id, null, String(err));
    }
    return { ok: true, pdf_url: pdfUrl, compensation_total: comp.total, unpriced: comp.unpriced, signed_at: ts };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 2026-10-26 純新增（Eason 同意，方案 A）：回傳已完成點交單的 PDF 檔本身（base64），
 * 讓管理系統在現場把檔案交給同仁（手機分享／下載）。雲端硬碟的 PDF 沒開分享，同仁打不開連結。
 * 只給管理端（doPost 已 requireAdmin）；只認已簽署、已產生 PDF 的點交單；不改任何資料（只記一筆稽核）。
 * 不檢查 30 天連結到期：那是給同仁的公開連結用的，這裡是管理端。
 */
var HANDOVER_PDF_MAX_BYTES = 8 * 1024 * 1024;
function getHandoverPdf(p, e) {
  if (!p.token) throw new Error('缺少 token');
  const h = readSheet('handovers').filter(function (r) { return r.token === p.token; })[0];
  if (!h) throw new Error('找不到點交單');
  if (!h.signed_at) return { ok: false, error: '這張點交單還沒完成，沒有 PDF' };
  if (!h.pdf_id) return { ok: false, error: '點交單 PDF 還沒產生，請稍後再試' };
  const file = DriveApp.getFileById(String(h.pdf_id));
  // 先看大小再讀內容（大檔不整份吃進記憶體）；讀完再確認一次
  if (Number(file.getSize()) > HANDOVER_PDF_MAX_BYTES) return { ok: false, error: 'PDF 檔案太大，請從雲端硬碟下載' };
  const bytes = file.getBlob().getBytes();
  if (bytes.length > HANDOVER_PDF_MAX_BYTES) return { ok: false, error: 'PDF 檔案太大，請從雲端硬碟下載' };
  const name = String(file.getName() || ('點交單_' + h.handover_id + '.pdf'));
  // 記「取檔」不是「下載」：管理系統一打開完成畫面就會先取檔（iOS 分享要按下當下就有檔）
  logAudit('handover_pdf_fetch', h.handover_id, e, name);
  return {
    ok: true,
    name: name,
    mime: 'application/pdf',
    pdf_b64: Utilities.base64Encode(bytes)
  };
}

function buildHandoverPdf(handoverId) {
  const h = readSheet('handovers').filter(function (r) { return r.handover_id === handoverId; })[0];
  if (!h) throw new Error('找不到點交單：' + handoverId);
  const c = readSheet('contracts').filter(function (r) { return r.contract_id === h.contract_id; })[0];
  const s = getSettings();

  const doc = DocumentApp.create('__tmp_' + handoverId);
  const body = doc.getBody();
  body.clear();
  // 一頁式版面（Eason 2026-07-24）
  body.setMarginTop(34).setMarginBottom(30).setMarginLeft(52).setMarginRight(52);
  appendHandoverContent(body, h, c, s);

  doc.saveAndClose();
  const docFile = DriveApp.getFileById(doc.getId());
  const name = fmtDate(h.signed_at || new Date()) + '_' + c.name + '_設備點交.pdf';
  const blob = docFile.getAs('application/pdf').setName(name);
  const folder = DriveApp.getFolderById(String(s['drive.folder_id']));
  const olds = folder.getFilesByName(name);
  while (olds.hasNext()) olds.next().setTrashed(true);
  const pdf = folder.createFile(blob);
  docFile.setTrashed(true);
  updateRow('handovers', h._row, { pdf_id: pdf.getId() });
  logAudit('handover_pdf', h.handover_id, null, name);
  return pdf.getUrl();
}

/**
 * 點交內容渲染（共用）：單獨的點交 PDF 與「已退宿完整版合約 PDF」的附頁都用這一份，
 * 兩邊各寫一次版面必然不一致——同 Terms.gs 的單一來源原則。
 */
function appendHandoverContent(body, h, c, s) {
  const items = JSON.parse(h.items_json || '[]');
  const FONT = 'Noto Sans TC';
  const p = function (text, opt) {
    const o = opt || {};
    const el = body.appendParagraph(text || '');
    el.setFontFamily(FONT).setFontSize(o.size || 9.5).setBold(!!o.bold)
      .setLineSpacing(1.15).setSpacingBefore(o.before === undefined ? 2 : o.before);
    if (o.center) el.setAlignment(DocumentApp.HorizontalAlignment.CENTER);
    if (o.color) el.setForegroundColor(o.color);
    return el;
  };

  const logos = p('', { center: true, before: 0 });
  logos.appendInlineImage(Utilities.newBlob(Utilities.base64Decode(LOGO_MALA_B64), 'image/jpeg'))
       .setWidth(38).setHeight(38);
  logos.appendText('　');
  logos.appendInlineImage(Utilities.newBlob(Utilities.base64Decode(LOGO_MOZHU_B64), 'image/jpeg'))
       .setWidth(38).setHeight(36);
  p('承租人歸還設備範圍明細表', { center: true, size: 15, bold: true, before: 4 });
  p('承租人：' + c.name + '　　房間／床位：' + roomBedDisplay(c), { center: true, size: 10, before: 4 });
  p('原租賃期間：' + fmtRoc(c.term_start) + ' 至 ' + fmtRoc(c.term_end)
    + '　　點交日期：' + fmtRoc(h.signed_at || new Date()), { center: true, size: 9 });

  const rows = [['設備項目', '賠償單價', '狀態', '是否歸還', '說明']];
  items.forEach(function (it) {
    rows.push([
      it.item,
      (function () { const pr = equipPriceOf_(s, it.item); return pr.unset ? '未設定' : pr.price.toLocaleString(); })(),
      it.normal === false ? '異常' : '正常',
      it.returned === false ? '未歸還' : '已歸還',
      it.note || '',
    ]);
  });
  const table = body.appendTable(rows);
  table.setBorderWidth(0.5);
  for (let r = 0; r < rows.length; r++) {
    for (let col = 0; col < rows[r].length; col++) {
      const cell = table.getCell(r, col);
      cell.setFontFamily(FONT).setFontSize(8.5).setBold(r === 0);
      if (r === 0) cell.setBackgroundColor('#f0ece8');
      if (r > 0 && (rows[r][2] === '異常' || rows[r][3] === '未歸還'))
        cell.setForegroundColor('#b3261e');
    }
  }

  const unpricedNames = items.filter(function (it) { return it.returned === false && equipPriceOf_(s, it.item).unset; })
    .map(function (it) { return it.item; });
  if (unpricedNames.length) {
    p('※ 未設定賠償單價：' + unpricedNames.join('、') + '（未歸還，依 0 元計）', { size: 8, color: '#b3261e', before: 3 });
  }

  p('房間復原狀況：' + (String(h.need_cleaning) === 'TRUE'
      ? '未回復原狀或留有私人物品，收取清潔費 ' + cleaningFeeOf_(s).toLocaleString() + ' 元'
      : '已回復原狀，無遺留物'), { before: 5 });
  p('應賠償金額合計：新臺幣 ' + Number(h.compensation_total || 0).toLocaleString() + ' 元整',
    { bold: true, size: 11, before: 3 });
  p('上列金額依宿舍租賃契約第三條第二項約定辦理：經承租人書面確認金額無誤後，得自當期薪資代扣，或由承租人另行以現金、轉帳方式支付。',
    { size: 8, color: '#666666' });

  const st2 = body.appendTable([['承租人（電子簽名）', '出租人：' + String(s['lessor.name'] || '')]]);
  st2.setBorderWidth(0);
  st2.getCell(0, 0).setFontFamily(FONT).setFontSize(9);
  st2.getCell(0, 1).setFontFamily(FONT).setFontSize(9);
  if (h.sign_img_id) {
    st2.getCell(0, 0).appendParagraph('').appendInlineImage(
      DriveApp.getFileById(h.sign_img_id).getBlob()).setWidth(140).setHeight(51);
  }
  st2.getCell(0, 1).appendParagraph('').appendInlineImage(
    Utilities.newBlob(Utilities.base64Decode(SEAL_B64), 'image/jpeg')).setWidth(58).setHeight(58);

  p('簽署系統紀錄：' + fmtDateTime(h.signed_at) + '　裝置 ' + String(h.signed_ua || '').slice(0, 60)
    + '　單號 ' + h.handover_id, { size: 7, color: '#8a8a8a', before: 4 });
}
