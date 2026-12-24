// tests/helpers/dorm-env.js —— 宿舍後端測試用環境：真的 gs 原始碼＋記憶體裡的假試算表（不打網路、不連 Google）
// DORM_GAS_DIR=<資料夾> 可改載入別的版本（例如 git show 出來的修正前版本）。
'use strict';
const vm = require('vm'), fs = require('fs'), path = require('path'), assert = require('assert');
const DIR = process.env.DORM_GAS_DIR || path.join(__dirname, '..', '..', 'apps-script');
const TZ = 'Asia/Taipei';
const pad = (n) => String(n).padStart(2, '0');
const tpe = (d) => { const t = new Date(d.getTime() + 8 * 3600e3); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}:${pad(t.getUTCSeconds())}`; };
const daysAgo = (n) => tpe(new Date(Date.now() - n * 86400e3));
const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0x0D]);
const PNG = 'data:image/png;base64,' + Buffer.concat([PNG_HEAD, Buffer.alloc(900)]).toString('base64');

function fmtTz(d, fmt) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
  return fmt.replace('yyyy', parts.year).replace('MM', parts.month).replace('dd', parts.day).replace('HH', parts.hour).replace('mm', parts.minute).replace('ss', parts.second);
}

/** 建一個全新環境：真的 gs 原始碼＋記憶體試算表。 */
function makeEnv(dir) {
  dir = dir || DIR;
  const tables = {
    contracts: [], handovers: [], audit_log: [],
    settings: [],
  };
  const HEADERS = {};
  const logs = [];
  function sheet(name) {
    const t = tables[name];
    return {
      getDataRange: () => ({ getValues: () => [HEADERS[name]].concat(t.map((r) => HEADERS[name].map((h) => (r[h] === undefined ? '' : r[h])))) }),
      getRange: (r, c) => ({
        getValues: () => [HEADERS[name]],
        setValue: (v) => { t[r - 2][HEADERS[name][c - 1]] = v; },
      }),
      getLastColumn: () => HEADERS[name].length,
      getLastRow: () => t.length + 1,
      appendRow: (arr) => { const o = {}; HEADERS[name].forEach((h, i) => { o[h] = arr[i]; }); t.push(o); },
      deleteRow: (row) => { t.splice(row - 2, 1); },
    };
  }
  const ctx = {
    console, Logger: { log: (x) => logs.push(String(x)) },
    ContentService: { createTextOutput: (s) => ({ s, setMimeType() { return this; } }), MimeType: { JSON: 1 } },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      formatDate: (d, tz, fmt) => fmtTz(new Date(d), fmt),
      base64Decode: (b) => Array.from(Buffer.from(b, 'base64')).map((x) => (x > 127 ? x - 256 : x)),
      newBlob: () => ({}), getUuid: () => require('crypto').randomUUID(),
    },
    DriveApp: { getFolderById: () => ({ createFile: () => ({ getId: () => 'F' }) }), getFileById: () => ({ setTrashed() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'x' }) },
  };
  vm.createContext(ctx);
  ['Setup.gs', 'Core.gs', 'Terms.gs', 'Api.gs', 'Sign.gs', 'Handover.gs'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), ctx, { filename: f }));
  const defs = vm.runInContext('SHEET_DEFS', ctx);
  Object.keys(defs).forEach((k) => { HEADERS[k] = defs[k]; });
  ctx.getSheet = (n) => sheet(n);                        // 真的 readSheet／appendRow／updateRow／getSettings 跑在假表上
  ctx.buildContractPdf = () => 'pdf://contract';          // PDF 靠既有 docs-pdf 測試；這裡只驗資料
  ctx.buildHandoverPdf = () => 'pdf://handover';
  const E = { ctx, tables, logs };
  E.set = (key, value) => { vm.runInContext('_settingsCache = null', ctx); const t = tables.settings; const hit = t.find((r) => r.key === key); if (hit) hit.value = value; else t.push({ key, value, note: '' }); };
  E.unset = (key) => { vm.runInContext('_settingsCache = null', ctx); const i = tables.settings.findIndex((r) => r.key === key); if (i >= 0) tables.settings.splice(i, 1); };
  E.reset = () => { vm.runInContext('_settingsCache = null', ctx); };
  // 預設設定（取程式裡的預設表，與正式 Setup 一致），再放通行碼與雲端資料夾
  vm.runInContext('DEFAULT_SETTINGS', ctx).forEach((r) => tables.settings.push({ key: r[0], value: r[1], note: r[2] }));
  E.set('admin.pass', 'pw'); E.set('drive.folder_id', 'folder'); E.set('collect.ip', 'FALSE');
  E.addContract = (o) => { const row = Object.assign({ contract_id: 'C' + (tables.contracts.length + 1), token: 'tok' + (tables.contracts.length + 1), name: '甲', room: '二樓單人房', bed: '', room_type: '單人房', rent: 3500, term_start: '2026-12-01', term_end: '2027-05-31', term_no: 1, status: '待簽', created_at: daysAgo(1), equip_json: '' }, o); tables.contracts.push(row); return row; };
  E.create = (o) => ctx.createContract(Object.assign({ name: '乙', term_start: '2027-01-01', pass: 'pw' }, o), {});
  E.sign = (tok) => { try { return ctx.submitSign({ token: tok, sign_png: PNG, id_no: 'a123456789', phone: '0912345678', equip: [{ item: '書桌', ok: true }] }, {}); } catch (e) { return { err: e.message }; } };
  E.handover = (cid, items, needCleaning) => {
    const r = ctx.createHandover({ pass: 'pw', contract_id: cid }, {});
    const out = ctx.submitHandover({ token: r.token, sign_png: PNG, items, need_cleaning: needCleaning }, {});
    return { create: r, out, row: tables.handovers.find((h) => h.token === r.token) };
  };
  return E;
}


module.exports = { makeEnv, daysAgo, tpe, PNG, DIR };
