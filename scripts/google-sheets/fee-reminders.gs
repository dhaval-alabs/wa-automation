/**
 * Fee reminders: Google Sheet → Mindbird WhatsApp broadcast.
 *
 * Paste this into the defaulters sheet (Extensions → Apps Script), then run
 * `setupFeeReminders` once. On a sheet that already has students in it, run
 * `markExistingAsSent` first if they should NOT all be messaged on the first
 * run. Once a day at 12:30 PM India time (SEND_TIME) it:
 *
 *   1. finds rows with all six columns filled that have not been messaged for
 *      their current amount and due date (a new row, or one the team updated);
 *   2. adds / updates those students in Mindbird Contacts, tagged
 *      "Fee Defaulter", with their fee details as attributes;
 *   3. sends ONE Mindbird broadcast with each student's own name, amount and
 *      due date — it shows in Mindbird → History, where
 *      every student's delivery status can be followed;
 *   4. writes "WA Status", "WA Sent At" and "WA Sent For" back to the row, so
 *      nobody is messaged twice for the same amount and due date.
 *
 * Every 30 minutes it also reads back from Mindbird where each message stands
 * and fills two more columns, in the same words Mindbird's History uses:
 *
 *   "Delivery Status"  Waiting / Sent / Delivered / Read / Failed / Skipped
 *   "What it means"    e.g. "Usually the phone is off or has no internet…"
 *
 * Run `refreshDeliveryStatus` to fill them straight away.
 *
 * Pasting a new version of this script keeps every setting below; the 5-minute
 * schedule keeps running it, so there is nothing to set up again.
 *
 * A row added after the day's send waits for the next day's. To send at once
 * (a first test, a catch-up), run `sendFeeRemindersNow`.
 *
 * Settings live in this script's properties (Project Settings → Script
 * properties): MINDBIRD_URL, TEMPLATE_NAME, TEMPLATE_LANGUAGE, and optionally
 * CHANNEL_ID (which WhatsApp number sends), SHEET_NAME and SEND_TIME (24-hour
 * India time, e.g. 16:00; 12:30 when unset). The Mindbird API key
 * is NOT stored there — script properties are readable by everyone who can edit
 * this sheet. `saveMindbirdKey` keeps it in the installing person's own
 * properties, which only they (and the trigger running as them) can read.
 */

var COLUMNS = {
  name: 'Student Name',
  phone: 'Mobile Number',
  email: 'Email Address',
  due: 'Installment Due Date',
  amount: 'Installment Amount',
  id: 'Installment ID',
};
var OUT = { status: 'WA Status', sentAt: 'WA Sent At', sentFor: 'WA Sent For', delivery: 'Delivery Status', meaning: 'What it means' };
var TAG = 'Fee Defaulter';
var DEFAULT_SEND_TIME = '12:30';   // India time; SEND_TIME in Script properties overrides it
var TRIES_PER_DAY = 6;             // a refused or failed daily send retries every 5 minutes, this many times
var REFRESH_MINUTES = 30;          // how often the delivery status is read back from Mindbird
var REFRESH_DAYS = 30;             // runs this recent are re-read every time; older ones once
var BROADCAST_ID = /broadcast ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

/**
 * Run once (and again after pasting a new version of this script): asks for
 * the Mindbird key the first time, and starts the daily schedule.
 *
 * Google's own "every day at" trigger fires anywhere in a 30-minute window,
 * so a light check runs every 5 minutes instead and sends on the first one at
 * or after the send time — 12:30 to 12:35. Before that, and once the day's
 * send has gone, the check returns without opening the sheet.
 */
function setupFeeReminders() {
  if (!PropertiesService.getUserProperties().getProperty('MINDBIRD_API_KEY')) saveMindbirdKey();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendFeeReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendFeeReminders').timeBased().everyMinutes(5).create();
  SpreadsheetApp.getUi().alert('Fee reminders will go out once a day at ' + sendTime_() + ' (India time), to rows added or changed since the last send. Run sendFeeRemindersNow to send straight away.');
}

