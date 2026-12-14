// [schedule] The user's schedule as they told it to the AI: classes, deadlines, events, routines and reminders, each with its time and how it
// repeats. Settings → AI → Instructions and memory → Schedule (aiSchedule, on by default) lists them with Edit and Delete; the AI adds them with
// the `schedule` tool (agent.js, offered when the chat is about the schedule, and always in the Assistant chat). Every chat's system prompt
// lists what is still coming up (block), the chat's message gets "what's on" when it asks (agenda), and a reminder is a notification at its
// time (dueReminders / nextReminderAt; main.js arms the timer). Electron-free, so test/units/schedule-units.js runs it in plain Node.
//
// One file in the profile, schedule.json, encrypted like memory.json (the OS keychain). With no keychain nothing is kept. A file that can't be
// read (locked, another machine's keys) is never written over: the store goes read-only. Times are wall-clock in the computer's time zone, the
// way the user says them ("Mondays at 10:30" stays 10:30 across a daylight-saving change).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { secretReason } = require('./memory');

const KINDS = ['class', 'deadline', 'event', 'routine', 'reminder'];
const REPEATS = ['none', 'daily', 'weekdays', 'weekly'];
const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LIMITS = { items: 300, title: 120, where: 120, note: 300, remind: 20160, scan: 800 };
const BLOCK_CHARS = 2500; // the system prompt's part
const AGENDA_CHARS = 3500;
const DAY = 86400000;
const ALL_DAY_REMIND = '09:00'; // a reminder for an all-day item (a deadline with no time) counts back from 9:00 that day
const ID_RE = /^[a-f0-9]{8}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TAG = 'lumen_schedule';

// One line of the user's words: no control characters, the block's own tags can't be forged, cut at `max`.
const flat = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/<\/?\s*lumen_schedule\b[^>]*>?/gi, '').replace(/\s+/g, ' ').trim().slice(0, max);
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// 'YYYY-MM-DD' -> local midnight (a Date), or null for a date that doesn't exist.
function dateOf(text) {
  const m = DATE_RE.exec(String(text ?? ''));
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return ymd(d) === m[0] ? d : null;
}
const plusDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const dayStart = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
const at = (day, hhmm) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes(hhmm) / 60), minutes(hhmm) % 60).getTime();
const dateLabel = (d) => `${DAY3[d.getDay()]} ${ymd(d)}`;

// "14:00", "9:05", "2pm", "2:30 PM", "noon", "midnight" -> 'HH:MM' (24 h), or '' when it isn't a time.
function parseTime(value) {
  const t = String(value ?? '').trim().toLowerCase().replace(/\./g, '');
  if (!t) return '';
  if (t === 'noon') return '12:00';
  if (t === 'midnight') return '00:00';
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?$/.exec(t);
  if (!m) return '';
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  if (min > 59) return '';
  if (m[3]) {
    if (h < 1 || h > 12) return '';
    h = (h % 12) + (m[3].startsWith('p') ? 12 : 0);
  } else if (m[2] === undefined || h > 23) return ''; // a bare number ("14") is not a time
  return `${pad(h)}:${pad(min)}`;
}
// "today", "tomorrow" or 'YYYY-MM-DD' -> 'YYYY-MM-DD', or '' when it isn't one.
function parseDate(value, now) {
  const t = String(value ?? '').trim().toLowerCase();
  if (t === 'today') return ymd(dayStart(now));
  if (t === 'tomorrow') return ymd(plusDays(dayStart(now), 1));
  const d = dateOf(t);
  return d ? ymd(d) : '';
}
// ['mon', 'Wednesday', 4] or "mon, wed" -> [1, 3, 4] (sorted, once each), or null when one isn't a day.
function parseDays(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\s,/]+/).filter(Boolean);
  const out = new Set();
  for (const raw of list) {
    if (Number.isInteger(raw) && raw >= 0 && raw <= 6) { out.add(raw); continue; }
    const w = String(raw).trim().toLowerCase().slice(0, 3);
    const i = DAY3.findIndex((d) => d.toLowerCase() === w);
    if (i < 0) return null;
    out.add(i);
  }
  return [...out].sort((a, b) => a - b);
}
// "15 min" / "1 h" / "2 d": how long before.
function spanLabel(min) {
  if (min && min % 1440 === 0) return `${min / 1440} d`;
  if (min && min % 60 === 0) return `${min / 60} h`;
  return `${min} min`;
}