/** Stores the Mindbird API key in YOUR user properties (not visible to other editors). */
function saveMindbirdKey() {
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Mindbird API key', 'Paste the key from Mindbird → API keys (scopes: Broadcasts, Contacts).', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) return;
  PropertiesService.getUserProperties().setProperty('MINDBIRD_API_KEY', r.getResponseText().trim());
}

/**
 * Optional, once, BEFORE setupFeeReminders, on a sheet that already has
 * students in it. Marks every complete row as handled without sending
 * anything, so reminders go only to rows added or changed from now on.
 * Skip it if everyone already in the sheet should get a reminder on the
 * first run.
 */
function markExistingAsSent() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    var sheet = sheet_();
    var values = sheet.getDataRange().getDisplayValues();
    if (values.length < 2) return;
    var col = columnsOf_(sheet, values[0]);
    // One write per column, not three per row: a big sheet would otherwise
    // run into Apps Script's 6-minute limit.
    var status = [], sentAt = [], sentFor = [], marked = 0;
    for (var r = 1; r < values.length; r++) {
      var row = values[r];
      var s = studentAt_(row, col);
      var fingerprint = s ? [s.id, s.amount, s.due, s.phoneRaw].join('|') : '';
      var already = row[col.sentFor] || '';
      if (s && already !== fingerprint) {
        status.push(['Not sent: already in the sheet when reminders started']);
        sentAt.push(['']);
        sentFor.push([fingerprint]);
        marked++;
      } else {
        status.push([row[col.status] || '']);
        sentAt.push([row[col.sentAt] || '']);
        sentFor.push([already]);
      }
    }
    sheet.getRange(2, col.status + 1, status.length, 1).setValues(status);
    sheet.getRange(2, col.sentAt + 1, sentAt.length, 1).setValues(sentAt);
    sheet.getRange(2, col.sentFor + 1, sentFor.length, 1).setValues(sentFor);
    SpreadsheetApp.getUi().alert(marked + ' existing rows marked as handled. Only rows added or changed from now on will get a reminder.');
  } finally {
    lock.releaseLock();
  }
}

/**
 * The scheduled job: sends once a day at the send time, and every
 * REFRESH_MINUTES reads the delivery status back. Otherwise it returns without
 * opening the sheet.
 */
function sendFeeReminders() {
  if (dailySendDue_()) {                  // cheap: no lock, no sheet
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(30000)) return;     // a previous run is still going
    try {
      if (dailySendDue_()) {              // it may have sent while this one waited
        var done = false;
        try { done = run_(); } finally { recordDailySend_(done); }
      }
    } finally {
      lock.releaseLock();
    }
  }
  if (refreshDue_()) refreshDeliveryStatus();
}

/** Sends to new and changed rows now, whatever the time. The daily send still runs. */
function sendFeeRemindersNow() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    run_();
  } finally {
    lock.releaseLock();
  }
}

/**
 * Fills "Delivery Status" and "What it means" from Mindbird. One call for the
 * last REFRESH_DAYS days of fee reminders; an older run is asked for by its id
 * only while its rows are still empty. A row the sheet refused itself
 * ("Not sent: …") shows Skipped with that reason.
 */
function refreshDeliveryStatus() {
  PropertiesService.getScriptProperties().setProperty('LAST_REFRESH', String(new Date().getTime()));
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    refresh_();
  } finally {
    lock.releaseLock();
  }
}

function refreshDue_() {
  var last = Number(PropertiesService.getScriptProperties().getProperty('LAST_REFRESH')) || 0;
  return new Date().getTime() - last >= REFRESH_MINUTES * 60000;
}

function refresh_() {
  var base = (PropertiesService.getScriptProperties().getProperty('MINDBIRD_URL') || '').replace(/\/+$/, '');
  var key = PropertiesService.getUserProperties().getProperty('MINDBIRD_API_KEY');
  if (!base || !key) throw new Error('Set MINDBIRD_URL in Script properties and run setupFeeReminders.');

  var sheet = sheet_();
  var values = sheet.getDataRange().getDisplayValues();
  if (values.length < 2) return;
  var col = columnsOf_(sheet, values[0]);

  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var status = row[col.status] || '';
    var m = BROADCAST_ID.exec(status);
    rows.push({
      id: m ? m[1].toLowerCase() : '',
      refused: !m && /^Not sent:/.test(status) ? status.replace(/^Not sent:\s*/, '') : '',
      phone: last10_(waNumber_(clean_(row[col.phone])) || row[col.phone]),
      delivery: row[col.delivery] || '',
      meaning: row[col.meaning] || '',
    });
  }

  // 1) Every fee-reminder run of the last REFRESH_DAYS days.
  var runs = {};
  addRuns_(runs, get_(base + '/api/broadcast/status?series=fee-reminders&days=' + REFRESH_DAYS, key));
  // 2) Older runs, only for rows never filled (at most 100 runs a pass).
  var older = [];
  rows.forEach(function (x) { if (x.id && !runs[x.id] && !x.delivery && older.indexOf(x.id) < 0) older.push(x.id); });
  older = older.slice(0, 100);
  for (var i = 0; i < older.length; i += 50) {
    var part = older.slice(i, i + 50);
    addRuns_(runs, get_(base + '/api/broadcast/status?' + part.map(function (id) { return 'campaignId=' + id; }).join('&'), key));
  }

  var changed = false;
  var delivery = [], meaning = [];
  rows.forEach(function (x) {
    var word = x.delivery, text = x.meaning;
    if (x.refused) {
      word = 'Skipped'; text = x.refused.charAt(0).toUpperCase() + x.refused.slice(1);
    } else if (x.id && runs[x.id]) {
      var p = runs[x.id][x.phone];
      word = p ? p.status : 'Unknown';
      text = p ? p.meaning : 'Mindbird has no message to this number in that broadcast.';
    } else if (x.id && older.indexOf(x.id) >= 0) {
      word = 'Unknown'; text = 'Mindbird has no record of this broadcast.';
    }
    if (word !== x.delivery || text !== x.meaning) changed = true;
    delivery.push([word]);
    meaning.push([text]);
  });
  if (!changed) return;
  sheet.getRange(2, col.delivery + 1, delivery.length, 1).setValues(delivery);
  sheet.getRange(2, col.meaning + 1, meaning.length, 1).setValues(meaning);
}

/** runs[campaignId][last 10 digits] = { status, meaning }. Throws on a refusal, so nothing is written. */
function addRuns_(runs, res) {
  if (!res.ok) throw new Error('Mindbird refused the delivery status request: ' + res.error);
  (res.data.campaigns || []).forEach(function (c) {
    var people = {};
    (c.recipients || []).forEach(function (p) { people[last10_(p.phone)] = { status: p.status, meaning: p.meaning }; });
    runs[String(c.campaignId).toLowerCase()] = people;
  });
}

function last10_(phone) { return String(phone || '').replace(/\D/g, '').slice(-10); }

/** True from the send time until today's send has gone (or has failed TRIES_PER_DAY times). */
function dailySendDue_() {
  var now = new Date();
  if (Utilities.formatDate(now, 'Asia/Kolkata', 'HH:mm') < sendTime_()) return false;
  var state = (PropertiesService.getScriptProperties().getProperty('DAILY_SEND') || '').split('|');
  if (state[0] !== Utilities.formatDate(now, 'Asia/Kolkata', 'yyyy-MM-dd')) return true;
  return state[1] !== 'done' && (Number(state[1]) || 0) < TRIES_PER_DAY;
}

/** Today's send: "2026-10-29|done", or "2026-10-29|2" after two failed tries. */
function recordDailySend_(done) {
  var props = PropertiesService.getScriptProperties();
  var today = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyy-MM-dd');
  var state = (props.getProperty('DAILY_SEND') || '').split('|');
  var tries = state[0] === today ? (Number(state[1]) || 0) : 0;
  props.setProperty('DAILY_SEND', today + '|' + (done ? 'done' : String(tries + 1)));
}