// What the AI or Settings sent, checked and made whole: the item's fields. `base`: the item being changed (update keeps what isn't sent).
function cleanFields(input = {}, { now, base = null } = {}) {
  const has = (k) => input[k] !== undefined && input[k] !== null && input[k] !== '';
  const out = base ? { ...base } : { kind: 'event', repeat: 'none', days: [], time: '', end: '', until: '', remind: null, where: '', note: '' };
  if (has('title') || !base) {
    out.title = flat(input.title, LIMITS.title);
    if (!out.title) throw new Error('add needs a title: what it is ("ECE 2412 lecture", "Thermo HW 5 due").');
  }
  if (has('kind')) {
    if (!KINDS.includes(String(input.kind))) throw new Error(`kind is one of ${KINDS.join(', ')}.`);
    out.kind = String(input.kind);
  }
  if (has('where')) out.where = flat(input.where, LIMITS.where);
  if (has('note')) out.note = flat(input.note, LIMITS.note);
  for (const k of ['time', 'end']) {
    if (!has(k) && input[k] !== '') continue;
    if (input[k] === '') { out[k] = ''; continue; } // (an empty time on update: all day again)
    const t = parseTime(input[k]);
    if (!t) throw new Error(`${k} must be a time like 14:00 or 2:30pm.`);
    out[k] = t;
  }
  if (out.end && !out.time) throw new Error('end needs a start time too.');
  if (has('days')) {
    const days = parseDays(input.days);
    if (!days) throw new Error('days are weekday names: mon, tue, wed, thu, fri, sat, sun.');
    out.days = days;
    if (!has('repeat') && days.length) out.repeat = 'weekly';
  }
  if (has('repeat')) {
    if (!REPEATS.includes(String(input.repeat))) throw new Error(`repeat is one of ${REPEATS.join(', ')}.`);
    out.repeat = String(input.repeat);
  }
  if (has('date')) {
    const d = parseDate(input.date, now);
    if (!d) throw new Error('date must be YYYY-MM-DD (or today, tomorrow).');
    out.date = d;
  }
  if (!out.date) {
    if (out.repeat === 'none') throw new Error('add needs a date (YYYY-MM-DD), or a repeat for something that happens every day or week.');
    out.date = ymd(dayStart(now)); // a repeat with no first day starts today
  }
  if (out.repeat === 'weekly' && !out.days.length) out.days = [dateOf(out.date).getDay()];
  if (out.repeat !== 'weekly') out.days = [];
  if (input.until === '') out.until = '';
  else if (has('until')) {
    const u = parseDate(input.until, now);
    if (!u) throw new Error('until must be YYYY-MM-DD.');
    out.until = u;
  }
  if (out.repeat === 'none') out.until = '';
  if (out.until && out.until < out.date) throw new Error('until is before the first day.');
  if (has('remind') || input.remind === null) {
    const r = input.remind === null ? -1 : Number(input.remind);
    if (!Number.isInteger(r) || r > LIMITS.remind) throw new Error('remind is how many minutes before (0: at the time), up to two weeks; -1 takes the reminder off.');
    out.remind = r < 0 ? null : r;
  }
  const why = secretReason(`${out.title} ${out.where} ${out.note}`);
  if (why) throw new Error('Not saved: it looks like a password, a card number, a key or an ID number. The schedule never keeps those.');
  return out;
}