/** SEND_TIME from Script properties if it is a valid HH:mm, else 12:30. */
function sendTime_() {
  var t = (PropertiesService.getScriptProperties().getProperty('SEND_TIME') || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : DEFAULT_SEND_TIME;
}

/**
 * One pass over the sheet. True when it is done for the day — sent, or
 * nothing to send; false when Mindbird refused, so the daily job tries again.
 */
function run_() {
  var props = PropertiesService.getScriptProperties();
  var base = (props.getProperty('MINDBIRD_URL') || '').replace(/\/+$/, '');
  var key = PropertiesService.getUserProperties().getProperty('MINDBIRD_API_KEY');
  var template = props.getProperty('TEMPLATE_NAME') || 'fee_installment_reminder';
  var language = props.getProperty('TEMPLATE_LANGUAGE') || 'en_US';
  var channelId = props.getProperty('CHANNEL_ID') || null;
  if (!base || !key) throw new Error('Set MINDBIRD_URL in Script properties and run setupFeeReminders.');

  var sheet = sheet_();
  var values = sheet.getDataRange().getDisplayValues();   // as the team sees them
  if (values.length < 2) return true;

  var col = columnsOf_(sheet, values[0]);
  var due = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var s = studentAt_(row, col);
    if (!s) continue;   // still being typed
    s.sheetRow = r + 1;
    var fingerprint = [s.id, s.amount, s.due, s.phoneRaw].join('|');
    if (row[col.sentFor] === fingerprint) continue;                     // already messaged for this
    s.fingerprint = fingerprint;
    s.phone = waNumber_(s.phoneRaw);
    var amount = indianAmount_(s.amount);
    if (!s.phone) { mark_(sheet, col, s.sheetRow, numberProblem_(s.phoneRaw), '', ''); continue; }
    if (!amount) { mark_(sheet, col, s.sheetRow, 'Not sent: "' + s.amount + '" is not an amount', '', ''); continue; }
    // The approved template (en_US) has three: {{1}} first name, {{2}} amount, {{3}} due date.
    // Its variable count must match exactly, or Meta refuses every send (#132000).
    s.variables = [firstName_(s.name), amount, s.due.replace(/,/g, '')];
    due.push(s);
  }
  if (!due.length) return true;

  // 1) Contacts — so every student is visible in Mindbird, tagged.
  var contacts = call_(base + '/api/contacts', key, {
    contacts: due.map(function (s) {
      return {
        phone: s.phone, name: s.name, email: s.email || undefined, tags: [TAG],
        attributes: { fee_installment_id: s.id, fee_amount: s.variables[1], fee_due_date: s.variables[2] },
      };
    }),
    overwriteAttributes: true,
  });
  if (!contacts.ok) {
    due.forEach(function (s) { mark_(sheet, col, s.sheetRow, 'Not sent: Mindbird contacts — ' + contacts.error, '', ''); });
    return false;   // nothing stamped as sent: the next run retries
  }

  // 2) One broadcast, each student's own values. Every run shares the series
  //    "fee-reminders", so History shows them as one entry, not one per run.
  var stamp = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd MMM yyyy, h:mm a');
  var body = {
    mode: 'recipients',
    name: 'Fee reminders · ' + stamp,
    series: 'fee-reminders',
    templateName: template,
    languageCode: language,
    recipients: due.map(function (s) { return { phone: s.phone, name: s.name, variables: s.variables }; }),
  };
  if (channelId) body.channelId = channelId;
  var res = call_(base + '/api/broadcast', key, body);

  if (!res.ok && !res.data.campaignId) {
    // Refused before anything was sent (bad key, template not approved…):
    // nothing is stamped, so the next run tries again once it is fixed.
    due.forEach(function (s) { mark_(sheet, col, s.sheetRow, 'Not sent: ' + res.error, '', ''); });
    return false;
  }
  // Accepted: Mindbird now owns delivery. Per-student status is in History.
  var note = 'Sent to Mindbird · ' + (res.data.message || res.data.error || 'see History') + ' · broadcast ' + res.data.campaignId;
  // A student outside India gets their flag at the front, so the team sees it.
  due.forEach(function (s) { var f = abroad_(s.phone); mark_(sheet, col, s.sheetRow, (f ? f + ' · ' : '') + note, stamp, s.fingerprint); });
  return true;
}

// ── helpers ──────────────────────────────────────────────────────────────────