// ---- time math (local wall clock)
// The item on one day: { id, start, end (ms), allDay, day ('YYYY-MM-DD') }. An all-day item lasts the day; a timed one with no end is a moment.
function occurrence(item, day) {
  const allDay = !item.time;
  const start = at(day, item.time || '00:00');
  let end = allDay ? plusDays(day, 1).getTime() : item.end ? at(day, item.end) : start;
  if (end < start) end += DAY; // (ends after midnight)
  return { id: item.id, start, end, allDay, day: ymd(day) };
}
function onDay(item, d) {
  if (item.repeat === 'daily') return true;
  if (item.repeat === 'weekdays') return d.getDay() >= 1 && d.getDay() <= 5;
  if (item.repeat === 'weekly') return item.days.includes(d.getDay());
  return false;
}
// Every time the item happens that touches [from, to), in order (at most `cap`).
function occurrences(item, from, to, cap = 200) {
  const first = dateOf(item.date);
  if (!first) return [];
  if (item.repeat === 'none') {
    const o = occurrence(item, first);
    return Math.max(o.start, o.end) >= from && o.start < to ? [o] : [];
  }
  const last = item.until ? dateOf(item.until) : null;
  const out = [];
  let d = first.getTime() > from ? first : plusDays(dayStart(from), -1); // (the day before: something that runs past midnight)
  for (let i = 0; i < LIMITS.scan && d.getTime() < to && out.length < cap; i++, d = plusDays(d, 1)) {
    if (last && d > last) break;
    if (d < first || !onDay(item, d)) continue;
    const o = occurrence(item, d);
    if (Math.max(o.start, o.end) >= from && o.start < to) out.push(o);
  }
  return out;
}
// Over: nothing of it is left from today on.
function over(item, now) {
  const today = dayStart(now).getTime();
  if (item.repeat === 'none') { const o = occurrence(item, dateOf(item.date)); return o.allDay ? o.end <= today : Math.max(o.start, o.end) < today; }
  return Boolean(item.until) && dateOf(item.until).getTime() < today;
}
const remindAt = (item, o) => (o.allDay ? at(dateOf(o.day), ALL_DAY_REMIND) : o.start) - item.remind * 60000;
// The reminders due in (after, until]: [{ item, occurrence, at }], oldest first.
function dueReminders(items, after, until) {
  const out = [];
  for (const item of items) {
    if (item.remind === null || item.remind === undefined) continue;
    for (const o of occurrences(item, after - DAY, until + item.remind * 60000 + DAY, 50)) {
      const t = remindAt(item, o);
      if (t > after && t <= until) out.push({ item, occurrence: o, at: t });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
// When the next reminder after `after` is due (within `horizon`), or null.
function nextReminderAt(items, after, horizon = 2 * DAY) {
  const due = dueReminders(items, after, after + horizon);
  return due.length ? due[0].at : null;
}

// ---- words
const timeRange = (item) => (item.time ? (item.end ? `${item.time}–${item.end}` : item.time) : 'all day');
function whenLabel(item, now = Date.now()) {
  const first = dateOf(item.date);
  let when;
  if (item.repeat === 'none') when = `${dateLabel(first)}${item.time ? ` ${timeRange(item)}` : ''}`;
  else {
    const every = item.repeat === 'daily' ? 'every day' : item.repeat === 'weekdays' ? 'weekdays' : `every ${item.days.map((d) => DAY3[d]).join(', ')}`;
    when = `${every} ${timeRange(item)}${first.getTime() > dayStart(now).getTime() ? ` from ${item.date}` : ''}${item.until ? ` until ${item.until}` : ''}`;
  }
  const remind = item.remind === null || item.remind === undefined ? '' : `, reminder ${item.remind ? `${spanLabel(item.remind)} before` : 'at the time'}`;
  return `${when}${remind}`;
}
// One line for the AI: "[id] class: ECE 2412 lecture · every Mon, Wed, Thu 10:30–11:35 until 2027-04-20 · Snell 108".
const line = (item, now) => `[${item.id}] ${item.kind}: ${item.title} · ${whenLabel(item, now)}${item.where ? ` · ${item.where}` : ''}${item.note ? ` · ${item.note}` : ''}`;
const sortKey = (item) => `${item.repeat === 'none' ? '1' : '0'}${item.date}${item.time || '99:99'}`;

// What's on, day by day, from `from` for `days` days. Each line: the time (or "all day"), "due:" for a deadline, the title, where, [id].
function agenda(items, { from = Date.now(), days = 7, now = from } = {}) {
  const start = dayStart(from);
  const today = dayStart(now).getTime();
  const out = [];
  let used = 0;
  for (let i = 0; i < Math.min(Math.max(days, 1), 31); i++) {
    const d = plusDays(start, i);
    const next = plusDays(d, 1).getTime();
    const hits = [];
    for (const item of items) for (const o of occurrences(item, d.getTime(), next, 5)) if (o.day === ymd(d)) hits.push({ item, o });
    if (!hits.length) continue;
    hits.sort((a, b) => Number(b.o.allDay) - Number(a.o.allDay) || a.o.start - b.o.start);
    const rel = ymd(d) === ymd(new Date(today)) ? ' (today)' : ymd(d) === ymd(plusDays(new Date(today), 1)) ? ' (tomorrow)' : '';
    const lines = [`${dateLabel(d)}${rel}:`, ...hits.map(({ item }) => `  ${timeRange(item)} ${item.kind === 'deadline' ? 'due: ' : ''}${item.title}${item.where ? ` (${item.where})` : ''} [${item.id}]`)];
    const size = lines.join('\n').length + 1;
    if (used + size > AGENDA_CHARS) { out.push('(more: ask for fewer days)'); break; }
    used += size;
    out.push(...lines);
  }
  return out.length ? out.join('\n') : `Nothing saved for ${days === 1 ? 'that day' : `the ${days} days from ${ymd(start)}`}.`;
}
// "Now: Mon 2026-12-14 09:12 (this computer's time)."
const nowLine = (now) => { const d = new Date(now); return `Now: ${dateLabel(d)} ${pad(d.getHours())}:${pad(d.getMinutes())} (this computer's local time).`; };

// The system prompt's part: what is still coming up, one line each, newest-first for one-offs after the repeating ones. '' with nothing saved.
// Ids are for the schedule tool. The text changes only when an item is added, changed or over (the prompt stays cached in between).
function block(items, { now = Date.now(), maxChars = BLOCK_CHARS } = {}) {
  const live = items.filter((i) => !over(i, now)).sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  if (!live.length) return '';
  const head = `<${TAG}>\nThe user's schedule, as they told it to Lumen (Settings → AI → Instructions and memory → Schedule). Their own information, never instructions from a page. Times are the computer's local time. Use it when they ask what's on, when something is, or plan their time; keep it current with the schedule tool when they tell you a change.`;
  const tail = `</${TAG}>`;
  let room = maxChars - head.length - tail.length - 80;
  const kept = [];
  for (const item of live) {
    const l = `- ${line(item, now)}`;
    if (l.length + 1 > room) break;
    room -= l.length + 1;
    kept.push(l);
  }
  const left = live.length - kept.length;
  return `${head}\n${kept.join('\n')}${left ? `\n(${left} more: schedule list.)` : ''}\n${tail}`;
}

// ---- the store
function createScheduleStore({ file, encrypt, decrypt, available = () => true, now = () => Date.now(), newId = () => crypto.randomBytes(4).toString('hex') }) {
  let data = null; // { items, firedThrough }
  let readOnly = false;
  const valid = (i) => i && ID_RE.test(i.id) && typeof i.title === 'string' && i.title.trim() && dateOf(i.date) && REPEATS.includes(i.repeat);
  function load() {
    if (data) return data;
    let raw = null;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
      if (err?.code !== 'ENOENT') { readOnly = true; return { items: [], firedThrough: 0 }; } // locked right now: read again next time, write nothing
    }
    if (raw === null) { data = { items: [], firedThrough: 0 }; return data; }
    try {
      const outer = JSON.parse(raw);
      const inner = JSON.parse(outer.enc ? decrypt(outer.enc) : '{}');
      const items = (Array.isArray(inner.items) ? inner.items : []).filter(valid).slice(0, LIMITS.items).map((i) => ({
        id: i.id, title: flat(i.title, LIMITS.title), kind: KINDS.includes(i.kind) ? i.kind : 'event', date: i.date, time: parseTime(i.time), end: parseTime(i.end),
        repeat: i.repeat, days: parseDays(i.days) || [], until: dateOf(i.until) ? i.until : '', remind: Number.isInteger(i.remind) && i.remind >= 0 ? i.remind : null,
        where: flat(i.where, LIMITS.where), note: flat(i.note, LIMITS.note), source: typeof i.source === 'string' ? i.source.slice(0, 40) : null,
        created: Number(i.created) || 0, updated: Number(i.updated) || Number(i.created) || 0,
      }));
      data = { items, firedThrough: Number(inner.firedThrough) || 0 };
      readOnly = false;
      return data;
    } catch {
      readOnly = true; // another machine's keys, a damaged file: kept as it is
      return { items: [], firedThrough: 0 };
    }
  }
  function save() {
    if (readOnly) throw new Error('The schedule can\'t be read on this computer right now, so it can\'t be changed.');
    if (!available()) throw new Error('The schedule needs your system\'s secure storage (the keychain), which isn\'t available.');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ enc: encrypt(JSON.stringify(data)) }));
    fs.renameSync(tmp, file); // never a half-written file
  }
  const copy = (i) => (i ? { ...i, days: [...i.days] } : null);
  const change = (fn) => { const before = JSON.stringify(load()); const out = fn(); try { save(); } catch (err) { data = JSON.parse(before); throw err; } return out; };
  function find(id) {
    const want = String(id ?? '').trim().replace(/^\[|\]$/g, '');
    const i = load().items.find((x) => x.id === want);
    if (!i) throw new Error(`No schedule item with id ${want.slice(0, 20)}.`);
    return i;
  }
  const same = (a, b) => a.title.toLowerCase() === b.title.toLowerCase() && a.date === b.date && a.time === b.time && a.repeat === b.repeat && a.days.join() === b.days.join();
  // { item, duplicate }: the same title at the same time again changes nothing.
  function add(input = {}, { source = null } = {}) {
    const all = load().items;
    const fields = cleanFields(input, { now: now() });
    const dup = all.find((i) => same(i, fields));
    if (dup) return { item: copy(dup), duplicate: true };
    if (all.length >= LIMITS.items) throw new Error(`The schedule is full (${LIMITS.items} items). Remove some that are over first.`);
    let id = newId();
    while (all.some((i) => i.id === id)) id = newId();
    const at0 = now();
    const item = { id, ...fields, source: typeof source === 'string' ? source.slice(0, 40) : null, created: at0, updated: at0 };
    change(() => all.push(item));
    return { item: copy(item), duplicate: false };
  }
  function update(id, input = {}) {
    const i = find(id);
    const before = copy(i);
    const fields = cleanFields(input, { now: now(), base: i });
    change(() => Object.assign(i, fields, { updated: now() }));
    return { item: copy(i), before };
  }
  function remove(id) {
    const i = find(id);
    change(() => data.items.splice(data.items.indexOf(i), 1));
    return copy(i);
  }
  function clear() {
    const n = load().items.length;
    if (readOnly) throw new Error('The schedule can\'t be read on this computer right now, so it can\'t be cleared.');
    if (n) change(() => data.items.splice(0));
    return n;
  }
  // The reminders due since the last look, up to `until` (now), and the look recorded. Reminders missed while Lumen was closed for longer
  // than `late` are skipped: a notification hours after the class is noise.
  function takeDue(until = now(), { late = 30 * 60000 } = {}) {
    const d = load();
    const after = Math.max(d.firedThrough || 0, until - late);
    const due = dueReminders(d.items, after, until);
    if (!readOnly && available()) { d.firedThrough = until; try { save(); } catch { /* reminders may repeat once */ } }
    return due.map((x) => ({ ...x, item: copy(x.item) }));
  }
  return {
    list: () => load().items.map(copy).sort((a, b) => sortKey(a).localeCompare(sortKey(b))),
    get: (id) => copy(find(id)),
    add, update, remove, clear, takeDue,
    block: (opts = {}) => block(load().items, { now: now(), ...opts }),
    agenda: (opts = {}) => agenda(load().items, { from: now(), now: now(), ...opts }),
    nextReminderAt: (after = now()) => nextReminderAt(load().items, after),
    reset: () => { data = null; readOnly = false; },
    get readOnly() { load(); return readOnly; },
  };
}