/** The tab named in SHEET_NAME, or the first tab. */
function sheet_() {
  var name = PropertiesService.getScriptProperties().getProperty('SHEET_NAME');
  var ss = SpreadsheetApp.getActive();
  var sheet = name ? ss.getSheetByName(name) : ss.getSheets()[0];
  if (!sheet) throw new Error('No tab named "' + name + '" (check SHEET_NAME in Script properties).');
  return sheet;
}

/** A row's student, or null while any of the six columns is still empty. */
function studentAt_(row, col) {
  var s = {
    name: clean_(row[col.name]),
    phoneRaw: clean_(row[col.phone]),
    email: clean_(row[col.email]),
    due: clean_(row[col.due]),
    amount: clean_(row[col.amount]),
    id: clean_(row[col.id]),
  };
  return s.name && s.phoneRaw && s.due && s.amount && s.id ? s : null;
}

function columnsOf_(sheet, header) {
  var norm = header.map(function (h) { return String(h).trim().toLowerCase(); });
  var col = {};
  Object.keys(COLUMNS).forEach(function (k) {
    var i = norm.indexOf(COLUMNS[k].toLowerCase());
    if (i < 0) throw new Error('Missing column "' + COLUMNS[k] + '"');
    col[k] = i;
  });
  // Add Mindbird's columns at the end, once.
  Object.keys(OUT).forEach(function (k) {
    var i = norm.indexOf(OUT[k].toLowerCase());
    if (i < 0) {
      i = sheet.getLastColumn();
      sheet.getRange(1, i + 1).setValue(OUT[k]);
      norm.push(OUT[k].toLowerCase());
    }
    col[k] = i;
  });
  return col;
}

function mark_(sheet, col, sheetRow, status, sentAt, sentFor) {
  sheet.getRange(sheetRow, col.status + 1).setValue(status);
  sheet.getRange(sheetRow, col.sentAt + 1).setValue(sentAt);
  sheet.getRange(sheetRow, col.sentFor + 1).setValue(sentFor);
  // A new send starts the delivery status again; the next refresh fills it in.
  var refused = /^Not sent:/.test(status) ? status.replace(/^Not sent:\s*/, '') : '';
  sheet.getRange(sheetRow, col.delivery + 1).setValue(refused ? 'Skipped' : 'Waiting');
  sheet.getRange(sheetRow, col.meaning + 1).setValue(refused
    ? refused.charAt(0).toUpperCase() + refused.slice(1)
    : 'Handed to Mindbird. Where it stands shows here within ' + REFRESH_MINUTES + ' minutes.');
}

function call_(url, key, payload) {
  return reply_(UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + key },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  }));
}

function get_(url, key) {
  return reply_(UrlFetchApp.fetch(url, { method: 'get', headers: { Authorization: 'Bearer ' + key }, muteHttpExceptions: true }));
}

function reply_(resp) {
  var data = {};
  try { data = JSON.parse(resp.getContentText()); } catch (e) { data = {}; }
  var ok = resp.getResponseCode() < 300 && data.success !== false;
  return { ok: ok, data: data, error: data.error || data.message || ('HTTP ' + resp.getResponseCode()) };
}

function clean_(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }

/**
 * The number WhatsApp needs: country code + number, digits only. "" if it
 * cannot be a mobile.
 *
 *   India, as before    "9876500001" / "09876500001" / "+91 98765 00001" → "919876500001"
 *   Other countries     "+1 415 555 0123" / "001 415 555 0123" / "14155550123" → "14155550123"
 *                       "+44 7700 900123" → "447700900123"
 *
 * A number from outside India must carry its country code. Sheets often drops
 * the "+" and keeps the digits, which is fine: 11 to 15 digits that are not an
 * Indian number are read as already including a country code.
 *
 * A bare 10-digit number is read as Indian. One that cannot be an Indian mobile
 * (it starts with 1 to 5, like a US number written without +1) is refused with
 * a note asking for the country code, rather than sent to a wrong number.
 */