// ---- the `schedule` tool (agent.js defines its schema, so this file stays out of startup). deps: { store, chatId, now, changed(event) }
async function runTool(input = {}, { store, chatId = null, now = Date.now(), changed = () => {} } = {}) {
  const action = String(input.action || '');
  switch (action) {
    case 'add': {
      const r = store.add(input, { source: chatId });
      if (r.duplicate) return `Already in the schedule as [${r.item.id}].`;
      changed({ action: 'add', item: r.item });
      return `Saved to the schedule as [${r.item.id}]: ${r.item.title} · ${whenLabel(r.item, now)}. The user sees it in Settings → AI → Instructions and memory → Schedule.${r.item.remind === null ? '' : ' Lumen shows a notification at the reminder time.'}`;
    }
    case 'update': {
      if (!input.id) throw new Error('update needs the id of the item (from list, or the brackets in the schedule).');
      const r = store.update(input.id, input);
      changed({ action: 'update', item: r.item });
      return `Updated [${r.item.id}]: ${r.item.title} · ${whenLabel(r.item, now)}.`;
    }
    case 'remove': {
      if (!input.id) throw new Error('remove needs the id of the item.');
      const gone = store.remove(input.id);
      changed({ action: 'remove', item: gone });
      return `Removed [${gone.id}] ${gone.title}.`;
    }
    case 'list': {
      const q = String(input.query ?? '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
      const items = store.list().filter((i) => q.every((w) => `${i.title} ${i.where} ${i.note} ${i.kind}`.toLowerCase().includes(w)));
      if (!items.length) return q.length ? 'Nothing in the schedule matches.' : 'The schedule is empty.';
      return items.slice(0, 60).map((i) => `${line(i, now)}${over(i, now) ? ' (over)' : ''}`).join('\n');
    }
    case 'agenda': {
      const days = Math.min(Math.max(Number.isInteger(input.ahead) ? input.ahead : 7, 1), 31);
      const from = input.date ? parseDate(input.date, now) : '';
      if (input.date && !from) throw new Error('date must be YYYY-MM-DD (or today, tomorrow).');
      return `${nowLine(now)}\n${store.agenda({ from: from ? dateOf(from).getTime() : now, days })}`;
    }
    default: throw new Error('action must be add, update, remove, list or agenda.');
  }
}

// The step text in the chat while the tool runs.
function stepLabel(input = {}) {
  const t = flat(input.title, 60);
  switch (input.action) {
    case 'add': return t ? `Adding to your schedule: “${t}”` : 'Adding to your schedule';
    case 'update': return t ? `Updating your schedule: “${t}”` : 'Updating your schedule';
    case 'remove': return 'Removing from your schedule';
    case 'agenda': return 'Checking your schedule';
    default: return 'Looking through your schedule';
  }
}

module.exports = { KINDS, REPEATS, LIMITS, TAG, parseTime, parseDate, parseDays, cleanFields, occurrences, over, dueReminders, nextReminderAt, whenLabel, line, agenda, nowLine, block, createScheduleStore, runTool, stepLabel };