function waNumber_(raw) {
  var s = String(raw).trim();
  var intl = s.charAt(0) === '+' || s.indexOf('00') === 0;
  var d = s.replace(/\D/g, '');
  if (s.indexOf('00') === 0) d = d.slice(2);
  if (!intl) {
    if (d.length === 11 && d.charAt(0) === '0') d = d.slice(1);
    if (d.length === 10) d = '91' + d;
  }
  if (d.length < 10 || d.length > 15 || d.charAt(0) === '0') return '';
  // Anything that claims to be Indian must be a real Indian mobile.
  if (d.indexOf('91') === 0 && d.length === 12) return /^91[6-9]\d{9}$/.test(d) ? d : '';
  return d;
}

/**
 * "🇺🇸 United States" for a number from outside India; "" for India. The
 * countries students most often write from; any other shows its code, e.g. "+234".
 */
var ABROAD = [
  ['1', 'US', 'United States / Canada'], ['44', 'GB', 'United Kingdom'], ['971', 'AE', 'United Arab Emirates'],
  ['966', 'SA', 'Saudi Arabia'], ['974', 'QA', 'Qatar'], ['965', 'KW', 'Kuwait'], ['968', 'OM', 'Oman'],
  ['973', 'BH', 'Bahrain'], ['61', 'AU', 'Australia'], ['64', 'NZ', 'New Zealand'], ['65', 'SG', 'Singapore'],
  ['60', 'MY', 'Malaysia'], ['49', 'DE', 'Germany'], ['33', 'FR', 'France'], ['31', 'NL', 'Netherlands'],
  ['353', 'IE', 'Ireland'], ['39', 'IT', 'Italy'], ['34', 'ES', 'Spain'], ['41', 'CH', 'Switzerland'],
  ['46', 'SE', 'Sweden'], ['47', 'NO', 'Norway'], ['45', 'DK', 'Denmark'], ['358', 'FI', 'Finland'],
  ['48', 'PL', 'Poland'], ['81', 'JP', 'Japan'], ['82', 'KR', 'South Korea'], ['86', 'CN', 'China'],
  ['852', 'HK', 'Hong Kong'], ['66', 'TH', 'Thailand'], ['62', 'ID', 'Indonesia'], ['63', 'PH', 'Philippines'],
  ['84', 'VN', 'Vietnam'], ['977', 'NP', 'Nepal'], ['880', 'BD', 'Bangladesh'], ['94', 'LK', 'Sri Lanka'],
  ['27', 'ZA', 'South Africa'], ['234', 'NG', 'Nigeria'], ['254', 'KE', 'Kenya'], ['20', 'EG', 'Egypt'],
];
function abroad_(phone) {
  if (!phone || phone.indexOf('91') === 0 && phone.length === 12) return '';
  var best = null;
  ABROAD.forEach(function (c) { if (phone.indexOf(c[0]) === 0 && (!best || c[0].length > best[0].length)) best = c; });
  if (!best) return 'From abroad (+' + phone.slice(0, 3) + '…)';
  var flag = String.fromCodePoint(0x1F1E6 + best[1].charCodeAt(0) - 65, 0x1F1E6 + best[1].charCodeAt(1) - 65);
  return flag + ' ' + best[2];
}

/** Why a number was refused, in words the sheet's owner can act on. */
function numberProblem_(raw) {
  var d = String(raw).replace(/\D/g, '');
  if (d.length === 10 && /^[1-5]/.test(d)) return 'Not sent: "' + raw + '" is not an Indian mobile. If it is from another country, add the country code, e.g. +1 for the US';
  return 'Not sent: "' + raw + '" is not a mobile number. Use 10 digits for India, or the country code first for other countries (e.g. +1 415 555 0123)';
}

/** "TANVI SHAH" → "Tanvi". */
function firstName_(name) {
  var w = name.split(' ')[0];
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}

/** "19080" / "19,080" / "₹19080" → "19,080" (Indian grouping); "" if not a positive amount. */
function indianAmount_(raw) {
  var s = raw.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  var m = s.match(/^(\d+)(\.\d{1,2})?$/);
  if (!m || Number(s) <= 0) return '';
  var whole = m[1].replace(/^0+(?=\d)/, '');
  var last3 = whole.slice(-3);
  var rest = whole.slice(0, -3);
  var grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3;
  return grouped + (m[2] || '');
}
