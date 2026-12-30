import { chime, isMuted, setMuted } from './sound.js';
import { createDataStore } from './data/index.js';
import { CONFIG } from './config.js';
import { computeKpi } from './kpi.js';
import { createSaves, newId } from './saves.js';

// =====================================================================
//  Constants & helpers
// =====================================================================
const STATUSES = [
  { id: 'not_started', label: 'Not started', tone: 'purple' },
  { id: 'in_progress', label: 'In progress', tone: 'blue' },
  { id: 'on_hold', label: 'On hold', tone: 'yellow' },
  { id: 'completed', label: 'Completed', tone: 'green' },
];
const PRIORITIES = [
  { id: 'urgent', label: 'Urgent', tone: 'red', color: 'var(--red)' },
  { id: 'high', label: 'High', tone: 'orange', color: 'var(--orange)' },
  { id: 'medium', label: 'Medium', tone: 'blue', color: 'var(--accent)' },
  { id: 'low', label: 'Low', tone: 'gray', color: 'var(--gray)' },
];
const statusOf = (id) => STATUSES.find((s) => s.id === id) || STATUSES[0];
const prioOf = (id) => PRIORITIES.find((p) => p.id === id) || PRIORITIES[2];
const prioRank = { urgent: 0, high: 1, medium: 2, low: 3 };

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => {
  try { const x = new URL(String(u).trim()); return ['http:', 'https:', 'mailto:'].includes(x.protocol) ? x.href : null; } catch { return null; }
};
const normalizeUrl = (u) => {
  const s = String(u || '').trim();
  if (!s) return '';
  return /^[a-z]+:/i.test(s) ? s : 'https://' + s;
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const initials = (name) => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const AV_TONES = ['orange', 'purple', 'blue', 'red', 'green', 'yellow'];
const avTone = (id) => AV_TONES[[...String(id)].reduce((a, c) => a + c.charCodeAt(0), 0) % AV_TONES.length];
const avatar = (p, size = '') => `<div class="avatar ${size} tone-${avTone(p?.id || '')}" title="${esc(p?.full_name)}">${esc(initials(p?.full_name))}</div>`;
const fmtDate = (d) => d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: Math.abs(new Date(d) - Date.now()) > 183 * 864e5 ? 'numeric' : undefined }) : '';
const timeAgo = (iso) => {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return 'Just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return fmtDate(iso);
};
// Times are always shown in India time (IST), 12-hour, e.g. "27 Nov 2026, 5:00 PM".
const IST = 'Asia/Kolkata';
const fmtTime = (hhmm) => { if (!hhmm) return ''; const [h, m] = String(hhmm).split(':').map(Number); return `${h % 12 || 12}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const istFmt = new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });
const istParts = (d) => Object.fromEntries(istFmt.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
// The IST wall-clock time as a local Date (for Excel cells).
const istWall = (iso) => { const p = istParts(iso); return new Date(+p.year, ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(p.month.slice(0, 3)), +p.day, +p.hour % 24, +p.minute); };
// The moment a task is due: its date at its time (9:00 when no time is set).
const localToday = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10); };
const localDay = (iso) => { const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 10); };
const dueMoment = (date, time) => date ? new Date(`${date}T${time || '09:00'}:00`) : null;
const fmtDue = (t) => t.due_date ? fmtDate(t.due_date) + (t.due_time ? ', ' + fmtTime(t.due_time) : '') : '';
const fmtDateTime = (iso) => { if (!iso) return ''; const p = istParts(iso); return `${p.day} ${p.month.slice(0, 3)} ${p.year}, ${fmtTime(`${+p.hour % 24}:${p.minute}`)}`; };
const ROLE_LABELS = { admin: 'Admin', manager: 'Manager', member: 'Team member' };
const roleLabel = (r) => ROLE_LABELS[r] || r;
const pct = (x) => `${Math.round((x || 0) * 100)}%`;

// Icons: simple line drawings, 18px
const I = (d, s = 18) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const icon = {
  check: (s) => I('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/>', s),
  send: (s) => I('<path d="M4 12l16-8-6 17-3-7-7-2z"/>', s),
  stack: (s) => I('<rect x="4" y="4" width="16" height="6" rx="2"/><rect x="4" y="14" width="16" height="6" rx="2"/>', s),
  chart: (s) => I('<path d="M5 20V10M12 20V4M19 20v-7"/>', s),
  team: (s) => I('<circle cx="9" cy="8" r="3.2"/><path d="M3.5 19c.6-3 2.8-4.8 5.5-4.8s4.9 1.8 5.5 4.8"/><circle cx="17" cy="9" r="2.4"/><path d="M16 14.3c2.3.2 3.9 1.8 4.5 4.2"/>', s),
  people: (s) => I('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.6 7-5.6s6.2 2 7 5.6"/>', s),
  clock: (s) => I('<circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/>', s),
  undo: (s) => I('<path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 010 11H11"/>', s),
  people: (s) => I('<circle cx="9" cy="8" r="3"/><path d="M3.5 19c.8-3 3-4.5 5.5-4.5s4.7 1.5 5.5 4.5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.8 14.6c2.3.2 3.9 1.6 4.7 4.4"/>', s),
  list: (s) => I('<path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/>', s),
  note: (s) => I('<path d="M6 3.5h9l4 4v13H6z"/><path d="M14.5 3.5v4.5H19M9 12h7M9 15.5h7"/>', s),
  pin: (s) => I('<path d="M9 4h6l-1 5 3 3v1.5H7V12l3-3z"/><path d="M12 13.5V20"/>', s),
  grip: (s) => I('<circle cx="9" cy="7" r="1.2"/><circle cx="15" cy="7" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="17" r="1.2"/><circle cx="15" cy="17" r="1.2"/>', s),
  tag: (s) => I('<path d="M3.5 12.5V4.5a1 1 0 011-1h8l8 8-9 9z"/><circle cx="8.5" cy="8.5" r="1.6"/>', s),
  sound: (s) => I('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 010 6M18 6.5a7.5 7.5 0 010 11"/>', s),
  muted: (s) => I('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>', s),
  bell: (s) => I('<path d="M6 16V11a6 6 0 1112 0v5l1.5 2h-15L6 16z"/><path d="M10 20.5a2.2 2.2 0 004 0"/>', s),
  plus: (s) => I('<path d="M12 5v14M5 12h14"/>', s),
  search: (s) => I('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>', s),
  link: (s) => I('<path d="M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1"/>', s),
  lock: (s) => I('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 018 0v3"/>', s),
  eye: (s) => I('<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>', s),
  cal: (s) => I('<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>', s),
  x: (s) => I('<path d="M6 6l12 12M18 6L6 18"/>', s),
  plan: (s) => I('<path d="M4 6h9M8 12h11M6 18h8"/>', s),
  sliders: (s) => I('<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>', s),
  trash: (s) => I('<path d="M5 7h14M10 7V5h4v2M7 7l1 13h8l1-13"/>', s),
  out: (s) => I('<path d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4M10 16l-4-4 4-4M6 12h10"/>', s),
  moon: (s) => I('<path d="M20 14.5A8 8 0 019.5 4a8 8 0 1010.5 10.5z"/>', s),
  sun: (s) => I('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', s),
  grid: (s) => I('<rect x="4" y="4" width="7" height="7" rx="2"/><rect x="13" y="4" width="7" height="7" rx="2"/><rect x="4" y="13" width="7" height="7" rx="2"/><rect x="13" y="13" width="7" height="7" rx="2"/>', s),
  board: (s) => I('<rect x="3.5" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="16.5" y="4" width="4" height="7" rx="1.5"/>', s),
  at: (s) => I('<circle cx="12" cy="12" r="3.6"/><path d="M15.6 12v1.4a2.6 2.6 0 005.2 0V12a8.8 8.8 0 10-3.5 7"/>', s),
  alert: (s) => I('<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>', s),
  chat: (s) => I('<path d="M5 18.5V6.5A2.5 2.5 0 017.5 4h9A2.5 2.5 0 0119 6.5v7a2.5 2.5 0 01-2.5 2.5H9z"/>', s),
  pencil: (s) => I('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/>', s),
  pause: (s) => I('<circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/>', s),
  play: (s) => I('<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5 3.5-5 3.5z"/>', s),
  circle: (s) => I('<circle cx="12" cy="12" r="9"/>', s),
  repeat: (s) => I('<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 014-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 01-4 4H4"/>', s),
  dots: (s) => I('<circle cx="12" cy="5.5" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="12" cy="18.5" r="1.3"/>', s),
  chev: (s) => I('<path d="M6 9l6 6 6-6"/>', s),
  checkmark: (s) => I('<path d="M5 12.5l4.5 4.5L19 7.5"/>', s),
  chevR: (s) => I('<path d="M9.5 6l6 6-6 6"/>', s),
  chevL: (s) => I('<path d="M14.5 6l-6 6 6 6"/>', s),
  image: (s) => I('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M20.5 16l-5-5-9 8.5"/>', s),
  brush: (s) => I('<path d="M14.5 4.5l5 5-8 8-5-5z"/><path d="M6.5 12.5c-2 .5-3 2-3 4.5 0 1 .2 2 .5 3 3.5 0 6-1 6.5-4"/>', s),
  report: (s) => I('<path d="M6 3.5h9l4 4v13H6z"/><path d="M9 17v-3M12 17v-6M15 17v-4"/>', s),
  copy: (s) => I('<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 00-2-2H6a2 2 0 00-2 2v8a2 2 0 002 2h2"/>', s),
  mail: (s) => I('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5L12 13l8.5-6.5"/>', s),
  download: (s) => I('<path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/>', s),
  print: (s) => I('<path d="M7 9V4h10v5"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/>', s),
  bold: (s) => I('<path d="M7.5 5h5.2a3.4 3.4 0 010 6.8H7.5zM7.5 11.8h6.2a3.6 3.6 0 010 7.2H7.5z"/>', s),
  italic: (s) => I('<path d="M10.5 5H17M7 19h6.5M14 5l-4 14"/>', s),
  underline: (s) => I('<path d="M7.5 4.5v6.2a4.5 4.5 0 009 0V4.5M6 20h12"/>', s),
  strike: (s) => I('<path d="M4.5 12h15M16.5 7.6C16 5.8 14.3 5 12.2 5 9.7 5 7.8 6.2 7.8 8.3c0 1.6 1 2.7 3 3.7M7.3 15.8C7.7 17.9 9.5 19 12 19c2.7 0 4.6-1.2 4.6-3.5 0-1.5-.7-2.6-2-3.5"/>', s),
  heading: (s) => I('<path d="M6.5 5v14M17.5 5v14M6.5 12h11"/>', s),
  textColor: (s) => I('<path d="M7 15l5-11 5 11M8.8 11.3h6.4"/><path class="ink" d="M5 20h14" stroke-width="3"/>', s),
  marker: (s) => I('<path d="M9 13.5l7.5-8.5 3.5 3-7.5 8.5H9z"/><path class="ink" d="M5 20h14" stroke-width="3"/>', s),
  bullets: (s) => I('<path d="M9.5 6H20M9.5 12H20M9.5 18H20"/><path d="M4.8 6h.01M4.8 12h.01M4.8 18h.01" stroke-width="3"/>', s),
  numbers: (s) => I('<path d="M10.5 6H20M10.5 12H20M10.5 18H20"/><path d="M4 4.8L5.5 4v5M4 15.3c.3-.8 2.5-.9 2.5.5 0 1-2.5 2-2.5 3.2h2.7" stroke-width="1.6"/>', s),
  clearFormat: (s) => I('<path d="M6 5h12M12 5l-2.5 14M15 15l5 5M20 15l-5 5"/>', s),
  arrow: (s) => I('<path d="M7 17L17 7M9 7h8v8"/>', s),
  info: (s) => I('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>', s),
  gear: (s) => I('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/><circle cx="12" cy="12" r="6.5"/>', s),
  rows: (s) => I('<path d="M4 6h16M4 12h16M4 18h16"/>', s),
  upload: (s) => I('<path d="M12 16V5M7 9.5l5-5 5 5M5 20h14"/>', s),
  user: (s) => I('<circle cx="12" cy="9" r="3.5"/><path d="M5.5 19.5c1-3 3.5-4.5 6.5-4.5s5.5 1.5 6.5 4.5"/><circle cx="12" cy="12" r="10"/>', s),
};
const NOTE_STYLE = {
  completed: ['green', 'Task completed', 'check'], on_hold: ['yellow', 'Task on hold', 'pause'], assigned: ['blue', 'New task for you', 'plus'],
  in_progress: ['blue', 'Task in progress', 'play'], not_started: ['purple', 'Task moved back', 'circle'],
  meeting: ['purple', 'Meeting', 'people'],
  tagged: ['purple', 'You were tagged', 'at'], reminder: ['orange', 'Reminder', 'bell'], blocked: ['red', 'Task blocked', 'alert'], remark: ['blue', 'New remark', 'chat'], resolved: ['green', 'Blocker resolved', 'check'],
};
const noteStyle = (type) => { const [tone, title, ic] = NOTE_STYLE[type] || NOTE_STYLE.assigned; return { tone, title, ic: icon[ic] }; };
const statusIcon = { not_started: icon.circle, in_progress: icon.play, on_hold: icon.pause, completed: icon.check };

// =====================================================================
//  State
// =====================================================================
const state = {
  me: null, profiles: [], departments: [], teams: [], tasks: [], notifications: [], invitations: [], remarks: [], platforms: [], reminders: [], remindersReady: false, todos: [], notes: [], personalError: '',
  settings: null,  // admin switches (migration 016); null until the database has them
  filters: {},     // each task page keeps its own filters, search and sorting
  get filter() { return this.filters[taskPage()] ||= { status: 'active', priority: 'all', platform: 'all', sort: 'due', q: '' }; },
  kpiSort: { key: 'score', dir: -1 },
};
const TASK_PAGE = /^#\/(tasks|assigned|all|waiting)$/;
const taskPage = () => TASK_PAGE.test(location.hash) ? location.hash : '#/tasks';
const isPhone = () => matchMedia('(max-width: 860px)').matches;
let store;
let unsubscribe = null;
const app = () => $('#app');

// Changes show at once and are saved in the background (see saves.js).
const saves = createSaves(state);
const stamp = () => new Date().toISOString();
function createTask(payload) {
  const row = { description: '', status: 'not_started', priority: 'medium', due_date: null, links: [], ...payload, id: newId(), created_by: state.me.id, created_at: stamp(), updated_at: stamp(),
    completed_at: payload.status === 'completed' ? stamp() : null };
  return { row, saved: saves.add('tasks', row, () => store.createTask({ ...payload, id: row.id }), { top: true, after: payload.parent_id }) };
}
function saveTask(id, patch) {
  const t = byId(state.tasks, id);
  // The day shown for this repeat is not in the database yet (see onRepeatDay): the next one is counted from it.
  if (t?.due_moved && patch.status === 'completed' && !('due_date' in patch) && canEditTask(t)) patch = { ...patch, due_date: t.due_date };
  return saves.patch('tasks', id, 'status' in patch && patch.status !== t?.status
    ? { ...patch, completed_at: patch.status === 'completed' ? stamp() : null } : patch, async () => onRepeatDay(await store.updateTask(id, patch)));
}
const removeTask = (id) => saves.remove('tasks', id, () => store.deleteTask(id));
const saveTodo = (id, patch) => saves.patch('todos', id, 'done' in patch ? { ...patch, done_at: patch.done ? stamp() : null } : patch, () => store.updateTodo(id, patch));
function createTodo(title, position, taskId = null, listId = null) {
  const row = { id: newId(), user_id: state.me.id, title, position, task_id: taskId, list_id: listId, done: false, done_at: null, created_at: stamp(), ...(state.todos.some((t) => 'pending' in t) ? { pending: false, pending_note: '' } : {}) };
  return { row, saved: saves.add('todos', row, () => store.addTodo(title, position, taskId, listId, row.id), { after: taskId }) };
}
const removeTodo = (id) => saves.remove('todos', id, () => store.deleteTodo(id));
async function loadTasks() { const since = performance.now(); state.tasks = saves.merge('tasks', await store.listTasks(), since).map(onRepeatDay); }
window.addEventListener('beforeunload', (e) => { if (saves.busy()) e.preventDefault(); });

const byId = (list, id) => list.find((x) => x.id === id);
// Remembers something worked out from a list until rows are added, removed or loaded again.
const fromList = (get, make) => {
  let list, n, out;
  return () => { const l = get(); if (l !== list || l.length !== n) { list = l; n = l.length; out = make(l); } return out; };
};
const profileMap = fromList(() => state.profiles, (l) => new Map(l.map((p) => [p.id, p])));
const person = (id) => profileMap().get(id) || { id, full_name: 'Unknown', email: '' };
const deptName = (id) => byId(state.departments, id)?.name || 'No department';
const teamName = (id) => byId(state.teams, id)?.name || 'No team';
// "Role · Team · Department", leaving out whatever is not set.
const orgLine = (p, ...lead) => [...lead, byId(state.teams, p.team_id)?.name, byId(state.departments, p.department_id)?.name].filter(Boolean).join(' · ');
const platformOf = (id) => (id ? byId(state.platforms, id) : null);
// Options for a department's platform picker: active ones, plus the task's current one even if removed.
const platformsFor = (deptId, keepId = null) => state.platforms
  .filter((p) => deptId && p.department_id === deptId && (!p.archived || p.id === keepId))
  .sort((a, b) => a.name.localeCompare(b.name));
const canManagePlatforms = (deptId) => isAdmin() || (state.me?.role === 'manager' && state.me.department_id === deptId);
const isManager = () => ['manager', 'admin'].includes(state.me?.role);
const isAdmin = () => state.me?.role === 'admin';
// Admin switches (Settings page). Missing values fall back to these defaults.
const SETTING_DEFAULTS = { bulk_import: { enabled: true, who: 'managers' }, list_view: { enabled: true }, meetings: { enabled: true, who: 'everyone' } };
const setting = (k) => ({ ...SETTING_DEFAULTS[k], ...((state.settings || []).find((x) => x.key === k)?.value || {}) });
const listViewOn = () => setting('list_view').enabled !== false;
const canBulkImport = () => {
  const s = setting('bulk_import');
  if (s.enabled === false) return false;
  return s.who === 'everyone' || (s.who === 'admins' ? isAdmin() : isManager());
};
// ---------- Branding (Settings → Branding, migration 018) ----------
// App name, app icon and favicon chosen by an admin. Cached in this browser so the
// first paint (and the sign-in page) already shows them.
// The number after ?v= makes browsers and installed copies of the app fetch the icons again. Raise it here,
// in index.html and in manifest.webmanifest whenever a file in icons/ changes.
const ICON_V = '?v=68';
const DEFAULT_ICON = 'icons/icon.svg' + ICON_V;
const DEFAULT_FAVICONS = [...document.querySelectorAll('link[rel~="icon"]')].map((l) => l.cloneNode());
let brandValue = (() => { try { return JSON.parse(localStorage.getItem('taskflow-brand') || '{}') || {}; } catch { return {}; } })();
const appName = () => String(brandValue.name || '').trim() || CONFIG.APP_NAME;
const appIcon = () => brandValue.icon || DEFAULT_ICON;
const customIcon = () => !!brandValue.icon;
// The app icon: an admin's own image, or the built-in checklist. Its lines take the text colour around it, so they
// are dark on light and white on dark. icons/icon.svg is the same drawing on a white tile; icons/favicon.svg is a
// simpler one for the browser tab, which follows the browser's own light or dark theme.
const MARK = '<g fill="none" stroke-linecap="round" stroke-linejoin="round" stroke-width="10.5"><g stroke="currentColor"><path stroke-linecap="butt" d="M141 202.5H43A21.5 21.5 0 0 1 21.5 181V43A21.5 21.5 0 0 1 43 21.5H181A21.5 21.5 0 0 1 202.5 43V141"/><path d="M53 64l11 10.5L91 53M53 112l11 10.5L91 101M53 160l11 10.5L91 149M123 64h48M123 112h48M123 160h16"/></g><g stroke="#7fbde7"><circle cx="187" cy="187" r="48.5"/><path d="M165 186l17 17 26-27"/></g></g>';
const brandImg = (cls, size) => customIcon()
  ? `<img class="${cls} custom" data-brand-icon="${cls}|${size}" src="${esc(appIcon())}" alt="" width="${size}" height="${size}">`
  : `<svg class="${cls} builtin" data-brand-icon="${cls}|${size}" width="${size}" height="${size}" viewBox="14 14 228 228" aria-hidden="true">${MARK}</svg>`;
let manifestUrl = null;
function setBranding(v) {
  brandValue = v && typeof v === 'object' ? v : {};
  try {
    if (Object.keys(brandValue).length) localStorage.setItem('taskflow-brand', JSON.stringify(brandValue));
    else localStorage.removeItem('taskflow-brand');
  } catch {}
  applyBranding();
}
function applyBranding() {
  const name = appName(), fav = brandValue.favicon || brandValue.icon;
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = name; });
  document.querySelectorAll('[data-brand-icon]').forEach((el) => { const [cls, size] = el.dataset.brandIcon.split('|'); el.outerHTML = brandImg(cls, Number(size)); });
  if (state.me && $('.main')) updateCounts(); else document.title = name;
  document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', name);
  // Favicon: the custom one, else the app icon, else the built-in ones.
  document.querySelectorAll('link[rel~="icon"]').forEach((l) => l.parentNode.removeChild(l));
  const links = fav ? [Object.assign(document.createElement('link'), { rel: 'icon', href: fav })] : DEFAULT_FAVICONS.map((l) => l.cloneNode());
  links.forEach((l) => document.head.appendChild(l));
  const touch = document.querySelector('link[rel="apple-touch-icon"]');
  if (touch) touch.href = brandValue.icon || 'icons/apple-touch-icon.png' + ICON_V;
  // Home-screen name and icon (phones that already installed the app keep the old one until it is added again).
  const man = document.querySelector('link[rel="manifest"]');
  if (man) {
    if (manifestUrl) { URL.revokeObjectURL(manifestUrl); manifestUrl = null; }
    if (brandValue.name || brandValue.icon) {
      const base = new URL('./', location.href).href;
      const type = (brandValue.icon || '').match(/^data:([^;]+)/)?.[1] || 'image/png';
      const json = {
        name, short_name: name.slice(0, 12), description: 'Team task management with live updates and KPI profiles.',
        start_url: base, scope: base, display: 'standalone', background_color: '#1c1c22', theme_color: '#1c1c22',
        icons: brandValue.icon ? [{ src: brandValue.icon, sizes: '512x512', type, purpose: 'any' }]
          : [192, 512].map((n) => ({ src: new URL(`icons/icon-${n}.png${ICON_V}`, base).href, sizes: `${n}x${n}`, type: 'image/png' })),
      };
      manifestUrl = URL.createObjectURL(new Blob([JSON.stringify(json)], { type: 'application/manifest+json' }));
      man.href = manifestUrl;
    } else man.href = 'manifest.webmanifest?v=68';
  }
}
// Read an image file, fit it into a transparent square and return a small data URL.
async function imageToDataUrl(file, size, maxChars) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Choose an image file (PNG, JPG, SVG or WebP).');
  if (file.size > 10 * 1024 * 1024) throw new Error('That image is larger than 10 MB. Choose a smaller one.');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not read that image. Try a PNG or JPG.')); i.src = url; });
    const w = img.naturalWidth || size, h = img.naturalHeight || size;
    const c = document.createElement('canvas'); c.width = c.height = size;
    const ctx = c.getContext('2d'); ctx.imageSmoothingQuality = 'high';
    const k = Math.min(size / w, size / h);
    ctx.drawImage(img, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
    let out = c.toDataURL('image/png');
    if (out.length > maxChars) { const webp = c.toDataURL('image/webp', 0.9); if (webp.startsWith('data:image/webp') && webp.length < out.length) out = webp; }
    if (out.length > maxChars) {
      const j = document.createElement('canvas'); j.width = j.height = size;
      const jc = j.getContext('2d'); jc.fillStyle = '#fff'; jc.fillRect(0, 0, size, size); jc.drawImage(c, 0, 0);
      out = j.toDataURL('image/jpeg', 0.85);
    }
    if (out.length > maxChars) throw new Error('That image is too detailed to use as an icon. Try a simpler logo.');
    return out;
  } finally { URL.revokeObjectURL(url); }
}
const canEditTask = (t) => t.created_by === state.me.id || isAdmin() || canPlan(projectOf(t.project_id));
// Meetings (migration 017): the creator tags people; each of them sees it in their list
// and can add remarks, but only the creator can change it or mark it complete.
const isMeeting = (t) => t?.task_type === 'meeting';
const meetingsReady = () => store.mode === 'demo' || (state.settings || []).some((x) => x.key === 'meetings') || state.tasks.some((t) => 'task_type' in t);
const canCreateMeeting = () => {
  if (!meetingsReady()) return false;
  const s = setting('meetings');
  if (s.enabled === false) return false;
  return s.who === 'admins' ? isAdmin() : s.who === 'managers' ? isManager() : true;
};
const attendeesOf = (t) => (t.attendees || []).map(person).filter((p) => p.full_name !== 'Unknown');
const isAttendee = (t) => (t.attendees || []).includes(state.me.id);
function avatarStack(list, max = 4) {
  const more = list.length - max;
  return `<span class="av-stack" title="${esc(list.map((p) => p.id === state.me.id ? 'You' : p.full_name).join(', '))}">${list.slice(0, max).map((p) => avatar(p, 'sm')).join('')}${more > 0 ? `<span class="avatar sm av-more">+${more}</span>` : ''}</span>`;
}
const namesLine = (list) => list.map((p) => p.id === state.me.id ? 'You' : p.full_name.split(' ')[0]).join(', ');

// =====================================================================
//  Toasts & dialogs
// =====================================================================
function toast(title, body = '', tone = 'blue', ic = icon.info, { action = '', onAction = null, ms = 0 } = {}) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.innerHTML = `<div class="ic tone-${tone}">${ic(18)}</div><div style="flex:1"><b>${esc(title)}</b>${body ? `<span class="muted small">${esc(body)}</span>` : ''}</div>${action ? `<button class="btn sm toast-act">${esc(action)}</button>` : ''}`;
  $('#toasts').appendChild(el);
  el.querySelector('.toast-act')?.addEventListener('click', () => { el.remove(); onAction?.(); });
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, ms || (action ? 6500 : 4200));
}
const fail = (e) => {
  if (e?.quiet) return;
  const m = e?.message || String(e);
  if (/permission denied for function/i.test(m)) return toast('Database permissions need a repair', 'Ask your admin to run supabase/migrations/014_fix_function_permissions.sql in Supabase.', 'red', icon.info);
  toast('Something went wrong', m, 'red', icon.info);
};

function openSheet(html, onMount) {
  closeSheet(true);
  const ov = document.createElement('div');
  ov.className = 'overlay';
  ov.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">${html}</div>`;
  ov.addEventListener('mousedown', (e) => { if (e.target === ov) closeSheet(); });
  document.body.appendChild(ov);
  $$('[data-close]', ov).forEach((b) => b.addEventListener('click', () => closeSheet()));
  onMount?.(ov);
  // Forms start in their first field; a sheet for reading doesn't open the phone keyboard.
  setTimeout(() => ($('form', ov) ? $('input:not([type=hidden]), textarea, select', ov) : $('[data-close]', ov))?.focus({ preventScroll: true }), 60);
  return ov;
}
function closeSheet(instant = false) {
  const ov = $('.overlay');
  if (!ov) return;
  // A sheet can ask to act when it is dismissed (outside click, Esc, X), e.g. the new-task form saves itself.
  const onDismiss = ov._onDismiss; ov._onDismiss = null;
  if (instant) return ov.remove();
  onDismiss?.();
  ov.classList.add('closing');
  setTimeout(() => ov.remove(), 200);
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSheet();
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && state.me) { e.preventDefault(); focusSearch(); }
});
// Small floating menu. items: [{ label, ic, tone, active, danger, onClick } | { group }]. On phones it opens as a bottom sheet.
function openMenu(anchor, items, { title = '', search = false, minWidth = 0, compact = false } = {}) {
  closeMenu();
  const m = document.createElement('div');
  m.className = `fmenu ${compact ? 'compact' : ''}`; m.setAttribute('role', 'menu');
  m.innerHTML = `${title ? `<div class="fmenu-title">${esc(title)}</div>` : ''}
    ${search ? `<div class="fmenu-search">${icon.search(15)}<input type="search" placeholder="Search" aria-label="Search options" autocomplete="off"></div>` : ''}
    <div class="fmenu-list">${items.map((it, i) => it.group != null ? `<div class="fmenu-group">${esc(it.group)}</div>` : `<button type="button" role="menuitemradio" aria-checked="${!!it.active}" class="fmenu-item ${it.tone ? 'tone-txt-' + it.tone : ''} ${it.active ? 'on' : ''} ${it.danger ? 'danger' : ''} ${it.muted ? 'muted-item' : ''}" data-i="${i}" ${it.disabled ? 'disabled' : ''}>
      ${it.ic !== false ? `<span class="fm-ic">${it.ic ? it.ic(17) : ''}</span>` : ''}<span class="fm-label">${esc(it.label)}${it.hint ? `<small>${esc(it.hint)}</small>` : ''}</span>${it.active ? `<span class="fm-tick">${icon.check(16)}</span>` : ''}</button>`).join('')}
    <div class="fmenu-none hidden">No matches</div></div>`;
  const back = document.createElement('div'); back.className = 'fmenu-back';
  document.body.append(back, m);
  const phone = matchMedia('(max-width: 640px)').matches;
  if (!phone) {
    if (minWidth) m.style.minWidth = Math.min(minWidth, innerWidth - 16) + 'px';
    const r = anchor.getBoundingClientRect(); const w = m.offsetWidth, h = m.offsetHeight;
    let left = Math.min(r.left, innerWidth - w - 8), top = r.bottom + 6;
    if (top + h > innerHeight - 8) top = Math.max(8, r.top - h - 6);
    m.style.left = Math.max(8, left) + 'px'; m.style.top = top + 'px';
  } else m.classList.add('sheet-mode');
  const close = () => closeMenu();
  back.addEventListener('click', close);
  $$('.fmenu-item', m).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); const it = items[Number(b.dataset.i)]; close(); it.onClick?.(); }));
  const q = $('.fmenu-search input', m);
  q?.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase(); let any = false;
    $$('.fmenu-item', m).forEach((b) => { const hit = !t || items[Number(b.dataset.i)].label.toLowerCase().includes(t); b.hidden = !hit; any ||= hit; });
    $$('.fmenu-group', m).forEach((g) => { g.hidden = !!t; });
    $('.fmenu-none', m).classList.toggle('hidden', any);
  });
  q?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $$('.fmenu-item', m).find((b) => !b.hidden && !b.disabled)?.click(); } });
  const onKey = (e) => {
    const btns = $$('.fmenu-item', m).filter((b) => !b.hidden && !b.disabled); const i = btns.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); close(); anchor.focus?.(); }
    else if (e.key === 'Tab') { close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); btns[(i + 1) % btns.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (i <= 0 && q) q.focus(); else btns[(i - 1 + btns.length) % btns.length]?.focus(); }
    else if (e.key === 'Home' && document.activeElement !== q) { e.preventDefault(); btns[0]?.focus(); }
    else if (e.key === 'End' && document.activeElement !== q) { e.preventDefault(); btns[btns.length - 1]?.focus(); }
    else if (!q && e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey) {
      // type a letter to jump to the next option starting with it
      clearTimeout(openMenu.tt); openMenu.typed = (openMenu.typed || '') + e.key.toLowerCase(); openMenu.tt = setTimeout(() => { openMenu.typed = ''; }, 700);
      const k = openMenu.typed; const order = k.length > 1 ? [...btns.slice(Math.max(i, 0)), ...btns.slice(0, Math.max(i, 0))] : [...btns.slice(i + 1), ...btns.slice(0, i + 1)];
      order.find((b) => b.textContent.trim().toLowerCase().startsWith(k))?.focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  closeMenu.cleanup = () => { document.removeEventListener('keydown', onKey, true); m.remove(); back.remove(); };
  const first = $('.fmenu-item.on', m) || $('.fmenu-item:not([disabled])', m);
  if (q && !phone) q.focus({ preventScroll: true }); else first?.focus({ preventScroll: true });
  first?.scrollIntoView({ block: 'nearest' });
}

// ---------- one calendar for picking a day or a range ----------
const monthName = (d) => d.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
const dayMon = (iso, year = false) => dayOf(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
// "4 to 10 Jan", "28 Dec to 3 Jan"
function spanLabel(a, b) {
  if (!a) return ''; if (!b || a === b) return fmtDate(a);
  return a.slice(0, 7) === b.slice(0, 7) ? `${dayOf(a).getDate()} to ${fmtDate(b)}` : `${fmtDate(a)} to ${fmtDate(b)}`;
}
const daysBetween = (a, b) => Math.round((dayOf(b) - dayOf(a)) / 864e5) + 1;
function monthGrid(month, from, to) {
  const start = mondayOf(month), last = new Date(month.getFullYear(), month.getMonth() + 1, 0), n = Math.ceil(daysBetween(isoOf(start), isoOf(last)) / 7) * 7, today = localToday();
  return `<div class="mg">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => `<span>${w}</span>`).join('')}
    ${Array.from({ length: n }, (_, i) => addDays(start, i)).map((d) => { const iso = isoOf(d), end = to || from;
      return `<button type="button" data-d="${iso}" aria-label="${esc(dayMon(iso, true))}" class="${d.getMonth() === month.getMonth() ? '' : 'out'} ${iso === today ? 'now' : ''} ${from && iso >= from && iso <= end ? 'in' : ''} ${iso === from ? 'a' : ''} ${iso === end && from ? 'b' : ''}" ${iso === from || iso === end ? 'aria-pressed="true"' : ''}>${d.getDate()}</button>`; }).join('')}</div>`;
}
// range: click the first day, then the last. onDone gets (from, to); clear: also offer "No date".
function openDatePop(anchor, { from = '', to = '', range = false, clear = false, onDone }) {
  closeMenu();
  const m = document.createElement('div'); m.className = 'fmenu date-pop'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-label', range ? 'Pick dates' : 'Pick a date');
  const back = document.createElement('div'); back.className = 'fmenu-back';
  let month = dayOf(from || localToday()); month.setDate(1);
  let picking = false;
  const finish = (a, b) => { closeMenu(); anchor.focus?.(); onDone(a, b); };
  const draw = () => {
    m.innerHTML = `<div class="dp-head"><button type="button" class="icon-btn" data-mv="-1" aria-label="Previous month">${icon.chevL(18)}</button><b>${esc(monthName(month))}</b><button type="button" class="icon-btn" data-mv="1" aria-label="Next month">${icon.chevR(18)}</button></div>
      ${monthGrid(month, from, to)}
      ${range ? `<div class="dp-foot"><span>${from ? `<b>${esc(spanLabel(from, to))}</b>${to ? `, ${daysBetween(from, to)} day${from === to ? '' : 's'}` : ''}` : 'Click the first day, then the last'}</span>${clear && from ? '<button type="button" class="btn ghost" data-none>No date</button>' : ''}<button type="button" class="btn primary" data-ok ${from ? '' : 'disabled'}>Done</button></div>`
        : `<div class="dp-foot"><button type="button" class="btn ghost" data-today>Today</button>${clear && from ? '<button type="button" class="btn ghost" data-none>No date</button>' : ''}</div>`}`;
  };
  m.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mv) { month = new Date(month.getFullYear(), month.getMonth() + +b.dataset.mv, 1); draw(); $(`[data-mv="${b.dataset.mv}"]`, m).focus(); }
    else if (b.dataset.d) {
      const d = b.dataset.d;
      if (!range) return finish(d, d);
      if (picking && d >= from) { to = d; picking = false; } else { from = d; to = ''; picking = true; }
      draw(); $(`[data-d="${d}"]`, m)?.focus();
    } else if ('ok' in b.dataset) finish(from, to || from);
    else if ('today' in b.dataset) finish(localToday(), localToday());
    else if ('none' in b.dataset) finish('', '');
  });
  draw(); document.body.append(back, m);
  if (!matchMedia('(max-width: 640px)').matches) {
    const r = anchor.getBoundingClientRect(), w = m.offsetWidth, h = Math.max(m.offsetHeight, range ? 372 : 350);
    m.style.left = Math.max(8, Math.min(r.left, innerWidth - w - 8)) + 'px';
    m.style.top = Math.max(8, r.bottom + 6 + h > innerHeight - 8 ? r.top - h - 6 : r.bottom + 6) + 'px';
  } else m.classList.add('sheet-mode');
  back.addEventListener('click', closeMenu);
  const onKey = (e) => {
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); closeMenu(); anchor.focus?.(); return; }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key], cur = document.activeElement?.dataset?.d;
    if (!step || !cur || !m.contains(document.activeElement)) return;
    e.preventDefault(); const d = addDays(dayOf(cur), step), iso = isoOf(d);
    if (d.getMonth() !== month.getMonth()) { month = new Date(d.getFullYear(), d.getMonth(), 1); draw(); }
    $(`[data-d="${iso}"]`, m)?.focus();
  };
  document.addEventListener('keydown', onKey, true);
  closeMenu.cleanup = () => { document.removeEventListener('keydown', onKey, true); m.remove(); back.remove(); };
  ($(`[data-d="${from || localToday()}"]`, m) || $('[data-d]', m)).focus({ preventScroll: true });
}
// Turns a hidden <input> holding YYYY-MM-DD into a button that opens the calendar. Setting .value in code updates the button.
const INPUT_VALUE = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
function mountDateInput(input, { placeholder = 'Pick a date' } = {}) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'input date-btn'; input.after(b);
  const show = () => { const v = INPUT_VALUE.get.call(input); b.classList.toggle('placeholder', !v);
    b.innerHTML = `${icon.cal(17)}<span>${v ? esc(`${dayOf(v).toLocaleDateString('en-IN', { weekday: 'short' })}, ${fmtDate(v)}`) : esc(placeholder)}</span>${icon.chev(16)}`; b.setAttribute('aria-label', `Date: ${v ? fmtDate(v) : 'none'}`); };
  Object.defineProperty(input, 'value', { configurable: true, get() { return INPUT_VALUE.get.call(this); }, set(v) { INPUT_VALUE.set.call(this, v); show(); } });
  b.addEventListener('click', () => openDatePop(b, { from: input.value, clear: true, onDone: (v) => { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); } }));
  show();
}

// The same for a first and a last day: the input keeps the last one, get/set the first.
function mountSpanInput(input, get, set) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'input date-btn'; input.after(b);
  const show = () => { const v = input.value, a = get() || v; b.classList.toggle('placeholder', !v); b.innerHTML = `${icon.cal(17)}<span>${v ? esc(spanLabel(a, v)) : 'Pick the dates'}</span>${icon.chev(16)}`; };
  b.addEventListener('click', () => openDatePop(b, { from: get() || input.value, to: input.value, range: true, onDone: (a, z) => { set(a); input.value = z; show(); input.dispatchEvent(new Event('change', { bubbles: true })); } }));
  show();
}

// ---------- Every <select class="select"> becomes a styled menu ----------
// The real <select> stays in the page (hidden), so the code that reads .value
// and listens for 'change' keeps working; the button just drives it.
const SEL_VALUE = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const SEL_INDEX = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
const selLabel = (sel) => sel.getAttribute('aria-label') || (sel.id && document.querySelector(`label[for="${CSS.escape(sel.id)}"]`)?.textContent.trim()) || 'Choose';
function enhanceSelect(sel) {
  if (sel.dataset.enh || sel.multiple) return;
  sel.dataset.enh = '1';
  const btn = document.createElement('button');
  btn.type = 'button'; btn.setAttribute('aria-haspopup', 'menu');
  sel.after(btn);
  sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  const sync = () => {
    const o = sel.options[sel.selectedIndex];
    btn.className = [...sel.classList].filter((c) => c !== 'xsel-native').join(' ') + ' xsel' + (!o || o.value === '' ? ' placeholder' : '');
    if (!sel.classList.contains('xsel-native')) sel.classList.add('xsel-native');
    btn.disabled = sel.disabled;
    const html = `<span class="xsel-v">${esc(o?.textContent.trim() || '')}</span><span class="xsel-chev">${icon.chev(16)}</span>`; if (btn.innerHTML !== html) btn.innerHTML = html;
    btn.setAttribute('aria-label', `${selLabel(sel)}: ${o?.textContent.trim() || 'none'}`);
    if (sel.title) btn.title = sel.title;
  };
  Object.defineProperty(sel, 'value', { configurable: true, get() { return SEL_VALUE.get.call(this); }, set(v) { SEL_VALUE.set.call(this, v); sync(); } });
  Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return SEL_INDEX.get.call(this); }, set(v) { SEL_INDEX.set.call(this, v); sync(); } });
  sel.addEventListener('change', sync);
  new MutationObserver(sync).observe(sel, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'class', 'selected'] });
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const items = [];
    const add = (o) => items.push({ label: o.textContent.trim(), active: o.selected, disabled: o.disabled, ic: false, muted: o.value === '',
      onClick: () => { if (o.selected) return; SEL_VALUE.set.call(sel, o.value); sync(); sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); btn.focus(); } });
    [...sel.children].forEach((c) => { if (c.tagName === 'OPTGROUP') { items.push({ group: c.label }); [...c.children].forEach(add); } else if (!c.hidden) add(c); });
    openMenu(btn, items, { title: matchMedia('(max-width: 640px)').matches ? selLabel(sel) : '', search: sel.options.length > 8, minWidth: btn.offsetWidth, compact: true });
  });
  btn.addEventListener('keydown', (e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); btn.click(); } });
  sync();
}
// Multi-line boxes grow with their text (up to about half the screen, then scroll).
function autoGrow(ta) {
  if (!ta.isConnected) return;
  ta.style.height = 'auto';
  const max = Math.max(160, innerHeight * 0.5);
  ta.style.height = Math.min(ta.scrollHeight + 2, max) + 'px';
  ta.style.overflowY = ta.scrollHeight + 2 > max ? 'auto' : 'hidden';
}
document.addEventListener('input', (e) => { if (e.target.matches?.('textarea.textarea')) autoGrow(e.target); });
const growAll = (root) => { const list = root.matches?.('textarea.textarea') ? [root] : [...(root.querySelectorAll?.('textarea.textarea') || [])]; if (list.length) requestAnimationFrame(() => list.forEach(autoGrow)); };
const enhanceSelects = (root) => { growAll(root); if (root.matches?.('select.select')) enhanceSelect(root); root.querySelectorAll?.('select.select').forEach(enhanceSelect); };
new MutationObserver((muts) => muts.forEach((mu) => mu.addedNodes.forEach((n) => { if (n.nodeType === 1) enhanceSelects(n); })))
  .observe(document.body, { childList: true, subtree: true });
// A <label for="..."> pointing at an enhanced select focuses its button.
document.addEventListener('click', (e) => {
  const l = e.target.closest('label[for]'); if (!l) return;
  const sel = document.getElementById(l.htmlFor);
  if (sel?.classList.contains('xsel-native')) { e.preventDefault(); sel.nextElementSibling?.focus(); }
});
function closeMenu() { closeMenu.cleanup?.(); closeMenu.cleanup = null; }
window.addEventListener('resize', () => closeMenu());
document.addEventListener('scroll', (e) => { if (!matchMedia('(max-width: 640px)').matches && !e.target.closest?.('.fmenu')) closeMenu(); }, true);

// A proper "Are you sure?" dialog. Resolves true when confirmed.
function confirmDialog({ title, body = '', confirm = 'Delete', tone = 'danger' } = {}) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'confirm-ov';
    ov.innerHTML = `<div class="confirm-box" role="alertdialog" aria-modal="true" aria-labelledby="cf-title">
      <div class="confirm-ic tone-${tone === 'danger' ? 'red' : 'blue'}">${tone === 'danger' ? icon.trash(22) : icon.info(22)}</div>
      <h3 id="cf-title">${esc(title)}</h3>${body ? `<p>${esc(body)}</p>` : ''}
      <div class="confirm-actions"><button class="btn" data-no>Cancel</button><button class="btn ${tone === 'danger' ? 'danger solid' : 'primary'}" data-yes>${esc(confirm)}</button></div></div>`;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); ov.classList.add('closing'); setTimeout(() => ov.remove(), 150); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); done(false); } };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(false); });
    $('[data-no]', ov).addEventListener('click', () => done(false));
    $('[data-yes]', ov).addEventListener('click', () => done(true));
    document.body.appendChild(ov);
    setTimeout(() => $('[data-yes]', ov).focus(), 30);
  });
}
// Like confirmDialog but with a text box. Resolves the text, or null when cancelled.
function promptDialog({ title, body = '', placeholder = '', value = '', confirm = 'Save', single = false } = {}) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'confirm-ov';
    ov.innerHTML = `<div class="confirm-box" role="dialog" aria-modal="true" aria-labelledby="pd-title" style="text-align:left">
      <h3 id="pd-title" style="margin-top:0">${esc(title)}</h3>${body ? `<p>${esc(body)}</p>` : ''}
      ${single ? `<input class="input" id="pd-text" maxlength="60" placeholder="${esc(placeholder)}" value="${esc(value)}" aria-labelledby="pd-title">` : `<textarea class="textarea" id="pd-text" maxlength="1000" rows="3" placeholder="${esc(placeholder)}" aria-labelledby="pd-title">${esc(value)}</textarea>`}
      <div class="confirm-actions" style="margin-top:14px"><button class="btn" data-no>Cancel</button><button class="btn primary" data-yes>${esc(confirm)}</button></div></div>`;
    const done = (v) => { document.removeEventListener('keydown', onKey, true); ov.classList.add('closing'); setTimeout(() => ov.remove(), 150); resolve(v); };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); done(null); }
      if (e.key === 'Enter' && (single || e.metaKey || e.ctrlKey)) { e.preventDefault(); done($('#pd-text', ov).value.trim()); }
    };
    document.addEventListener('keydown', onKey, true);
    ov.addEventListener('mousedown', (e) => { if (e.target === ov) done(null); });
    $('[data-no]', ov).addEventListener('click', () => done(null));
    $('[data-yes]', ov).addEventListener('click', () => done($('#pd-text', ov).value.trim()));
    document.body.appendChild(ov);
    setTimeout(() => { const x = $('#pd-text', ov); x.focus(); if (single) x.select(); }, 30);
  });
}
const sheetHead = (title) => `<div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon.x()}</button></div>`;

// =====================================================================
//  Theme
// =====================================================================
function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme;
  try { t ? localStorage.setItem('taskflow-theme', t) : localStorage.removeItem('taskflow-theme'); } catch {}
  paintTitleBar();
}
try { const t = localStorage.getItem('taskflow-theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
const isDark = () => document.documentElement.dataset.theme === 'dark';
// The window's title bar (and the phone's status bar) matches the frame: --side in styles.css.
function paintTitleBar() { document.querySelector('meta[name="theme-color"]')?.setAttribute('content', isDark() ? '#27272d' : '#1c1c22'); }
paintTitleBar();

// =====================================================================
//  Auth screens
// =====================================================================
function renderAuth(mode = 'signin') {
  const demo = store.mode === 'demo';
  const titles = {
    signin: ['Welcome back', 'Sign in to see your tasks.'],
    activate: ['Activate your account', 'Use the email your manager or admin added.'],
    reset: ['Forgot your password?', 'Your admin can set a temporary password for you in People & Teams. Or get a reset link by email.'],
  };
  app().innerHTML = `
  <main class="auth"><div class="auth-card">
      ${brandImg('auth-logo', 56)}
      <div><h1>${titles[mode][0]}</h1><p>${titles[mode][1]}</p></div>
      <form id="auth-form" novalidate>
        ${mode === 'activate' ? `<div class="field"><label for="f-name">Full name</label><input class="input" id="f-name" autocomplete="name" placeholder="Your name"></div>` : ''}
        <div class="field"><label for="f-email">Email</label><input class="input" id="f-email" type="email" autocomplete="email" placeholder="name@company.com" required></div>
        ${mode !== 'reset' ? `<div class="field"><label for="f-pass">Password</label><input class="input" id="f-pass" type="password" autocomplete="${mode === 'signin' ? 'current-password' : 'new-password'}" placeholder="${mode === 'signin' ? 'Your password' : 'At least 6 characters'}" required></div>` : ''}
        <div class="error" id="auth-error" role="alert"></div>
        <button class="btn primary block" type="submit">${mode === 'signin' ? 'Sign in' : mode === 'activate' ? 'Create account' : 'Email me a reset link'}</button>
      </form>
      <div class="auth-links">${mode === 'signin' ? `<a href="#" data-mode="activate">Activate your account</a><a href="#" data-mode="reset">Forgot password?</a>` : `<a href="#" data-mode="signin">Back to sign in</a>`}</div>
      <p class="auth-note"><span data-brand-name>${esc(appName())}</span> is a private team workspace. Only people added by the team's admin can sign in, using the login made for this app. Never enter your Google, bank or other passwords here.</p>
      ${demo && mode === 'signin' ? `<div class="demo-box"><p>Demo: data stays in this browser. Pick an account (password demo123).</p><div class="opts">${store.demoAccounts.map((a) => `<button type="button" class="opt" data-demo="${esc(a.email)}">${esc(a.label)}</button>`).join('')}</div></div>` : ''}
  </div></main>`;

  $$('[data-mode]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); renderAuth(a.dataset.mode); }));
  $$('[data-demo]').forEach((b) => b.addEventListener('click', async () => {
    try { await store.signIn(b.dataset.demo, 'demo123'); await boot(); } catch (e) { $('#auth-error').textContent = e.message; }
  }));
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', e.target);
    const err = $('#auth-error');
    const email = $('#f-email').value.trim();
    const pass = $('#f-pass')?.value || '';
    err.textContent = '';
    if (!email) { err.textContent = 'Enter your email.'; return; }
    btn.disabled = true;
    try {
      if (mode === 'signin') { await store.signIn(email, pass); await boot(); }
      else if (mode === 'activate') {
        if (pass.length < 6) throw new Error('Password should be at least 6 characters.');
        const r = await store.activate(email, pass, $('#f-name').value.trim());
        if (r.needsConfirmation) {
          renderAuth('signin');
          toast('Check your inbox', 'Confirm your email, then sign in.', 'green', icon.check);
        } else await boot();
      } else {
        await store.resetPassword(email);
        toast('Reset link sent', 'Check your inbox.', 'green', icon.check);
        renderAuth('signin');
      }
    } catch (ex) {
      err.textContent = /Database error saving new user/i.test(ex.message)
        ? 'This email has not been invited. Ask your admin or manager to add you first.' : friendlyAuthError(ex);
    } finally { btn.disabled = false; }
  });
}

// Password field with a show/hide eye.
function pwInput(id, value = '', shown = false) {
  return `<span class="pw-wrap"><input class="input" id="${id}" type="${shown ? 'text' : 'password'}" value="${esc(value)}" autocomplete="new-password" spellcheck="false"><button type="button" class="pw-eye" data-eye="${id}" aria-label="Show or hide password" title="Show or hide">${icon.eye(16)}</button></span>`;
}
function bindPwInput(root) {
  $$('[data-eye]', root).forEach((b) => b.addEventListener('click', () => { const i = $('#' + b.dataset.eye, root); i.type = i.type === 'password' ? 'text' : 'password'; i.focus(); }));
}
// Change your own password. forced = signed in with a temporary password from an admin.
function openChangePassword(forced = false) {
  openSheet(`${sheetHead(forced ? 'Choose your own password' : 'Change password')}
    <form id="cp-form" novalidate><div class="sheet-body">
      ${forced ? `<div class="notice">${icon.info(18)}<div>You signed in with a temporary password from your admin. Choose a password only you know.</div></div>` : ''}
      <div class="field"><label for="cp-new">New password</label>${pwInput('cp-new')}<span class="small muted">At least 8 characters.</span></div>
      <div class="field"><label for="cp-again">Type it again</label>${pwInput('cp-again')}</div>
      <div class="error" id="cp-err"></div>
    </div><div class="sheet-foot">
      <button type="button" class="btn" data-close>${forced ? 'Later' : 'Cancel'}</button>
      <button class="btn primary" type="submit">Save password</button></div></form>`, (ov) => {
    bindPwInput(ov);
    setTimeout(() => $('#cp-new', ov)?.focus(), 50);
    $('#cp-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const a = $('#cp-new', ov).value, b = $('#cp-again', ov).value, err = $('#cp-err', ov);
      if (a.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
      if (a !== b) { err.textContent = 'The two passwords don\'t match.'; return; }
      const btn = $('button[type=submit]', ov); btn.disabled = true;
      try {
        await store.updatePassword(a);
        if (state.me.must_change_password) { try { await store.updateProfile(state.me.id, { must_change_password: false }); state.me.must_change_password = false; } catch {} }
        closeSheet(); toast('Password changed', 'Use your new password next time you sign in.', 'green', icon.check);
      } catch (ex) { err.textContent = friendlyAuthError(ex); btn.disabled = false; }
    });
  });
}

function renderSetPassword() {
  openSheet(`${sheetHead('Set a new password')}
    <form id="pw-form"><div class="sheet-body">
      <div class="field"><label>New password</label><input class="input" id="pw" type="password" autocomplete="new-password" minlength="6" required></div>
    </div><div class="sheet-foot"><button class="btn primary" type="submit">Save password</button></div></form>`, (ov) => {
    $('#pw-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await store.updatePassword($('#pw', ov).value); closeSheet(); toast('Password updated', '', 'green', icon.check); } catch (ex) { fail(ex); }
    });
  });
}

// =====================================================================
//  Data loading
// =====================================================================
async function loadAll() {
  const since = performance.now();
  let personalError = '';
  const [profiles, departments, teams, tasks, notifications, remarks, platforms, settings, projects, todos, reminders] = await Promise.all([
    store.listProfiles(), store.listDepartments(), store.listTeams(), store.listTasks(), store.listNotifications(),
    store.listRemarks().catch(() => []), store.listPlatforms().catch(() => []),
    store.listSettings().catch(() => null), store.listProjects().catch(() => null),
    store.listTodos().catch((e) => { personalError = e.message; return []; }), store.listReminders().catch(() => []),
  ]);
  Object.assign(state, { profiles, departments, teams, notifications, platforms, settings, projects, reminders, personalError,
    tasks: saves.merge('tasks', tasks, since).map(onRepeatDay), remarks: saves.merge('remarks', remarks, since), todos: saves.merge('todos', todos, since) });
  if (state.settings) setBranding(state.settings.find((x) => x.key === 'branding')?.value || {});
  // listReminders returns [] both when empty and before migration 009; tasks.due_time tells us which.
  state.remindersReady = store.mode === 'demo' || state.tasks.some((t) => 'due_time' in t) || state.reminders.length > 0;
  state.me = byId(profiles, state.me.id) || state.me;
}
let refreshTimer, refreshAll = false, refreshNo = 0;
function scheduleRefresh(what = 'tasks') {
  clearTimeout(refreshTimer);
  refreshAll ||= what === 'directory';
  refreshTimer = setTimeout(async () => {
    const all = refreshAll, no = ++refreshNo, since = performance.now(); refreshAll = false;
    try {
      if (all) await loadAll();
      else {
        const [tasks, remarks, reminders, projects] = await Promise.all([store.listTasks(), store.listRemarks().catch(() => null), store.listReminders().catch(() => null), projectsReady() ? store.listProjects().catch(() => null) : null]);
        if (no !== refreshNo) return;   // a newer refresh has started
        state.tasks = saves.merge('tasks', tasks, since).map(onRepeatDay);
        if (remarks) state.remarks = saves.merge('remarks', remarks, since);
        if (reminders) state.reminders = reminders;
        if (projects) state.projects = projects;
      }
      // Don't redraw under an open menu, calendar or dragged bar, or while someone is typing: wait until that is over.
      const show = () => {
        if ($('.overlay')) updateCounts();
        else if ($('.fmenu, .pl-bar.dragging') || typingInPage()) { updateCounts(); refreshTimer = setTimeout(show, 400); }
        else if (!all && /^#\/(notes|settings)/.test(location.hash)) updateCounts();   // no tasks on these pages
        else if (!all && ONLY_TASKS.test(location.hash) && drawnAs === drawing()) updateCounts();   // already on screen
        else route();
      };
      show();
    } catch (e) { console.warn(e); }
  }, 250);
}
const typingInPage = () => { const el = document.activeElement; return !!el?.closest('#view') && (el.isContentEditable || (el.matches('input:not([type=checkbox], [type=radio]), textarea') && !!el.value)); };
// What the task pages were last drawn from. When a refresh brings nothing new (often just my own change
// coming back), the page is left alone. The minute is part of it, because times and "overdue" move on.
const ONLY_TASKS = /^#\/(tasks|assigned|all|waiting|calendar|repeating)$/;
const UNSEEN = new Set(['updated_at', 'created_at', 'started_at', 'repeat_spawned']);
let drawnAs = '';
function drawing() {
  const flat = (row) => Object.keys(row).filter((k) => !UNSEEN.has(k)).sort().map((k) => {
    const v = row[k];
    if (v == null || v === false || v === '' || v === 'task' || (Array.isArray(v) && !v.length)) return '';
    return k + ':' + (k === 'completed_at' ? v.slice(0, 10) : typeof v === 'object' ? JSON.stringify(v) : v) + '|';
  }).join('');
  return [location.hash, Math.floor(Date.now() / 60e3), ...[state.tasks, state.remarks, state.reminders, state.projects || []].map((l) => l.map(flat).join('\n'))].join('\n\n');
}

async function boot() {
  try {
    const id = await store.getSessionUserId();
    if (!id) return renderAuth();
    const me = await store.getProfile(id);
    if (!me) { await store.signOut(); renderAuth(); return toast('No profile found', 'Ask your admin to add you.', 'red'); }
    if (!me.active) { await store.signOut(); renderAuth(); return toast('Account deactivated', 'Contact your admin.', 'red'); }
    state.me = me;
    await loadAll();
    renderShell();
    unsubscribe?.();
    unsubscribe = store.subscribe(me.id, onRealtime);
    startReminderLoop();
    if (!location.hash || location.hash === '#') location.hash = '#/tasks'; else route();
    if (me.must_change_password) setTimeout(() => openChangePassword(true), 400);
  } catch (e) {
    console.error(e);
    renderAuth();
    fail(e);
  }
}

function onRealtime(msg) {
  if (msg.kind === 'notification') {
    const n = msg.record;
    if (state.notifications.some((x) => x.id === n.id)) return;
    state.notifications.unshift(n);
    const { tone, title, ic } = noteStyle(n.type);
    toast(title, n.message, tone, ic);
    chime(tone);
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
      try { new Notification(title, { body: n.message, tag: n.id }); } catch {}
    }
    updateCounts();
    if (location.hash === '#/notifications') renderNotificationsPage();
    scheduleRefresh('tasks');
  } else if (msg.kind === 'directory') scheduleRefresh('directory');
  else scheduleRefresh('tasks');
}

// =====================================================================
//  Shell
// =====================================================================
function navItems() {
  const items = [
    { hash: '#/notifications', label: 'Notifications', ic: icon.bell, count: () => state.notifications.filter((n) => !n.read).length, alert: true },
    { hash: '#/tasks', label: 'My Tasks', ic: icon.check, count: () => shownNow(myTaskList()).filter((t) => t.status !== 'completed').length },
    { hash: '#/waiting', label: 'Waiting on Me', ic: icon.at, count: () => waitingOnMe().length },
    { hash: '#/calendar', label: 'Calendar', ic: icon.cal },
    { hash: '#/repeating', label: 'Repeating', ic: icon.repeat },
  ];
  const personal = [{ section: 'Personal' },
    { hash: '#/todo', label: 'To-do', ic: icon.list, count: () => state.todos.filter((t) => !t.done && !t.pending).length },
    { hash: '#/notes', label: 'Notes', ic: icon.note }];
  if (isManager()) items.push({ hash: '#/assigned', label: 'Assigned by Me', ic: icon.send, count: () => shownNow(assignedByMe()).filter((t) => t.status !== 'completed').length });
  if (isAdmin()) items.push({ hash: '#/all', label: 'All Tasks', ic: icon.stack });
  if (projectsReady()) items.push({ hash: '#/projects', label: 'Projects', ic: icon.plan });
  items.push(...personal);
  items.push({ section: 'Performance' });
  if (isManager()) items.push({ hash: '#/team-kpi', label: 'Team Performance', ic: icon.chart });
  else items.push({ hash: '#/kpi', label: 'My Performance', ic: icon.chart });
  items.push({ hash: '#/reports', label: 'Reports', ic: icon.report });
  if (isManager()) { items.push({ section: 'Organisation' }); items.push({ hash: '#/people', label: 'People & Teams', ic: icon.team }); items.push({ hash: '#/platforms', label: 'Platforms', ic: icon.tag }); }
  if (isAdmin()) items.push({ hash: '#/settings', label: 'Settings', ic: icon.gear });
  return items;
}
const remarkMap = fromList(() => state.remarks, (l) => { const m = new Map(); l.forEach((r) => { if (m.has(r.task_id)) m.get(r.task_id).push(r); else m.set(r.task_id, [r]); }); return m; });
const remarksFor = (taskId) => remarkMap().get(taskId) || [];
const openBlockers = (taskId) => remarksFor(taskId).filter((r) => r.kind === 'blocker' && !r.resolved_at);
const waitingOnMe = () => state.tasks.filter((t) => t.status !== 'completed' && openBlockers(t.id).some((r) => r.tagged.includes(state.me.id)));
// A repeating task waits off the task pages until the day it's due (overdue ones stay).
// The Calendar still shows it on its date.
const isUpcomingRepeat = (t) => !!t.repeat && t.status !== 'completed' && !!t.due_date && t.due_date > localToday();
const dueNow = (ts) => ts.filter((t) => !isUpcomingRepeat(t));
// What the task pages show. The menu counts and the "Your week" card use it too, so the numbers always agree.
const shownNow = (ts) => state.showUpcomingRepeats ? ts : dueNow(ts);
const myTasks = () => state.tasks.filter((t) => (t.assigned_to === state.me.id || isAttendee(t)) && !hasSubs(t));
// Project tasks of mine that are split into sub-tasks. My Tasks lists them too, with status and dates
// worked out from the sub-tasks. They stay out of KPI and Reports (the sub-tasks are counted there).
const myHeadings = () => state.tasks.filter((t) => t.assigned_to === state.me.id && hasSubs(t)).map(headingView);
const myTaskList = () => [...myTasks(), ...myHeadings()];
const assignedByMe = () => state.tasks.filter((t) => t.created_by === state.me.id && t.assigned_to !== state.me.id && !hasSubs(t));

const MOBILE_MAIN = ['#/tasks', '#/todo', '#/calendar', '#/notifications'];
const shortLabel = (l) => l.replace('Assigned by Me', 'Assigned').replace('My Performance', 'KPI').replace('Team Performance', 'KPI').replace('People & Teams', 'People').replace('Waiting on Me', 'Waiting').replace('Notifications', 'Alerts');
const navOn = (nav, h) => h === nav || h.startsWith(nav + '/') || (h.startsWith('#/kpi/') && nav === '#/team-kpi') || (h.startsWith('#/settings/') && nav === '#/settings')
  || (h.startsWith('#/departments/') && nav === '#/people') || (h.startsWith('#/projects/') && nav === '#/projects');
function renderShell() {
  const me = state.me;
  const items = navItems();
  app().innerHTML = `
  <div class="shell">
    <aside class="sidebar">
      <div class="brand">${brandImg('mark', 32)}<span data-brand-name>${esc(appName())}</span></div>
      <label class="side-search">${icon.search(16)}<input type="search" id="search" data-search placeholder="Search tasks" value="${esc(state.filter.q)}" aria-label="Search tasks"></label>
      <nav class="side-nav" aria-label="Main">
      ${items.map((it) => it.section ? `<div class="nav-label">${esc(it.section)}</div>`
        : `<button class="nav-item" data-nav="${it.hash}">${it.ic(17)}<span>${esc(it.label)}</span>${it.count ? `<span class="count ${it.alert ? 'alert' : ''}" data-count="${it.hash}"></span>` : ''}</button>`).join('')}
      </nav>
      <div class="spacer"></div>
      <div class="week-card" id="week-card"></div>
      <div class="me-row">
        <button type="button" class="me-card" id="me-card" title="Your profile">${avatar(me)}<span class="who"><b>${esc(me.full_name)}</b><span>${esc([roleLabel(me.role), store.mode === 'demo' ? 'demo' : byId(state.teams, me.team_id)?.name].filter(Boolean).join(', '))}</span></span></button>
        <button class="icon-btn logout-btn" id="logout-btn" aria-label="Log out" title="Log out">${icon.out(17)}</button>
      </div>
    </aside>
    <main class="main">
      <label class="side-search m-search">${icon.search(16)}<input type="search" data-search placeholder="Search tasks" value="${esc(state.filter.q)}" aria-label="Search tasks"></label>
      <div id="view"></div>
    </main>
    <nav class="mobile-tabs" aria-label="Main">
      ${MOBILE_MAIN.map((h) => items.find((it) => it.hash === h)).filter(Boolean).map((it) => `<button data-nav="${it.hash}">${it.ic(20)}<span>${esc(shortLabel(it.label))}</span>${it.alert ? `<i class="tab-badge" data-count="${it.hash}"></i>` : ''}</button>`).join('')}
      <button id="tab-more" aria-haspopup="menu">${icon.dots(20)}<span>More</span></button>
    </nav>
  </div>`;

  $$('[data-nav]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.nav; }));
  $('#tab-more').addEventListener('click', (e) => {
    const rest = navItems().filter((it) => !it.section && !MOBILE_MAIN.includes(it.hash));
    const h = location.hash || '#/tasks';
    openMenu(e.currentTarget, [...rest.map((it) => ({ label: it.label, ic: it.ic, active: navOn(it.hash, h),
      hint: it.count && it.count() ? `${it.count()} open` : '', onClick: () => { location.hash = it.hash; } })), { group: '' },
      { label: 'Your profile', ic: icon.user, onClick: openProfileSheet },
      { label: isDark() ? 'Light mode' : 'Dark mode', ic: isDark() ? icon.sun : icon.moon, onClick: toggleTheme },
      { label: isMuted() ? 'Turn sounds on' : 'Mute sounds', ic: isMuted() ? icon.sound : icon.muted, onClick: toggleSound },
      { label: 'Log out', ic: icon.out, onClick: signOut }], { title: 'More' });
  });
  $('#me-card').addEventListener('click', openProfileSheet);
  $('#logout-btn').addEventListener('click', signOut);
  $$('[data-search]').forEach((inp) => inp.addEventListener('input', () => {
    if (!TASK_PAGE.test(location.hash)) { state.filters['#/tasks'] = { ...state.filter, q: inp.value }; location.hash = '#/tasks'; return; }
    state.filter.q = inp.value;
    $$('[data-search]').forEach((x) => { if (x !== inp) x.value = inp.value; });
    renderTaskView();
  }));
  updateCounts();
}
function focusSearch() {
  if (isPhone()) { $('.main')?.classList.add('searching'); $('.m-search input')?.focus(); } else $('#search')?.focus();
}
function toggleTheme() {
  applyTheme(isDark() ? 'light' : 'dark');
  $$('[data-theme-btn]').forEach((b) => { b.innerHTML = isDark() ? icon.sun() : icon.moon(); });
}
function toggleSound() {
  const muted = !isMuted(); setMuted(muted);
  $$('[data-sound-btn]').forEach((b) => { b.outerHTML = soundBtn(); });
  if (!muted) chime('blue', { force: true });
  toast(muted ? 'Sounds muted' : 'Sounds on', muted ? 'Notifications will arrive silently.' : 'You will hear a chime for new notifications.', 'gray', muted ? icon.muted : icon.sound);
}
const soundBtn = () => `<button type="button" class="icon-btn" data-sound-btn aria-pressed="${!isMuted()}" aria-label="${isMuted() ? 'Turn notification sound on' : 'Mute notification sound'}" title="${isMuted() ? 'Sound off' : 'Sound on'}">${isMuted() ? icon.muted() : icon.sound()}</button>`;
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-theme-btn]')) toggleTheme();
  else if (e.target.closest('[data-sound-btn]')) toggleSound();
  else if (e.target.closest('[data-new-task]')) openTaskEditor();
  else if (e.target.closest('[data-m-search]')) {
    const on = !$('.main').classList.contains('searching');
    $('.main').classList.toggle('searching', on);
    if (on) $('.m-search input').focus();
  }
});
matchMedia('(max-width: 860px)').addEventListener('change', () => { if (state.me && $('.main') && !$('.overlay')) route(); });

// ---------- every page: a header with its icon, title and buttons, then the body ----------
// tabs: [{ id, label, ic, on }]; tools sit on the right of the tab line.
const newTaskBtn = () => `<button type="button" class="btn primary" data-new-task aria-label="New Task">${icon.plus(16)}<span>New Task</span></button>`;
function pageHead({ ic, tone = 'gray', title, sub = '', chips = '', right = '', primary = '', tabs = null, tools = '', back = null }) {
  return `<header class="ph">
    ${back ? `<a class="ph-back" href="${esc(back.href)}">${icon.chevL(16)}${esc(back.label)}</a>` : ''}
    <div class="ph-top">
      <span class="ph-brand">${brandImg('mark', 34)}</span>
      <span class="ph-ic tone-${tone}">${ic(22)}</span>
      <div class="ph-t"><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
      <div class="ph-right">${chips}${right}<button type="button" class="icon-btn" data-theme-btn aria-label="Switch theme" title="Switch theme">${isDark() ? icon.sun() : icon.moon()}</button>${soundBtn()}${primary}</div>
    </div>
    ${tabs || tools ? `<div class="ph-line">${tabs ? `<div class="tabs" role="tablist" aria-label="Layout">${tabs.map((t) => `<button type="button" role="tab" aria-selected="${!!t.on}" class="${t.on ? 'active' : ''}" data-mode="${t.id}">${t.ic ? t.ic(16) : ''}<span>${esc(t.label)}</span></button>`).join('')}</div>` : ''}<div class="ph-tools">${tools}</div></div>` : ''}
  </header>`;
}
const pageHTML = (head, body, cls = '') => `<section class="content ${cls}">${pageHead(head)}<div class="pb">${body}</div></section>`;

function updateCounts() {
  navItems().forEach((it) => {
    if (it.count) { const n = it.count(); $$(`[data-count="${it.hash}"]`).forEach((el) => { el.textContent = n > 99 ? '99+' : n || ''; }); }
  });
  const unread = state.notifications.filter((n) => !n.read).length;
  document.title = (unread ? `(${unread}) ` : '') + appName();
  renderWeekCard();
}
// "Your week": what I finished since Monday and what is still due by Sunday (late tasks included).
function renderWeekCard() {
  const el = $('#week-card'); if (!el) return;
  const mon = isoOf(mondayOf(new Date())), sun = isoOf(addDays(mondayOf(new Date()), 6));
  const mine = shownNow(myTaskList());
  const done = mine.filter((t) => t.status === 'completed' && t.completed_at && localDay(t.completed_at) >= mon).length;
  const due = mine.filter((t) => t.status !== 'completed' && t.due_date && t.due_date <= sun).length;
  const all = done + due, n = Math.min(all, 12), on = all ? Math.round((done / all) * n) : 0;
  el.innerHTML = `<b>Your week</b><span>${all ? `${done} finished, ${due} still due by Sunday` : 'Nothing due by Sunday'}</span>
    ${n ? `<div class="week-segs" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? 'on' : ''}"></i>`).join('')}</div>` : ''}`;
}
async function markAllRead() {
  const ids = state.notifications.filter((n) => !n.read).map((n) => n.id);
  if (!ids.length) return;
  state.notifications.forEach((n) => { n.read = true; });
  updateCounts();
  try { await store.markNotificationsRead(ids); } catch (e) { console.warn(e); }
}
let noteFilter = 'unread';
// Remove notifications (only your own; the database enforces it).
async function removeNotifications(ids) {
  if (!ids.length) return;
  const keep = state.notifications;
  state.notifications = keep.filter((n) => !ids.includes(n.id));
  updateCounts(); refreshNotifViews();
  try { await store.deleteNotifications(ids); }
  catch (e) { state.notifications = keep; updateCounts(); refreshNotifViews(); fail(e); }
}
function refreshNotifViews() { if (location.hash === '#/notifications') renderNotificationsPage(); }
async function clearNotifications(which) {
  const ids = state.notifications.filter((n) => which === 'all' || n.read).map((n) => n.id);
  if (!ids.length) return;
  if (which === 'all' && !await confirmDialog({ title: 'Clear all notifications?', body: `${ids.length} notification${ids.length === 1 ? '' : 's'} will be removed. This can't be undone.`, confirm: 'Clear all' })) return;
  await removeNotifications(ids);
  toast(which === 'all' ? 'Notifications cleared' : 'Read notifications cleared', '', 'gray', icon.check);
}
function renderNotificationsPage() {
  const all = state.notifications, unread = all.filter((n) => !n.read);
  if (noteFilter === 'unread' && !unread.length && all.length) noteFilter = 'all';
  const list = noteFilter === 'unread' ? unread : all;
  const canAsk = 'Notification' in window && Notification.permission === 'default', muted = isMuted();
  const today = localToday(), yest = isoOf(addDays(dayOf(today), -1));
  const dayName = (d) => d === today ? 'Today' : d === yest ? 'Yesterday' : dayOf(d).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' });
  const days = new Map(); list.forEach((n) => { const d = localDay(n.created_at); days.has(d) ? days.get(d).push(n) : days.set(d, [n]); });
  const row = (n) => {
    const { tone, title, ic } = noteStyle(n.type), d = localDay(n.created_at);
    return `<div class="nrow " role="button" tabindex="0" data-n="${esc(n.id)}" data-task="${esc(n.task_id || '')}">
      <span class="sq tone-${tone}">${ic(17)}</span><span class="nr-body"><b>${esc(title)}</b><span>${esc(n.message)}</span></span>
      <time title="${esc(fmtDateTime(n.created_at))}">${esc(d === today ? timeAgo(n.created_at) : fmtWhen(n.created_at).split(', ').pop())}</time>
      <i class="un ${n.read ? '' : 'on'}" ${n.read ? '' : 'title="Unread"'}></i>
      <button type="button" class="icon-btn" data-ndel="${esc(n.id)}" aria-label="Remove notification" title="Remove">${icon.x(16)}</button></div>`;
  };
  const seg = (id, l, n) => `<button type="button" class="${noteFilter === id ? 'active' : ''}" data-nf="${id}">${l} ${n}</button>`;
  $('#view').innerHTML = pageHTML({ ic: icon.bell, tone: 'orange', title: 'Notifications', sub: 'Everything that needs your attention, newest first.' }, `<div class="n-page">
    <div class="bar"><div class="segmented">${seg('unread', 'Unread', unread.length)}${seg('all', 'All', all.length)}</div><span class="grow"></span>
      ${unread.length ? `<button type="button" class="btn" id="n-readall">${icon.checkmark(16)}Mark all as read</button>` : ''}
      ${all.some((n) => n.read) ? `<button type="button" class="btn" id="n-clearread">${icon.trash(16)}Clear read</button>` : ''}</div>
    ${canAsk || muted ? `<div class="notice">${icon.bell(18)}<div class="grow">${canAsk ? 'Turn on desktop alerts to see these while you work in another tab.' : 'Notification sound is off.'}</div>
      ${canAsk ? `<button type="button" class="btn sm" id="n-desk">Turn on alerts</button>` : ''}${muted ? `<button type="button" class="btn sm" id="n-sound">Turn sound on</button>` : ''}</div>` : ''}
    ${list.length ? [...days].map(([d, l]) => `<section class="nday"><h2>${esc(dayName(d))}</h2><div class="ncard">${l.map(row).join('')}</div></section>`).join('')
      : `<div class="empty"><div class="art">${icon.bell(26)}</div><h3>You're all caught up</h3><p>New notifications will show up here.</p></div>`}</div>`);
  $$('[data-nf]').forEach((b) => b.addEventListener('click', () => { noteFilter = b.dataset.nf; renderNotificationsPage(); }));
  $('#n-readall')?.addEventListener('click', async () => { await markAllRead(); renderNotificationsPage(); });
  $('#n-clearread')?.addEventListener('click', () => clearNotifications('read'));
  $$('[data-ndel]').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); removeNotifications([b.dataset.ndel]); }));
  $('#n-desk')?.addEventListener('click', async () => { await Notification.requestPermission(); renderNotificationsPage(); });
  $('#n-sound')?.addEventListener('click', () => { setMuted(false); chime('blue', { force: true }); renderShell(); route(); });
  $$('.nrow').forEach((r) => {
    r.addEventListener('keydown', (e) => { if (e.target !== r) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); r.click(); } else if (e.key === 'Delete') removeNotifications([r.dataset.n]); });
    r.addEventListener('click', () => {
      const n = byId(state.notifications, r.dataset.n);
      if (n && !n.read) { n.read = true; updateCounts(); store.markNotificationsRead([n.id]).catch(() => {}); }
      const t = byId(state.tasks, r.dataset.task);
      if (t) openTask(t); else if (r.dataset.task) toast('Task no longer available');
      renderNotificationsPage();
    });
  });
}

// =====================================================================
//  Router
// =====================================================================
function route() {
  if (!state.me) return;
  const h = location.hash || '#/tasks';
  $$('[data-nav]').forEach((b) => { const on = navOn(b.dataset.nav, h); b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $('#tab-more')?.classList.toggle('active', !MOBILE_MAIN.includes(h));
  if (h !== route.last) { filterOpen = false; repeatTab = ''; $('.main')?.classList.remove('searching'); window.scrollTo(0, 0); route.last = h; }
  $$('[data-search]').forEach((i) => { i.value = state.filter.q; });
  closeMenu();
  if (/^#\/(tasks|assigned|all|waiting)$/.test(h)) {
    if ((h === '#/assigned' && !isManager()) || (h === '#/all' && !isAdmin())) { location.hash = '#/tasks'; return; }
    renderTaskView();
  } else if (h === '#/kpi') { if (isManager()) { location.hash = '#/team-kpi'; return; } renderKpi(state.me.id); }
  else if (h.startsWith('#/kpi/')) renderKpi(decodeURIComponent(h.slice(6)));
  else if (h === '#/team-kpi' && isManager()) renderTeamKpi();
  else if (h === '#/team-kpi/workload' && isManager()) renderWorkload();
  else if (h === '#/todo') renderTodos();
  else if (h === '#/reports') renderReports();
  else if (h === '#/calendar') renderCalendar();
  else if (h === '#/repeating') renderRepeating();
  else if (h === '#/projects' && projectsReady()) renderProjects();
  else if (h.startsWith('#/projects/') && projectsReady()) renderProject(decodeURIComponent(h.slice(11)));
  else if (h === '#/notifications') renderNotificationsPage();
  else if (h === '#/notes') renderNotes();
  else if (h === '#/people' && isManager()) renderPeople();
  else if (h.startsWith('#/departments/') && isAdmin()) renderDepartment(decodeURIComponent(h.slice(14)));
  else if (h === '#/platforms' && isManager()) renderPlatforms();
  else if (/^#\/settings(\/[a-z-]+)?$/.test(h) && isAdmin()) renderSettings(h.slice(11));
  else location.hash = '#/tasks';
  updateCounts();
  drawnAs = ONLY_TASKS.test(h) ? drawing() : '';
}
window.addEventListener('hashchange', route);

// =====================================================================
//  Task views
// =====================================================================
function viewTasks() {
  return shownNow(pageTasks());
}
function pageTasks() {
  const h = location.hash;
  if (h === '#/assigned') return assignedByMe();
  if (h === '#/all') return state.tasks.filter((t) => !hasSubs(t));
  if (h === '#/waiting') return waitingOnMe();
  return myTaskList();
}

// Each task page remembers its own layout on this device.
const VIEW_DEFAULT = { '#/tasks': 'board', '#/assigned': 'people', '#/all': 'list', '#/waiting': 'cards' };
let repeatTab = '';    // the task page showing its Repeating tab; leaving the page goes back to its usual layout
function getViewMode(h = taskPage()) {
  if (repeatTab === h) return 'repeat';
  const def = isPhone() && h !== '#/assigned' && h !== '#/waiting' ? 'board' : VIEW_DEFAULT[h];
  let v = null; try { v = localStorage.getItem('taskflow-view:' + h); } catch {}
  if (!['board', 'cards', 'people', 'list'].includes(v)) v = def;
  return v === 'list' && !listViewOn() ? 'cards' : v;
}
function setViewMode(v, h = taskPage()) { repeatTab = v === 'repeat' ? h : ''; if (!repeatTab) try { localStorage.setItem('taskflow-view:' + h, v); } catch {} }
const canChangeStatus = (t) => !t.subs && (t.assigned_to === state.me.id || canEditTask(t));

const DONE_STEP = 50;  // finished tasks added at a time to the Completed column
let doneList = { page: '' };   // how far the Completed list is loaded and scrolled, kept when the page redraws
let filterOpen = false;
let phoneCol = '';     // the status shown on a phone
let openPersonId = ''; // the person spread out in the People layout
const TASK_PAGES = {
  '#/tasks': { title: 'My Tasks', sub: 'Everything assigned to you, plus meetings you were added to.', ic: icon.check, tone: 'orange' },
  '#/assigned': { title: 'Assigned by Me', sub: 'Tasks you gave to others. You are notified the moment one is completed.', ic: icon.send, tone: 'blue' },
  '#/all': { title: 'All Tasks', sub: 'Every task in the organisation. Only admins see this page.', ic: icon.stack, tone: 'purple' },
  '#/waiting': { title: 'Waiting on Me', sub: 'Someone is blocked on these and tagged you. Reply, or resolve the blocker so they can carry on.', ic: icon.at, tone: 'red' },
};
const SORTS = [['due', 'Due date'], ['priority', 'Priority'], ['recent', 'Newest first'], ['person', 'Person']];
const chipStat = (tone, ic, label, value) => `<div class="stat-chip"><span class="sq tone-${tone}">${ic(16)}</span><div><span>${esc(label)}</span><b>${esc(value)}</b></div></div>`;
const nTasks = (n) => `${n} task${n === 1 ? '' : 's'}`;

function renderTaskView() {
  const h = taskPage();
  const pg = TASK_PAGES[h];
  const f = state.filter;
  const phone = isPhone();
  const mode = getViewMode(h);
  const base = mode === 'repeat' ? pageTasks().filter(isRepeating) : viewTasks();
  const upcomingN = pageTasks().filter(isUpcomingRepeat).length;
  const q = f.q.trim().toLowerCase();
  const searched = q ? base.filter((t) => [t.title, t.description, person(t.assigned_to).full_name, person(t.created_by).full_name, platformOf(t.platform_id)?.name, projectOf(t.project_id)?.name, isMeeting(t) ? 'meeting ' + attendeesOf(t).map((p) => p.full_name).join(' ') : '']
    .some((s) => (s || '').toLowerCase().includes(q))) : base;
  // Platform filter: list platforms used by these tasks plus the active ones of my department.
  const platIds = new Set(base.map((t) => t.platform_id).filter(Boolean));
  state.platforms.forEach((pl) => { if (!pl.archived && pl.department_id === state.me.department_id) platIds.add(pl.id); });
  const platChoices = [...platIds].map(platformOf).filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name) || deptName(a.department_id).localeCompare(deptName(b.department_id)));
  const multiDept = new Set(platChoices.map((pl) => pl.department_id)).size > 1;
  if (f.platform !== 'all' && f.platform !== 'none' && !platIds.has(f.platform)) f.platform = 'all';
  let pool = f.priority === 'all' ? searched : searched.filter((t) => t.priority === f.priority);
  if (f.platform === 'none') pool = pool.filter((t) => !t.platform_id);
  else if (f.platform !== 'all') pool = pool.filter((t) => t.platform_id === f.platform);
  const counts = { active: pool.filter((t) => t.status !== 'completed').length, all: pool.length };
  STATUSES.forEach((s) => { counts[s.id] = pool.filter((t) => t.status === s.id).length; });
  // The person column of the list: who gave me the task on My Tasks, who it went to elsewhere.
  const whoKey = h === '#/tasks' ? 'created_by' : 'assigned_to';
  const whoLabel = whoKey === 'created_by' ? 'Assigned by' : 'Assigned to';
  const sorter = (a, b) => {
    if (f.sort === 'person') return personSortName(a, whoKey).localeCompare(personSortName(b, whoKey), 'en', { sensitivity: 'base' })
      || (a.due_date || '9999').localeCompare(b.due_date || '9999') || prioRank[a.priority] - prioRank[b.priority];
    if (f.sort === 'priority') return prioRank[a.priority] - prioRank[b.priority] || (a.due_date || '9').localeCompare(b.due_date || '9');
    if (f.sort === 'recent') return b.created_at.localeCompare(a.created_at);
    return (a.due_date || '9999').localeCompare(b.due_date || '9999') || prioRank[a.priority] - prioRank[b.priority];
  };
  pool = [...pool].sort(sorter);
  const list = mode === 'repeat' ? pool : pool.filter((t) => f.status === 'all' || (f.status === 'active' ? t.status !== 'completed' : t.status === f.status));
  const segLabel = { active: 'Active', all: 'All statuses', ...Object.fromEntries(STATUSES.map((x) => [x.id, x.label])) };
  state.exportList = { tasks: mode === 'board' ? pool : list, title: pg.title, filters: [
    mode === 'repeat' ? 'Repeating' : mode === 'board' ? 'All statuses' : segLabel[f.status],
    f.priority !== 'all' ? prioOf(f.priority).label + ' priority' : '',
    f.platform === 'none' ? 'No platform' : f.platform !== 'all' ? 'Platform: ' + (platformOf(f.platform)?.name || '') : '',
    q ? `Search: "${f.q.trim()}"` : '',
    { due: 'Sorted by due date', priority: 'Sorted by priority', recent: 'Newest first', person: `Sorted by ${whoLabel.toLowerCase()}` }[f.sort] || ''].filter(Boolean) };

  const cardOpts = { status: phone };
  const inCol = (id) => {
    const col = pool.filter((t) => t.status === id);
    return id === 'completed' ? col.sort((a, b) => (b.completed_at || '').localeCompare(a.completed_at || '')) : col;
  };
  // Completed grows without end, so its list scrolls inside the column, above the weekly graph, and loads
  // more on the way down. "Show all" opens the column to its full length instead.
  if (doneList.page !== h) doneList = { page: h, n: DONE_STEP, top: 0, ids: null };
  const doneBody = (all) => {
    const limit = state.doneLimit || doneList.n, rest = all.length - limit;
    const w = weeksDone(all), max = Math.max(1, ...w.map((x) => x.n));
    // The cards and the graph move in once per visit, not on every redraw; a task finished just now drops in on top.
    const fresh = !doneList.ids, was = doneList.ids;
    const landed = was && all[0] && !was.has(all[0].id) && Date.now() - new Date(all[0].completed_at) < 10000;
    doneList.ids = new Set(all.map((t) => t.id));
    if (landed) doneList.top = 0;
    return `<div class="done-list ${fresh ? 'is-fresh' : landed ? 'has-new' : ''}" data-done-list>${all.slice(0, limit).map(doneCard).join('')}</div>
      ${state.doneLimit && rest > 0 ? `<button type="button" class="btn" data-done-more>Show ${Math.min(rest, DONE_STEP)} more</button>` : ''}
      <div class="fin-card ${fresh ? 'is-fresh' : ''}"><span>Finished last week</span><b>${nTasks(w[6].n)}</b>
        <div class="fin-bars">${w.map((x, i) => `<i class="${i === 6 ? 'on' : ''}" style="height:${Math.max(4, Math.round(46 * x.n / max))}px" title="Week of ${esc(fmtDate(x.from))}: ${nTasks(x.n)}"></i>`).join('')}</div>
        <div class="fin-x"><span>${esc(fmtDate(w[0].from))}</span><span>This week</span></div></div>`;
  };
  const showAll = (n) => n ? `<button type="button" class="col-btn" data-done-all>${state.doneLimit ? 'Show less' : 'Show all'}</button>` : '';
  const column = (s) => {
    const col = inCol(s.id), done = s.id === 'completed';
    return `<section class="column tone-${s.tone} ${done && col.length ? `is-done ${state.doneLimit ? 'is-all' : ''}` : ''}" data-col="${s.id}"><div class="col-in">
      <div class="col-head"><span class="col-ic">${statusIcon[s.id](15)}</span><h2>${s.label}</h2><b>${col.length}</b><span class="grow"></span>
        ${done ? showAll(col.length) : `<button type="button" class="icon-btn" data-add-in="${s.id}" aria-label="Add a task to ${s.label}" title="Add a task">${icon.plus(16)}</button>`}</div>
      <div class="col-body">${done ? (col.length ? doneBody(col) : `<div class="col-empty">Nothing finished yet</div>`) : col.map((t) => taskCard(t, cardOpts)).join('') || `<div class="col-empty">No tasks here</div>`}</div>
    </div></section>`;
  };
  let board;
  if (phone) {
    if (!phoneCol) phoneCol = counts.in_progress ? 'in_progress' : 'not_started';
    board = `<div class="ph-stats" role="tablist" aria-label="Status">${STATUSES.map((s) => `<button type="button" role="tab" aria-selected="${phoneCol === s.id}" class="tone-${s.tone} ${phoneCol === s.id ? 'on' : ''}" data-pcol="${s.id}"><b>${counts[s.id]}</b><span>${s.label}</span></button>`).join('')}</div>${column(statusOf(phoneCol))}`;
  } else board = `<div class="board">${STATUSES.map(column).join('')}</div>`;

  const cardOf = (t) => h === '#/waiting' ? waitingCard(t) : taskCard(t, cardOpts);
  const body = mode === 'repeat' ? (list.length || filtersActive() || q ? list.length ? repeatTable(list) : emptyState(h) : noRepeats())
    : mode === 'board' ? (pool.length ? board : emptyState(h))
    : !list.length ? emptyState(h)
    : mode === 'people' ? peopleView(list, pool, whoKey, cardOpts)
    : mode === 'list' ? taskTable(list, whoKey, f.sort)
    : `<div class="card-grid ${h === '#/waiting' ? 'is-wide' : ''}">${list.map(cardOf).join('')}</div>`;

  const today = localToday(), open = viewTasks().filter((t) => t.status !== 'completed');
  const nToday = open.filter((t) => t.due_date === today && dueInfo(t).state !== 'overdue').length, nOver = open.filter((t) => dueInfo(t)?.state === 'overdue').length;
  const modes = [{ id: 'board', label: 'Board', ic: icon.board }, { id: 'cards', label: 'Cards', ic: icon.grid }, { id: 'people', label: 'People', ic: icon.people }, ...(listViewOn() ? [{ id: 'list', label: 'List', ic: icon.rows }] : []), ...(h !== '#/waiting' ? [{ id: 'repeat', label: 'Repeating', ic: icon.repeat }] : [])].map((m) => ({ ...m, on: m.id === mode }));
  const nFilters = (f.priority !== 'all') + (f.platform !== 'all');
  const opt = (key, v, label) => `<button type="button" class="opt ${f[key] === v ? 'on' : ''}" aria-pressed="${f[key] === v}" data-fset="${key}" data-v="${esc(v)}">${esc(label)}</button>`;
  const panel = filterOpen ? `<div class="fpanel" role="dialog" aria-label="Filter">
      ${phone ? `<b>Layout</b><div class="opts">${modes.map((m) => `<button type="button" class="opt ${m.on ? 'on' : ''}" aria-pressed="${m.on}" data-mode="${m.id}">${m.label}</button>`).join('')}</div>
        <b>Sort by</b><div class="opts">${SORTS.map(([v, l]) => opt('sort', v, l)).join('')}</div>` : ''}
      <b>Priority</b><div class="opts">${opt('priority', 'all', 'All')}${PRIORITIES.map((p) => opt('priority', p.id, p.label)).join('')}</div>
      ${platChoices.length ? `<b>Platform</b><div class="opts">${opt('platform', 'all', 'All')}${platChoices.map((pl) => opt('platform', pl.id, `${pl.name}${multiDept ? `, ${deptName(pl.department_id)}` : ''}${pl.archived ? ' (removed)' : ''}`)).join('')}${opt('platform', 'none', 'No platform')}</div>` : ''}
      ${upcomingN && mode !== 'repeat' ? `<label class="fp-row"><input type="checkbox" id="f-uprep" ${state.showUpcomingRepeats ? 'checked' : ''}><span>Show ${upcomingN} upcoming repeat${upcomingN === 1 ? '' : 's'}<small>Repeating tasks show up here on the day they are due. The Calendar and the Repeating page always have them.</small></span></label>` : ''}
      <div class="fp-foot">${filtersActive() ? `<button type="button" class="btn" id="f-clear">Clear filters</button>` : ''}${phone && canBulkImport() ? `<button type="button" class="btn" data-import>${icon.upload(16)}Import</button>` : ''}${phone ? `<button type="button" class="btn" data-export>${icon.download(16)}Export</button>` : ''}<span class="grow"></span><button type="button" class="btn primary" data-fclose>Done</button></div></div>` : '';
  const tools = `<div class="fwrap"><button type="button" class="btn ${nFilters ? 'is-set' : ''}" data-ftoggle aria-expanded="${filterOpen}">${icon.sliders(16)}<span>Filter</span>${nFilters ? `<b class="n">${nFilters}</b>` : ''}</button>${panel}</div>
    <button type="button" class="btn" id="f-sort" aria-haspopup="menu" aria-label="Sort by">${esc(SORTS.find(([v]) => v === f.sort)?.[1] || 'Due date')}${icon.chev(14)}</button>
    ${canBulkImport() ? `<button type="button" class="btn" data-import title="Add many tasks at once from a Google Sheet or Excel file">${icon.upload(16)}<span>Import</span></button>` : ''}
    <button type="button" class="btn" data-export aria-haspopup="menu" ${pool.length ? '' : 'disabled'}>${icon.download(16)}<span>Export</span></button>`;
  const segs = [['active', 'Active'], ...STATUSES.map((s) => [s.id, s.label]), ['all', 'All']];
  $('#view').innerHTML = pageHTML({ ...pg, tabs: modes, tools,
    chips: h === '#/tasks' ? chipStat('yellow', icon.cal, 'Due today', nTasks(nToday)) + chipStat('red', icon.clock, 'Overdue', nTasks(nOver)) : '',
    right: `<button type="button" class="icon-btn only-phone" data-m-search aria-label="Search tasks">${icon.search(19)}</button><button type="button" class="icon-btn only-phone ${nFilters ? 'is-set' : ''}" data-ftoggle aria-label="Filter, sort and layout">${icon.sliders(19)}</button>`,
    primary: newTaskBtn() },
    `${mode !== 'board' && mode !== 'repeat' && h !== '#/waiting' ? `<div class="toolbar"><div class="segmented" role="tablist">${segs.map(([id, label]) => `<button type="button" class="${f.status === id ? 'active' : ''}" data-status="${id}">${label}<span class="n">${counts[id]}</span></button>`).join('')}</div></div>` : ''}
     ${filtersActive() && !filterOpen && pool.length ? `<div class="f-note"><span>Showing ${mode === 'board' ? pool.length : list.length} of ${base.length} tasks.</span><button type="button" class="link-btn" id="f-clear2">Clear filters</button></div>` : ''}
     ${body}
     ${h === '#/waiting' && list.length ? `<div class="info-strip">${icon.info(18)}<span>Resolving a blocker tells the person straight away and takes the task off this page. The task stays with them.</span></div>` : ''}`,
    `is-tasks mode-${mode}`);
  bindTaskView(f);
  bindDoneList(() => inCol('completed'));
}

// Waiting on Me: the whole message, with Reply and Resolve on the card.
function waitingCard(t) {
  const b = openBlockers(t.id).filter((r) => r.tagged.includes(state.me.id)).pop() || openBlockers(t.id).pop();
  const who = b && person(b.author_id);
  return taskCard(t, { status: true, blocked: false, extra: b ? `<div class="block-msg"><div class="bm-by">${avatar(who, 'sm')}<span><b>${esc(who.full_name)}</b>, ${esc(timeAgo(b.created_at))}</span></div>
      <p>${esc(b.body)}</p><span class="bm-why">${esc(REASONS[b.reason] || 'Other')}</span></div>
      <div class="bm-acts"><button type="button" class="btn" data-reply="${esc(t.id)}">${icon.chat(16)}Reply</button><button type="button" class="btn primary" data-resolve="${esc(b.id)}">${icon.checkmark(16)}Resolve blocker</button></div>` : '' });
}

// People layout: one equal card per person with the two most urgent tasks. "Show more"
// spreads that person over the full width, with everything grouped by when it is due.
function peopleView(list, pool, byWho, cardOpts) {
  const groups = new Map();
  list.forEach((t) => { const k = t[byWho]; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); });
  const isOpen = (t) => t.status !== 'completed', late = (t) => dueInfo(t)?.state === 'overdue';
  const today = localToday(), sun = isoOf(addDays(mondayOf(new Date()), 6));
  const stats = [...groups].map(([pid, ts]) => {
    const all = pool.filter((t) => t[byWho] === pid), open = all.filter(isOpen);
    return { pid, ts: [...ts].sort((a, b) => state.filter.sort !== 'due' ? 0 : (a.due_date || '9999').localeCompare(b.due_date || '9999') || prioRank[a.priority] - prioRank[b.priority]), open: open.length, over: open.filter(late).length, done: all.length - open.length };
  }).sort((a, b) => b.open - a.open || person(a.pid).full_name.localeCompare(person(b.pid).full_name));
  return `<div class="pgrid">${stats.map(({ pid, ts, open, over, done }) => {
    const p = person(pid), wide = openPersonId === pid && ts.length > 2;
    const head = `<div class="pg-head">${avatar(p, 'md')}<div class="pg-name"><h2>${esc(pid === state.me.id ? p.full_name + ' (you)' : p.full_name)}</h2><span>${esc([p.title || roleLabel(p.role), byId(state.teams, p.team_id)?.name].filter(Boolean).join(', '))}</span></div></div>
      <div class="pg-stats"><span class="pill on-card txt-blue">${open} open</span>${over ? `<span class="pill on-card txt-red">${over} overdue</span>` : ''}${done ? `<span class="pill on-card txt-green">${done} done</span>` : ''}</div>`;
    if (!wide) return `<section class="pcard">${head}${ts.slice(0, 2).map((t) => taskCard(t, cardOpts)).join('')}${ts.length > 2 ? `<span class="grow"></span><button type="button" class="btn pg-more" data-popen="${esc(pid)}">Show ${ts.length - 2} more${icon.chev(14)}</button>` : ''}</section>`;
    const when = [['Overdue', 'red', (t) => isOpen(t) && late(t)], ['Today', 'yellow', (t) => isOpen(t) && !late(t) && t.due_date === today],
      ['This week', 'blue', (t) => isOpen(t) && !late(t) && t.due_date > today && t.due_date <= sun], ['Later', 'gray', (t) => isOpen(t) && !late(t) && (!t.due_date || t.due_date > sun)],
      ['Completed', 'green', (t) => !isOpen(t)]].map(([l, tone, fn]) => [l, tone, ts.filter(fn)]).filter(([l, , x]) => x.length || (l !== 'Completed' && ts.some(isOpen)));
    return `<section class="pcard is-open"><div class="pg-top">${head}<span class="grow"></span><button type="button" class="btn" data-popen="">Show less<span class="flip">${icon.chev(14)}</span></button></div>
      <div class="when-grid" style="--n:${when.length}">${when.map(([l, tone, x]) => `<div class="when"><h3><i class="tone-${tone}"></i>${l} <span>${x.length}</span></h3>${x.map((t) => taskCard(t, cardOpts)).join('') || '<p class="small muted">Nothing here</p>'}</div>`).join('')}</div></section>`;
  }).join('')}</div>`;
}

// The scrolling Completed list: goes back to where it was after a redraw, and adds the next tasks near its end.
function bindDoneList(tasks) {
  const el = $('[data-done-list]');
  if (!el || state.doneLimit) return;
  const all = tasks();
  el.scrollTop = doneList.top;
  const edge = () => el.classList.toggle('has-more', el.scrollHeight - el.scrollTop - el.clientHeight > 4);
  edge();
  $('[data-done-all]').hidden = el.scrollHeight - el.clientHeight <= 4;   // everything already fits
  el.addEventListener('scroll', () => {
    doneList.top = el.scrollTop;
    if (doneList.n < all.length && el.scrollHeight - el.scrollTop - el.clientHeight < 600) {
      const more = document.createElement('div');
      more.innerHTML = all.slice(doneList.n, doneList.n + DONE_STEP).map(doneCard).join('');
      bindTaskCards(more);
      el.append(...more.children);
      doneList.n += DONE_STEP;
    }
    edge();
  }, { passive: true });
}

document.addEventListener('mousedown', (e) => {
  if (filterOpen && !e.target.closest('.fpanel, [data-ftoggle], .fmenu, .fmenu-back')) { filterOpen = false; $('.fpanel')?.remove(); }
});
function bindTaskView(f) {
  const redraw = renderTaskView;
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => { setViewMode(b.dataset.mode); redraw(); }));
  $$('[data-ftoggle]').forEach((b) => b.addEventListener('click', () => { filterOpen = !filterOpen; redraw(); }));
  $('[data-fclose]')?.addEventListener('click', () => { filterOpen = false; redraw(); });
  $$('[data-fset]').forEach((b) => b.addEventListener('click', () => { f[b.dataset.fset] = b.dataset.v; redraw(); }));
  $('#f-sort').addEventListener('click', (e) => openMenu(e.currentTarget, SORTS.map(([v, label]) => ({ label, ic: false, active: f.sort === v, onClick: () => { f.sort = v; redraw(); } })), { compact: true, title: 'Sort by' }));
  $$('[data-pcol]').forEach((b) => b.addEventListener('click', () => { phoneCol = b.dataset.pcol; redraw(); }));
  $$('[data-add-in]').forEach((b) => b.addEventListener('click', () => openTaskEditor(null, { status: b.dataset.addIn })));
  $('[data-done-all]')?.addEventListener('click', () => { state.doneLimit = state.doneLimit ? 0 : DONE_STEP; redraw(); });
  $('[data-done-more]')?.addEventListener('click', () => { state.doneLimit += DONE_STEP; redraw(); });
  $$('[data-popen]').forEach((b) => b.addEventListener('click', () => { openPersonId = b.dataset.popen; redraw(); $('.pcard.is-open')?.scrollIntoView({ block: 'nearest' }); }));
  $$('[data-export]').forEach((b) => b.addEventListener('click', (e) => openExportMenu(e.currentTarget, state.exportList)));
  $$('[data-import]').forEach((b) => b.addEventListener('click', () => openImport()));
  $$('[data-status]').forEach((b) => b.addEventListener('click', () => { f.status = b.dataset.status; redraw(); }));
  // List headers sort too: click to sort by that column, click again to go back to due date.
  $$('[data-lv-sort]').forEach((b) => b.addEventListener('click', () => { f.sort = f.sort === b.dataset.lvSort && f.sort !== 'due' ? 'due' : b.dataset.lvSort; redraw(); }));
  ['#f-clear', '#f-clear2', '#empty-clear'].forEach((s) => $(s)?.addEventListener('click', clearFilters));
  $('#f-uprep')?.addEventListener('change', (e) => { state.showUpcomingRepeats = e.target.checked; redraw(); updateCounts(); });
  $('#empty-new')?.addEventListener('click', () => openTaskEditor());
  $$('[data-reply]').forEach((b) => b.addEventListener('click', () => { openTask(byId(state.tasks, b.dataset.reply)); setTimeout(() => $('.overlay [data-r-body]')?.focus(), 120); }));
  $$('[data-resolve]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    const saved = resolveBlocker(b.dataset.resolve); redraw(); updateCounts();
    try { await saved; } catch (ex) { fail(ex); redraw(); updateCounts(); }
  }));
  bindTaskCards($('#view'));
  bindRepeatTable();
  $$('.lv-row[data-id]').forEach((el) => {
    el.addEventListener('click', (e) => { if (!e.target.closest('select, a, button')) openTask(byId(state.tasks, el.dataset.id)); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) openTask(byId(state.tasks, el.dataset.id)); });
  });
  $$('.column').forEach((col) => {
    col.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; col.classList.add('over'); });
    col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) col.classList.remove('over'); });
    col.addEventListener('drop', (e) => {
      e.preventDefault(); col.classList.remove('over');
      const id = e.dataTransfer.getData('text/plain');
      const t = byId(state.tasks, id);
      if (!t) return;
      if (!canChangeStatus(t)) return toast('Not allowed', isMeeting(t) ? `Only ${person(t.created_by).full_name} can change this meeting. You can add remarks.` : 'Only the assignee or the person who created this task can change its status.', 'orange', icon.lock);
      changeStatus(id, col.dataset.col);
    });
  });
}
function bindTaskCards(root) {
  $$('.tcard', root).forEach((el) => {
    el.addEventListener('click', (e) => { if (!e.target.closest('select, a, button')) openTask(byId(state.tasks, el.dataset.id)); });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) openTask(byId(state.tasks, el.dataset.id)); });
    if (el.draggable) {
      el.addEventListener('dragstart', (e) => { e.dataTransfer.setData('text/plain', el.dataset.id); e.dataTransfer.effectAllowed = 'move'; setCardDragImage(e, el); el.classList.add('dragging'); document.body.classList.add('is-dragging'); });
      el.addEventListener('dragend', () => { el.classList.remove('dragging'); document.body.classList.remove('is-dragging'); });
    }
  });
  $$('[data-dup]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); duplicateTask(byId(state.tasks, b.dataset.dup)); }));
  $$('[data-card-del]', root).forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); deleteTaskAsk(byId(state.tasks, b.dataset.cardDel)); }));
}

// Anything narrowing the list (sorting doesn't count).
const filtersActive = () => { const f = state.filter; return f.priority !== 'all' || f.platform !== 'all' || f.q.trim() !== '' || f.status !== 'active'; };
function clearFilters() {
  Object.assign(state.filter, { priority: 'all', platform: 'all', q: '', status: 'active' });
  $$('[data-search]').forEach((i) => { i.value = ''; });
  renderTaskView();
}

function emptyState(h) {
  if (filtersActive()) return `<div class="empty"><div class="art">${icon.search(30)}</div><h3>No tasks match these filters</h3><p>Try another filter, or clear them to see everything.</p>
    <button class="btn primary" id="empty-clear" style="margin-top:10px">${icon.x(16)} Clear filters</button></div>`;
  const msg = state.filter.q ? ['No matches', 'Try a different search.']
    : h === '#/assigned' ? ['Nothing assigned yet', 'Create a task and assign it to anyone in any team.']
    : h === '#/waiting' ? ['Nobody is waiting on you', 'When someone tags you on a blocked task, it shows up here.']
    : ['You are all clear', 'New tasks assigned to you will appear here instantly.'];
  return `<div class="empty"><div class="art">${icon.check(30)}</div><h3>${msg[0]}</h3><p>${msg[1]}</p>
    <button class="btn primary" id="empty-new" style="margin-top:10px">${icon.plus(16)} New Task</button></div>`;
}

const REPEATS = { daily: 'Every day', weekdays: 'Every weekday (Mon–Fri)', weekly: 'Every week', monthly: 'Every month' };
const REPEAT_SHORT = { daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', monthly: 'Monthly' };
// Weekly repeats can land on chosen weekdays (ISO numbers: 1 = Mon … 7 = Sun).
const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];
const isoDow = (ymd) => new Date((ymd || localToday()) + 'T00:00:00').getDay() || 7;
const repeatDays = (t) => t && t.repeat === 'weekly' && Array.isArray(t.repeat_days) && t.repeat_days.length ? [...t.repeat_days].map(Number).sort((a, b) => a - b) : null;
const dayNames = (days, sep = ', ') => days.map((n) => WEEKDAYS[n - 1][1]).join(sep);
const repeatLong = (t) => { const d = repeatDays(t); return d ? `Every week on ${dayNames(d)}` : REPEATS[t.repeat]; };
const repeatShort = (t) => { const d = repeatDays(t); return d ? `Weekly · ${dayNames(d)}` : REPEAT_SHORT[t.repeat]; };
// First date on or after `from` (YYYY-MM-DD) that falls on one of the days.
const nextOnDays = (from, days) => { const d = new Date(from + 'T00:00:00'); for (let i = 0; i < 7 && !days.includes(d.getDay() || 7); i++) d.setDate(d.getDate() + 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// The weekdays a repeat is held to, or null when any date will do.
const fixedDays = (t) => t?.repeat === 'weekdays' ? [1, 2, 3, 4, 5] : repeatDays(t);
// The weekdays of a repeat that comes up more than once a week, else null. Weekly and monthly ones stay overdue
// until they are done, and so does a finished one that was opened again: the one after it already exists.
const oftenDays = (t) => { const d = t.repeat_spawned ? null : t.repeat === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : fixedDays(t); return d?.length > 1 ? d : null; };
// An open repeat is always due on one of its days. One saved with another date (a "Mon" repeat due on
// a Wednesday) counts as due on the next of its days, so it doesn't show up early or turn overdue.
// A repeat that comes up more than once a week doesn't pile up either: when its day passes, it waits for
// the next one. (roll_missed_repeats() in migration 023 does the same to the stored date.)
function onRepeatDay(t) {
  if (!t) return t;
  const open = t.status !== 'completed' && t.due_date, days = open ? fixedDays(t) : null, often = open ? oftenDays(t) : null, today = localToday();
  const day = often && t.due_date < today ? nextOnDays(today, often) : days ? nextOnDays(t.due_date, days) : t.due_date;
  t.due_moved = day !== t.due_date;
  t.due_date = day;
  return t;
}
const canEditRepeat = (t) => t.created_by === state.me.id || isAdmin();
const fmtDay = (ymd) => `${dayOf(ymd).toLocaleDateString('en-IN', { weekday: 'short' })}, ${fmtDate(ymd)}`;
const repeatDaysReady = () => store.mode === 'demo' || state.tasks.some((t) => 'repeat_days' in t);
const repeatReady = () => store.mode === 'demo' || state.tasks.some((t) => 'repeat' in t);
const STATUS_HINT = { not_started: 'Not picked up yet', in_progress: 'Being worked on', on_hold: 'Paused or blocked', completed: 'Done' };
function statusSelect(t) {
  const s = statusOf(t.status);
  return `<button type="button" class="st-pick tone-${s.tone}" data-status-btn="${esc(t.id)}" aria-haspopup="menu" aria-label="Work status: ${esc(s.label)}. Change">
    <span class="st-ic">${statusIcon[s.id](15)}</span><span>${esc(s.label)}</span>${icon.chev(14)}</button>`;
}
function openStatusMenu(btn) {
  const t = byId(state.tasks, btn.dataset.statusBtn); if (!t) return;
  openMenu(btn, STATUSES.map((x) => ({ label: x.label, hint: STATUS_HINT[x.id], ic: statusIcon[x.id], tone: x.tone, active: x.id === t.status,
    onClick: () => changeStatus(t.id, x.id) })), { title: 'Work status' });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-status-btn]');
  if (b) { e.stopPropagation(); openStatusMenu(b); }
});

const REASONS = { issue: 'Issue', delay: 'Delay by someone', dependency: 'Depends on someone', other: 'Other' };
// Due date indicator: a mini ring shows how much of the time between
// creation and the due date has passed; colour and label show the state.
function dueInfo(t) {
  if (!t.due_date) return null;
  const DAY = 86400e3;
  const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
  const due = t.due_time ? dueMoment(t.due_date, t.due_time) : new Date(t.due_date + 'T23:59:59');
  const dueDay = startOfDay(t.due_date + 'T00:00:00');
  if (t.status === 'completed' && t.completed_at) {
    const diff = Math.round((dueDay - startOfDay(t.completed_at)) / DAY);
    return { state: diff >= 0 ? 'done' : 'late-done', pct: 1,
      label: diff > 0 ? `${diff}d early` : diff === 0 ? 'On the day' : `${-diff}d late`,
      tip: `Due ${fmtDate(t.due_date)} · completed ${fmtDateTime(t.completed_at)}` };
  }
  const days = Math.round((dueDay - startOfDay(new Date())) / DAY);
  const created = new Date(t.created_at).getTime();
  const pct = Math.min(1, Math.max(0.04, (Date.now() - created) / Math.max(DAY / 4, due - created)));
  let state, label;
  const at = t.due_time ? ' ' + fmtTime(t.due_time) : '';
  if (days < 0) { state = 'overdue'; label = `${-days}d overdue`; }
  else if (days === 0 && t.due_time && due < Date.now()) { state = 'overdue'; label = `Overdue since ${fmtTime(t.due_time)}`; }
  else if (days === 0) { state = 'today'; label = 'Due today' + at; }
  else if (days === 1 && at) { state = 'soon'; label = 'Tomorrow' + at; }
  else if (days === 1) { state = 'soon'; label = 'Due tomorrow'; }
  else if (days <= 3) { state = 'soon'; label = `${days} days left`; }
  else { state = 'ok'; label = `${days} days left`; }
  const hoursLeft = Math.max(0, Math.round((due - Date.now()) / 3600e3));
  return { state, pct: days < 0 ? 1 : pct, label,
    tip: `Due ${new Date(t.due_date + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}${at ? ' at' + at : ''} · ${days < 0 ? `${-days} day${days === -1 ? '' : 's'} late` : `${hoursLeft} h left`} · ${Math.round(pct * 100)}% of the time used` };
}
// Due date label on cards: late (pink), today (yellow), tomorrow (peach), later (grey).
function dueChip(t) {
  if (t.status === 'completed') return t.completed_at ? `<span class="fin" title="${esc(dueInfo(t)?.tip || fmtDateTime(t.completed_at))}">${icon.check(13)}Done ${esc(fmtDate(localDay(t.completed_at)))}</span>` : '';
  const d = dueInfo(t);
  if (!d) return `<span class="pill tone-gray">No date</span>`;
  const n = Math.round((dayOf(t.due_date) - dayOf(localToday())) / 864e5);
  const at = t.due_time ? ' ' + fmtTime(t.due_time).replace(':00', '') : '';
  const [label, tone] = d.state === 'overdue' ? [d.label, 'red'] : n === 0 ? ['Today' + at, 'yellow'] : n === 1 ? ['Tomorrow' + at, 'orange'] : [fmtDate(t.due_date) + at, 'gray'];
  return `<span class="pill tone-${tone}" title="${esc(d.tip)}">${icon.cal(12)}${esc(label)}</span>`;
}

function platformChip(t) {
  const pl = platformOf(t.platform_id);
  return pl ? `<span class="plat-chip" title="Platform: ${esc(pl.name)}${pl.archived ? ' (removed)' : ''}">${icon.tag(12)}${esc(pl.name)}</span>` : '';
}

// Who gave the task and who has it (meetings: the organiser and how many people), names in the tooltip.
function cardWho(t) {
  const creator = person(t.created_by), assignee = person(t.assigned_to);
  const full = (p) => p.id === state.me.id ? 'you' : p.full_name;
  if (isMeeting(t)) {
    const at = attendeesOf(t);
    return `<span class="av-stack" title="${esc(`Organiser: ${full(creator)}${at.length ? `. People: ${at.map(full).join(', ')}` : '. No one tagged'}`)}">${avatar(creator, 'sm')}${at.length ? `<span class="avatar sm av-more">+${at.length}</span>` : ''}</span>`;
  }
  return `<span class="av-stack" title="${esc(`Assigned by ${full(creator)} to ${full(assignee)}`)}">${creator.id === assignee.id ? '' : avatar(creator, 'sm')}${avatar(assignee, 'sm')}</span>`;
}
const metaIcon = (ic, n, title) => `<span class="tc-meta" title="${esc(title)}">${ic(13)}${n}</span>`;
function blockedPill(t) {
  const b = openBlockers(t.id); if (!b.length) return '';
  const names = [...new Set(b.flatMap((r) => r.tagged))].map((id) => id === state.me.id ? 'you' : person(id).full_name.split(' ')[0]);
  return `<span class="pill tone-red" title="${esc(`${REASONS[b[b.length - 1].reason] || 'Other'}${names.length ? `, waiting on ${names.join(', ')}` : ''}`)}">${icon.alert(12)}Blocked</span>`;
}

// One card everywhere: labels, title, then due date and people.
// status: adds a full-width status button (phone, Waiting on Me). extra: a block above the last row.
function taskCard(t, { status = false, extra = '', blocked = true } = {}) {
  const p = prioOf(t.priority), pl = platformOf(t.platform_id), canStatus = canChangeStatus(t);
  const links = (t.links || []).filter((l) => safeUrl(l.url)).length, remarks = remarksFor(t.id).length, rem = nextReminder(t);
  const proj = t.project_id && projectOf(t.project_id);
  return `
  <article class="tcard ${t.status === 'completed' ? 'done' : ''}" data-id="${esc(t.id)}" tabindex="0" aria-label="${esc(t.title)}" ${canStatus ? 'draggable="true"' : ''}>
    <div class="tcard-top"><span class="pill tone-${p.tone}">${p.label}</span>${pl ? `<span class="pill tone-gray" title="Platform: ${esc(pl.name)}${pl.archived ? ' (removed)' : ''}"><span class="cut">${esc(pl.name)}</span></span>` : ''}${proj ? `<span class="pill tone-purple" title="Project: ${esc(proj.name)}">${icon.plan(12)}<span class="cut">${esc(proj.name)}</span></span>` : ''}${isMeeting(t) ? `<span class="pill tone-purple">${icon.people(12)}Meeting</span>` : ''}${blocked ? blockedPill(t) : ''}</div>
    <h3 class="tcard-title">${esc(t.title)}</h3>
    ${extra}
    <div class="tcard-foot">${dueChip(t)}${t.subs ? `<span class="tc-meta" title="Status and dates come from its sub-tasks">${t.subs.done} of ${t.subs.n} done</span>` : ''}
      ${t.repeat && REPEATS[t.repeat] ? metaIcon(icon.repeat, '', `Repeats ${repeatLong(t).toLowerCase()}`) : ''}${rem ? metaIcon(icon.bell, '', `Reminder ${fmtDateTime(rem.remind_at)}`) : ''}${remarks ? metaIcon(icon.chat, remarks, `${remarks} remark${remarks === 1 ? '' : 's'}`) : ''}${links ? metaIcon(icon.link, links, `${links} link${links === 1 ? '' : 's'}`) : ''}
      <span class="grow"></span>${cardWho(t)}</div>
    ${status ? (canStatus ? statusSelect(t) : `<span class="st-pick is-static tone-${statusOf(t.status).tone}">${statusIcon[t.status](15)}<span>${statusOf(t.status).label}</span></span>`) : ''}
    <span class="tcard-acts">
      ${canStatus && !status ? `<button type="button" data-status-btn="${esc(t.id)}" aria-haspopup="menu" aria-label="Change status" title="Change status">${statusIcon[t.status](15)}</button>` : ''}
      <button type="button" data-dup="${esc(t.id)}" aria-label="Duplicate task" title="Duplicate">${icon.copy(15)}</button>
      ${canEditTask(t) ? `<button type="button" class="card-del" data-card-del="${esc(t.id)}" aria-label="Delete task" title="Delete task">${icon.trash(15)}</button>` : ''}
    </span>
  </article>`;
}
// Finished work takes less room: the title, when, and where.
function doneCard(t) {
  const pl = platformOf(t.platform_id);
  return `<article class="tcard is-fin" data-id="${esc(t.id)}" tabindex="0" ${canChangeStatus(t) ? 'draggable="true"' : ''}>${icon.check(18)}<div><h3 class="tcard-title">${esc(t.title)}</h3>
    <span>${t.completed_at ? `Finished ${esc(fmtDate(localDay(t.completed_at)))}` : 'Finished'}${pl ? `, ${esc(pl.name)}` : ''}</span></div></article>`;
}
// Tasks finished in each of the last n weeks (Monday to Sunday), oldest first.
function weeksDone(tasks, n = 8) {
  const mon = mondayOf(new Date());
  return Array.from({ length: n }, (_, i) => {
    const a = isoOf(addDays(mon, -7 * (n - 1 - i))), b = isoOf(addDays(dayOf(a), 6));
    return { from: a, n: tasks.filter((t) => t.status === 'completed' && t.completed_at && localDay(t.completed_at) >= a && localDay(t.completed_at) <= b).length };
  });
}

// Name a task is sorted and grouped under in "Sort by person" (meetings: their attendees).
function personSortName(t, whoKey) {
  if (isMeeting(t) && whoKey === 'assigned_to') return namesLine(attendeesOf(t)) || '\uffff';
  return person(t[whoKey])?.full_name || '\uffff';
}

// List view: one compact row per task, like a spreadsheet. Sorted by person, rows sit under a heading per person.
function taskTable(list, whoKey, sort) {
  const whoLabel = whoKey === 'created_by' ? 'Assigned by' : 'Assigned to';
  const sortTh = (key, label, cls) => `<th class="${cls}" ${sort === key ? 'aria-sort="ascending"' : ''}><button type="button" class="lv-sort ${sort === key ? 'on' : ''}" data-lv-sort="${key}" title="Sort by ${esc(label.toLowerCase())}">${esc(label)}<span class="lv-arrow" aria-hidden="true">↓</span></button></th>`;
  const isMeetRow = (t) => isMeeting(t) && whoKey === 'assigned_to';
  const groupKey = (t) => isMeetRow(t) ? 'm:' + personSortName(t, whoKey) : 'p:' + (t[whoKey] || '');
  const groupRow = (t) => {
    const n = list.filter((x) => groupKey(x) === groupKey(t)).length;
    const who = person(t[whoKey]);
    const name = isMeetRow(t) ? esc(namesLine(attendeesOf(t)) || 'Meeting') : who.id === state.me.id ? 'You' : esc(who.full_name);
    return `<tr class="lv-group"><td colspan="8"><span class="lv-person">${isMeetRow(t) ? avatarStack(attendeesOf(t), 3) : avatar(who, 'sm')}<b>${name}</b><span class="lv-gn">${n} task${n === 1 ? '' : 's'}</span></span></td></tr>`;
  };
  const short = (d) => d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: d.slice(0, 4) !== String(new Date().getFullYear()) ? '2-digit' : undefined }) : '';
  return `<div class="lv-wrap"><table class="lv">
    <thead><tr><th class="lv-n">#</th><th>Task</th><th class="lv-plat">Platform</th>${sortTh('priority', 'Priority', 'lv-pr')}<th class="lv-date lv-start">Start</th>${sortTh('due', 'Due', 'lv-date')}<th>Status</th>${sortTh('person', whoLabel, 'lv-who')}</tr></thead>
    <tbody>${list.map((t, i) => {
      const head = sort === 'person' && (i === 0 || groupKey(list[i - 1]) !== groupKey(t)) ? groupRow(t) : '';
      const p = prioOf(t.priority), pl = platformOf(t.platform_id), who = person(t[whoKey]);
      const proj = projectOf(t.project_id);
      const rc = remarksFor(t.id).length, blocked = openBlockers(t.id).length;
      return `${head}<tr class="lv-row ${t.status === 'completed' ? 'done' : ''}" data-id="${esc(t.id)}" tabindex="0">
        <td class="lv-n">${i + 1}</td>
        <td class="lv-title"><span class="lv-t">${esc(t.title)}</span><button type="button" class="lv-dup" data-dup="${esc(t.id)}" aria-label="Duplicate task" title="Duplicate">${icon.copy(14)}</button>${canEditTask(t) ? `<button type="button" class="lv-dup lv-del" data-card-del="${esc(t.id)}" aria-label="Delete task" title="Delete">${icon.trash(14)}</button>` : ''}
          <span class="lv-sub">${isMeeting(t) ? `<span class="pill tone-purple">${icon.people(12)}Meeting</span>` : ''}${proj ? `<span class="pill tone-purple">${icon.plan(12)}<span class="cut">${esc(proj.name)}</span></span>` : ''}${subsPill(t)}<span class="lv-m pill tone-${p.tone}">${p.label}</span>${pl ? `<span class="lv-m lv-mp">${icon.tag(12)}${esc(pl.name)}</span>` : ''}${t.due_date ? `<span class="lv-m">${dueChip(t)}</span>` : ''}${blocked ? `<span class="lv-flag" title="Blocked">${icon.alert(12)} Blocked</span>` : ''}${rc ? `<span class="lv-rc" title="${rc} remark${rc === 1 ? '' : 's'}">${icon.chat(12)} ${rc}</span>` : ''}${t.repeat && REPEAT_SHORT[t.repeat] ? `<span class="lv-rc" title="Repeats ${esc(repeatLong(t).toLowerCase())}">${icon.repeat(12)}</span>` : ''}</span></td>
        <td class="lv-plat">${pl ? `<span class="pill tone-gray"><span class="cut">${esc(pl.name)}</span></span>` : ''}</td>
        <td class="lv-pr"><span class="pill tone-${p.tone}">${p.label}</span></td>
        <td class="lv-date lv-start">${t.start_date ? esc(short(t.start_date)) : ''}</td>
        <td class="lv-date lv-due">${t.due_date ? dueChip(t) : ''}</td>
        <td class="lv-st">${canChangeStatus(t) ? statusSelect(t) : `<span class="pill dot tone-${statusOf(t.status).tone}">${statusOf(t.status).label}</span>`}</td>
        <td class="lv-who">${isMeeting(t) && whoKey === 'assigned_to' ? `<span class="lv-person">${avatarStack(attendeesOf(t), 3)}<span>${esc(namesLine(attendeesOf(t)) || 'No one tagged')}</span></span>` : `<span class="lv-person">${avatar(who, 'sm')}<span>${who.id === state.me.id ? 'You' : esc(who.full_name)}</span></span>`}</td>
      </tr>`;
    }).join('')}</tbody></table></div>`;
}

// A to-do linked to a task: ticking it completes the task, and a completed task ticks its to-dos.
async function completeLinkedTodos(taskId) {
  const open = state.todos.filter((x) => x.task_id === taskId && !x.done);
  await Promise.all(open.map((td) => saveTodo(td.id, { done: true, ...('pending' in td ? { pending: false } : {}) }).catch(() => {})));
  return open.length;
}

// Draw the current page again when it shows tasks.
const redrawPage = () => { if (/^#\/(tasks|assigned|all|waiting|calendar|repeating|projects|team-kpi|departments)/.test(location.hash)) route(); };
async function resolveBlocker(id) {
  await saves.patch('remarks', id, { resolved_at: stamp(), resolved_by: state.me.id }, () => store.resolveRemark(id, true));
  toast('Blocker resolved', 'Everyone involved has been notified.', 'green', icon.check);
}

async function changeStatus(id, status) {
  const t = byId(state.tasks, id);
  if (!t || t.status === status) return;
  const show = () => { redrawPage(); updateCounts(); $('.overlay')?._redraw?.(); };
  const saved = saveTask(id, { status });
  show();
  try {
    await saved;
    if (status !== 'completed') return;
    const linked = completeLinkedTodos(id);
    if (t.repeat) {
      try { await loadTasks(); show(); } catch {}
      const next = state.tasks.find((x) => x.id !== t.id && x.title === t.title && x.repeat && x.status !== 'completed' && x.assigned_to === t.assigned_to && x.due_date && x.due_date > (t.due_date || ''));
      toast('Next one created', `"${t.title}" repeats ${repeatLong(t).toLowerCase()}.${next && isUpcomingRepeat(next) ? ` It will show up on ${fmtDate(next.due_date)}, and it's on the Calendar now.` : ''}`, 'blue', icon.repeat);
    }
    toast('Nice work', isMeeting(t) && attendeesOf(t).length ? 'Everyone in the meeting has been notified.' : t.created_by !== state.me.id ? `${person(t.created_by).full_name} has been notified.` : isMeeting(t) ? 'Meeting marked as done.' : 'Task completed.', 'green', icon.check);
    if (await linked) updateCounts();
  } catch (e) { fail(e); show(); }
}

// ---------- remarks ----------
function managersOf(p) {
  if (p.manager_id) { const m = person(p.manager_id); return m.active === false ? [] : [m]; }
  return state.profiles.filter((m) => m.active && m.role === 'manager' && m.department_id && m.department_id === p.department_id && m.id !== p.id);
}
function renderRemarks(t, ov) {
  const el = $('[data-remarks]', ov);
  if (!el) return;
  const list = remarksFor(t.id), typed = $('[data-r-body]', el)?.value || '';
  const canStatus = canChangeStatus(t);
  const tags = new Set();
  const people = state.profiles.filter((p) => p.active && p.id !== state.me.id);
  const bl = $('[data-blockers]', ov);
  if (bl) bl.innerHTML = t.status === 'completed' ? '' : openBlockers(t.id).map((r) => {
    const names = r.tagged.map((id) => id === state.me.id ? 'you' : person(id).full_name.split(' ')[0]);
    return `<div class="td-block"><b>${icon.alert(17)}Blocked${names.length ? `, waiting on ${esc(names.join(', '))}` : ''}</b><p>${esc(r.body)}</p>
      <div class="bm-acts"><button type="button" class="btn primary" data-resolve="${esc(r.id)}">${icon.checkmark(16)}Resolve blocker</button><button type="button" class="btn" data-reply>${icon.chat(16)}Reply</button></div></div>`;
  }).join('');
  el.innerHTML = `<section class="remarks"><h3>Remarks</h3>
    ${list.length ? list.map(remarkItem).join('') : '<p class="muted">No remarks yet.</p>'}
    <div class="composer">
      <div class="cp-main"><textarea class="textarea" data-r-body rows="1" maxlength="2000" aria-label="Add a remark" placeholder="Add a remark">${esc(typed)}</textarea>
        <button type="button" class="btn" data-r-post>${icon.send(16)}Send</button></div>
      <div class="cp-row">
        <label class="check"><input type="checkbox" data-r-block><span>Flag as blocked</span></label>
        <span class="cp-block" hidden><select class="select sm" data-r-reason aria-label="Reason">${Object.entries(REASONS).map(([k, v]) => `<option value="${k}" ${k === 'dependency' ? 'selected' : ''}>${v}</option>`).join('')}</select></span>
        <select class="select sm" data-r-tag aria-label="Tag a person"><option value="">Tag a person</option>${people.map((p) => `<option value="${esc(p.id)}">${esc(p.full_name)}</option>`).join('')}</select>
      </div>
      <div class="tag-chips" data-r-chips></div>
      <div class="cp-row cp-block" hidden>${canStatus && t.status !== 'on_hold' && t.status !== 'completed' ? `<label class="check"><input type="checkbox" data-r-hold checked><span>Also move the task to On hold</span></label>` : ''}
        <label class="check"><input type="checkbox" data-r-mgr checked><span>Also tag their manager</span></label></div>
    </div></section>`;
  const chips = $('[data-r-chips]', el);
  const drawChips = () => {
    chips.innerHTML = [...tags].map((id) => `<span class="tag-chip">${avatar(person(id), 'xs')}${esc(person(id).full_name)}<button type="button" data-untag="${esc(id)}" aria-label="Remove">${icon.x(12)}</button></span>`).join('');
    $$('[data-untag]', chips).forEach((b) => b.addEventListener('click', () => { tags.delete(b.dataset.untag); drawChips(); }));
  };
  $('[data-r-tag]', el).addEventListener('change', (e) => {
    const id = e.target.value; if (!id) return;
    tags.add(id);
    if ($('[data-r-block]', el).checked && $('[data-r-mgr]', el).checked) managersOf(person(id)).forEach((m) => { if (m.id !== state.me.id) tags.add(m.id); });
    e.target.value = ''; drawChips();
  });
  $('[data-r-block]', el).addEventListener('change', (e) => $$('.cp-block', el).forEach((x) => { x.hidden = !e.target.checked; }));
  const done = () => { ov._redraw ? ov._redraw() : renderRemarks(byId(state.tasks, t.id) || t, ov); redrawPage(); updateCounts(); };
  $('[data-r-post]', el).addEventListener('click', async () => {
    const box = $('[data-r-body]', el), body = box.value.trim();
    if (!body) { box.focus(); return toast('Write a remark first', '', 'orange', icon.chat); }
    const blocker = $('[data-r-block]', el).checked, hold = blocker && $('[data-r-hold]', el)?.checked;
    const r = { id: newId(), task_id: t.id, body, kind: blocker ? 'blocker' : 'note', reason: blocker ? $('[data-r-reason]', el).value : null, tagged: [...tags] };
    const saved = saves.add('remarks', { ...r, author_id: state.me.id, created_at: stamp(), resolved_at: null, resolved_by: null }, () => store.addRemark(r), { after: t.id });
    box.value = '';
    done();
    try {
      await saved;
      if (hold) changeStatus(t.id, 'on_hold');
      toast(blocker ? 'Marked as blocked' : 'Remark added', tags.size ? `${tags.size} ${tags.size === 1 ? 'person' : 'people'} notified.` : '', blocker ? 'red' : 'blue', blocker ? icon.alert : icon.chat);
    } catch (ex) {
      fail(ex); done();
      const again = $('[data-r-body]', el); if (again && !again.value) again.value = body;   // keep what was written
    }
  });
  $$('[data-reply]', ov).forEach((b) => b.addEventListener('click', () => { const x = $('[data-r-body]', el); x.scrollIntoView({ block: 'center', behavior: 'smooth' }); x.focus({ preventScroll: true }); }));
  $$('[data-resolve]', ov).forEach((b) => b.addEventListener('click', async () => {
    const saved = resolveBlocker(b.dataset.resolve); done();
    try { await saved; } catch (ex) { fail(ex); done(); }
  }));
  $$('[data-del-remark]', el).forEach((b) => b.addEventListener('click', async () => {
    if (!await confirmDialog({ title: 'Delete this remark?', body: 'It will be removed for everyone.' })) return;
    const id = b.dataset.delRemark, gone = saves.remove('remarks', id, () => store.deleteRemark(id));
    done();
    try { await gone; } catch (ex) { fail(ex); done(); }
  }));
}
function remarkItem(r) {
  const a = person(r.author_id), blocker = r.kind === 'blocker';
  return `<div class="remark">${avatar(a)}
    <div class="remark-main">
      <div class="remark-head"><b>${esc(a.full_name)}</b><time>${esc(fmtWhen(r.created_at))}</time>
        ${r.author_id === state.me.id || isAdmin() ? `<button type="button" class="icon-btn xs" data-del-remark="${esc(r.id)}" aria-label="Delete remark" title="Delete remark">${icon.trash(13)}</button>` : ''}</div>
      <p>${esc(r.body)}</p>
      ${blocker || r.tagged.length ? `<div class="remark-foot">${blocker ? `<span class="pill tone-${r.resolved_at ? 'green' : 'red'}">${r.resolved_at ? `Resolved by ${esc(person(r.resolved_by).full_name.split(' ')[0])}` : 'Blocked'}</span><span>${esc(REASONS[r.reason] || 'Other')}</span>` : ''}${r.tagged.length ? `<span>Tagged ${esc(r.tagged.map((id) => id === state.me.id ? 'you' : person(id).full_name).join(', '))}</span>` : ''}</div>` : ''}
    </div></div>`;
}

// ---------- task detail ----------
// Facts and status on the right, the work itself (blocker, details, links, remarks) on the left.
async function loadHistory(t, ov) {
  const el = $('[data-history]', ov);
  if (!el) return;
  let ev = [];
  try { await saves.settled(t.id); ev = await store.listTaskEvents(t.id); } catch {}
  const row = (tone, title, sub) => `<div class="hist-row"><i class="tone-${tone}"></i><div><b>${esc(title)}</b><span>${esc(sub)}</span></div></div>`;
  const by = (id, at) => `${id ? (id === state.me.id ? 'You' : person(id).full_name.split(' ')[0]) + ', ' : ''}${fmtWhen(at)}`;
  const moves = ev.filter((e) => e.from_status || e.to_status !== 'not_started');
  el.innerHTML = moves.map((e) => row(statusOf(e.to_status).tone, `Moved to ${statusOf(e.to_status).label}`, by(e.changed_by, e.created_at))).join('')
    + row('gray', t.imported ? 'Imported from a sheet' : 'Created', by(t.created_by, t.created_at));
}

const detailRow = (k, v) => `<div class="td-row"><span>${k}</span><div>${v}</div></div>`;
const personLine = (p) => `${avatar(p, 'sm')}<span>${esc(p.full_name)}${p.id === state.me.id ? ' (you)' : ''}</span>`;
function openTask(t) {
  if (!t) return;
  const creator = person(t.created_by), assignee = person(t.assigned_to), edit = canEditTask(t), p = prioOf(t.priority);
  const pl = platformOf(t.platform_id), proj = t.project_id && projectOf(t.project_id), parent = t.parent_id && byId(state.tasks, t.parent_id);
  const links = (t.links || []).map((l) => ({ ...l, href: safeUrl(l.url) })).filter((l) => l.href);
  const rem = nextReminder(t);
  const subs = state.tasks.filter((x) => x.parent_id === t.id);
  const note = edit ? '' : isMeeting(t) ? `${creator.full_name} organises this meeting. You can add remarks and set your own reminder.`
    : t.assigned_to === state.me.id ? `You can change the work status and add remarks. Only ${creator.full_name} can change the rest.`
    : 'You can see this task and add remarks.';
  openSheet(`${sheetHead(t.title)}
    <div class="sheet-body td-grid">
      <div class="td-main">
        <div data-blockers></div>
        ${t.description ? `<section><h3>Description</h3><p class="td-desc">${esc(t.description)}</p></section>` : ''}
        ${links.length ? `<section><h3>Links</h3><div class="links">${links.map((l) => `<a class="link-chip" href="${esc(l.href)}" target="_blank" rel="noopener noreferrer">${icon.link(15)}<span>${esc(l.label || l.href.replace(/^https?:\/\//, ''))}</span></a>`).join('')}</div></section>` : ''}
        <div data-remarks></div>
      </div>
      <aside class="td-side">
        <section><h3>Work status</h3>${subs.length ? `<p class="td-subs">${subs.filter((x) => x.status === 'completed').length} of ${plural(subs.length, 'sub-task')} done</p>` : '<div data-st-slot></div>'}</section>
        <div class="td-facts">
          ${isMeeting(t) ? detailRow('Organiser', personLine(creator)) + detailRow('People', attendeesOf(t).length ? `<div class="td-people">${attendeesOf(t).map((x) => `<span>${personLine(x)}</span>`).join('')}</div>` : 'No one tagged')
            : detailRow('Assigned to', personLine(assignee)) + (creator.id === assignee.id ? '' : detailRow('Assigned by', personLine(creator)))}
          ${detailRow('Priority', `<span class="pill tone-${p.tone}">${p.label}</span>`)}
          ${pl ? detailRow('Platform', `<span class="pill tone-gray">${icon.tag(13)}${esc(pl.name)}</span>`) : ''}
          ${proj ? detailRow('Project', `<a class="pill tone-purple" href="#/projects/${esc(proj.id)}" data-close-go>${icon.plan(13)}${esc(proj.name)}</a>`) : ''}
          ${parent ? detailRow('Part of', esc(parent.title)) : ''}
          <div data-dates-slot></div>
          ${t.started_at ? detailRow('Started', esc(fmtDate(localDay(t.started_at)))) : ''}
          ${t.repeat && REPEATS[t.repeat] ? detailRow('Repeats', canEditRepeat(t) && t.status !== 'completed' ? `<button type="button" class="td-date" data-td-repeat aria-haspopup="dialog" title="Change repeat"><span>${esc(repeatLong(t))}</span>${icon.pencil(14)}</button>` : esc(repeatLong(t))) : ''}
          ${t.completed_at && t.status === 'completed' ? detailRow('Finished', `<span class="fin">${icon.check(14)}${esc(fmtDate(localDay(t.completed_at)))}</span>`) : ''}
          ${t.status === 'completed' || !state.remindersReady ? '' : `<details class="td-rem"><summary><span>Reminder</span><div data-rem-label>${rem ? esc(fmtWhen(rem.remind_at)) : 'None set'}</div>${icon.chev(16)}</summary><div data-reminders></div></details>`}
        </div>
        <section><h3>History</h3><div class="td-hist" data-history></div></section>
      </aside>
    </div>
    <div class="sheet-foot">
      ${edit ? `<button type="button" class="btn danger-ghost" data-td-del>${icon.trash(16)}Delete</button>` : ''}
      <button type="button" class="btn" data-td-dup>${icon.copy(16)}Duplicate</button>
      ${note ? `<span class="foot-note">${esc(note)}</span>` : ''}<span class="grow"></span>
      ${todoButton(t)}
      ${edit ? `<button type="button" class="btn primary" data-td-edit>${icon.pencil(16)}Edit</button>` : ''}
    </div>`, (ov) => {
    ov.firstElementChild.classList.add('sheet-wide');
    const live = () => byId(state.tasks, t.id) || t;
    ov._redraw = () => {
      const x = live(), s = statusOf(x.status);
      if ($('[data-st-slot]', ov)) $('[data-st-slot]', ov).innerHTML = canChangeStatus(x) ? statusSelect(x) : `<span class="st-pick is-static tone-${s.tone}">${statusIcon[s.id](15)}<span>${s.label}</span></span>`;
      drawDates(x);
      renderRemarks(x, ov); loadHistory(x, ov);
    };
    // Dates: people who can edit the task change them here. Project tasks have a first and last day,
    // other tasks a due day. A task with sub-tasks takes its dates from them.
    const drawDates = (x) => {
      const range = !!proj, own = subs.length ? headingView(x) : x, can = edit && !subs.length;
      const when = own.start_date && own.start_date !== own.due_date ? esc(spanLabel(own.start_date, own.due_date || own.start_date)) : '';
      const chip = dueChip({ ...own, status: 'open' }), late = own.status !== 'completed' && dueInfo(own)?.state === 'overdue';
      const show = range && when ? `<span>${when}</span>${late ? chip : ''}` : chip;
      $('[data-dates-slot]', ov).innerHTML = (!range && x.start_date ? detailRow('Starts', esc(fmtDate(x.start_date))) : '')
        + detailRow(isMeeting(x) ? 'When' : range ? 'Dates' : 'Due', can ? `<button type="button" class="td-date" data-td-date aria-haspopup="dialog" aria-label="Change ${range ? 'dates' : 'date'}" title="Change ${range ? 'dates' : 'date'}">${x.due_date || x.start_date ? show : '<span>Set date</span>'}${icon.pencil(14)}</button>` : show);
      $('[data-td-date]', ov)?.addEventListener('click', (e) => {
        const c = live();
        openDatePop(e.currentTarget, { from: (range && c.start_date) || c.due_date || '', to: c.due_date || c.start_date || '', range, clear: !c.repeat && !isMeeting(c), onDone: (a, b) => {
          const rd = fixedDays(c), due = rd && b ? nextOnDays(b, rd) : b;   // weekly repeats stay on their weekdays
          saveDates(c, { due_date: due || null, ...(range ? { start_date: a || null } : c.start_date && due && c.start_date > due ? { start_date: due } : {}), ...(!due && c.due_time ? { due_time: null } : {}) });
        } });
      });
    };
    const saveDates = async (c, patch) => {
      if (Object.keys(patch).every((k) => (patch[k] || null) === (c[k] || null))) return;
      const shown = () => { if (ov.isConnected) { drawDates(live()); loadHistory(live(), ov); reminders?.redraw(); $('[data-td-date]', ov)?.focus(); } route(); };
      const saved = saveTask(c.id, patch);
      shown();
      try {
        await saved;
        const mine = reminderSelection(c.id, state.me.id);   // "1 hour before" moves along with the date
        if (state.remindersReady && mine.offsets.size && c.due_date) await syncReminders(live(), state.me.id, mine);
        toast('Date saved', '', 'green', icon.check, { ms: 3000 });
      } catch (ex) { fail(ex); shown(); }
    };
    ov._redraw();
    bindTodoButton(t, ov);
    const rb = $('[data-reminders]', ov);
    const reminders = rb && mountReminders(rb, { task: t, getDue: () => ({ date: live().due_date, time: live().due_time }), live: true });
    $('[data-close-go]', ov)?.addEventListener('click', () => closeSheet());
    $('[data-td-dup]', ov).addEventListener('click', () => duplicateTask(live()));
    $('[data-td-repeat]', ov)?.addEventListener('click', () => openRepeatEditor(live()));
    $('[data-td-edit]', ov)?.addEventListener('click', () => openTaskEditor(live()));
    $('[data-td-del]', ov)?.addEventListener('click', () => deleteTaskAsk(live()));
  });
}
async function deleteTaskAsk(t) {
  const subs = state.tasks.filter((x) => x.parent_id === t.id).length;
  if (!await confirmDialog({ title: t.parent_id ? 'Delete this sub-task?' : 'Delete this task?', body: `"${t.title}"${subs ? `, its ${subs} sub-task${subs === 1 ? '' : 's'},` : ''} and the remarks and history will be removed for everyone.` })) return;
  const subIds = state.tasks.filter((x) => x.parent_id === t.id).map((x) => x.id);
  const subsGone = Promise.all(subIds.map(removeTask)); subsGone.catch(() => {});
  const gone = saves.remove('tasks', t.id, async () => { await subsGone; await store.deleteTask(t.id); });
  closeSheet(); route();
  try {
    await gone;
    state.remarks = state.remarks.filter((x) => x.task_id !== t.id && !subIds.includes(x.task_id));
    toast(t.parent_id ? 'Sub-task deleted' : 'Task deleted', '', 'gray', icon.trash);
  } catch (ex) { fail(ex); route(); }
}
// "Today, 6:10 PM", "Yesterday, 6:10 PM" or "14 Dec, 4:40 PM".
const fmtWhen = (iso) => {
  const d = localDay(iso), n = Math.round((dayOf(d) - dayOf(localToday())) / 864e5);
  const p = istParts(iso);
  return `${n === 0 ? 'Today' : n === -1 ? 'Yesterday' : n === 1 ? 'Tomorrow' : fmtDate(d)}, ${fmtTime(`${+p.hour % 24}:${p.minute}`)}`;
};

function assigneeOptions(selected, anyone = isManager()) {
  if (!anyone) return `<option value="${esc(state.me.id)}">${esc(state.me.full_name)} (me)</option>`;
  const me = state.me;
  const active = state.profiles.filter((p) => p.active && p.id !== me.id);
  const opt = (p) => `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.full_name)}${p.title ? ', ' + esc(p.title) : ''}</option>`;
  const mine = active.filter((p) => p.manager_id === me.id);
  const dept = active.filter((p) => !mine.includes(p) && me.department_id && p.department_id === me.department_id);
  const rest = active.filter((p) => !mine.includes(p) && !dept.includes(p));
  const groups = new Map();
  rest.forEach((p) => {
    const key = p.department_id ? (p.team_id ? `${deptName(p.department_id)} · ${teamName(p.team_id)}` : deptName(p.department_id)) : 'Other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  });
  const byName = (x, y) => x.full_name.localeCompare(y.full_name);
  return `<option value="" ${selected ? '' : 'selected'} disabled>Choose a person…</option>`
    + (mine.length ? `<optgroup label="Reports to you">${mine.sort(byName).map(opt).join('')}</optgroup>` : '')
    + (dept.length ? `<optgroup label="${esc(deptName(me.department_id))}">${dept.sort(byName).map(opt).join('')}</optgroup>` : '')
    + [...groups.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([k, ps]) => `<optgroup label="${esc(k)}">${ps.sort(byName).map(opt).join('')}</optgroup>`).join('')
    + `<optgroup label="Me"><option value="${esc(me.id)}" ${selected === me.id ? 'selected' : ''}>${esc(me.full_name)} (me, personal task)</option></optgroup>`;
}

function linkRow(l = { label: '', url: '' }) {
  return `<div class="link-row"><input class="input" placeholder="Name" aria-label="Link name" data-l="label" value="${esc(l.label)}">
    <input class="input" placeholder="https://…" data-l="url" value="${esc(l.url)}" inputmode="url">
    <button type="button" class="icon-btn" data-rm aria-label="Remove link">${icon.x(16)}</button></div>`;
}

// Unsaved new-task input is kept as a draft in this browser, so a stray click
// outside the form (or Esc, or a refresh) never loses what was typed.
const draftKey = () => 'taskflow-task-draft-' + (state.me?.id || 'anon');
function readTaskDraft() {
  try { const d = JSON.parse(localStorage.getItem(draftKey()) || 'null'); return d && typeof d === 'object' ? d : null; } catch { return null; }
}
function writeTaskDraft(d) { try { if (d) localStorage.setItem(draftKey(), JSON.stringify(d)); else localStorage.removeItem(draftKey()); } catch {} }
const draftHasContent = (d) => !!(d && ((d.title || '').trim() || (d.description || '').trim() || (d.links || []).some((l) => (l.url || l.label || '').trim()) || (d.attendees || []).length));

// Duplicate: open a New task form filled in from an existing task, ready to tweak and create.
// Status starts over; remarks, history and reminders are not copied.
function duplicateTask(t) {
  if (!t) return;
  const meeting = isMeeting(t) && canCreateMeeting();
  const copy = {
    title: ('Copy of ' + t.title.replace(/^(Copy of )+/i, '')).slice(0, 200),
    description: t.description || '',
    priority: t.priority || 'medium',
    status: 'not_started',
    due_date: t.due_date || '',
    due_time: t.due_time || '',
    repeat: t.repeat || '',
    links: (t.links || []).map((l) => ({ label: l.label || '', url: l.url || '' })),
    platform_id: t.platform_id || null,
    assigned_to: !isManager() && !canPlan(projectOf(t.project_id)) ? state.me.id : isMeeting(t) ? '' : (t.assigned_to || ''),
    task_type: meeting ? 'meeting' : 'task',
    attendees: meeting ? (t.attendees || []).filter((id) => id !== state.me.id) : [],
  };
  if (canPlan(projectOf(t.project_id))) Object.assign(copy, { project_id: t.project_id, parent_id: t.parent_id || null, start_date: t.start_date || null });
  if (Array.isArray(t.repeat_days)) copy.repeat_days = [...t.repeat_days];
  openTaskEditor(null, copy, { duplicate: true });
}

function openTaskEditor(t = null, prefill = {}, opts = {}) {
  const editing = !!t;
  const dup = !editing && !!opts.duplicate;
  const draft = editing || dup ? null : readTaskDraft();
  const restored = draftHasContent(draft);
  const blank = { title: '', description: '', priority: 'medium', status: 'not_started', due_date: '', links: [], platform_id: null, assigned_to: isManager() ? '' : state.me.id, task_type: 'task', attendees: [] };
  if (restored && draft.task_type === 'meeting' && !canCreateMeeting()) draft.task_type = 'task';
  if (restored && !isManager()) draft.assigned_to = state.me.id;
  const data = t ? { ...t, ...prefill } : { ...blank, ...(restored ? draft : {}), ...prefill };
  const lockRepeat = editing && t.created_by !== state.me.id && !isAdmin();
  const days = new Set(repeatDays({ repeat: 'weekly', repeat_days: data.repeat_days }) || [isoDow(data.due_date)]);
  let daysTouched = !!(data.repeat_days && data.repeat_days.length);
  let kind = isMeeting(data) ? 'meeting' : 'task';
  const proj = projectOf(data.project_id), anyone = isManager() || canPlan(proj);   // project tasks: a start and an end date, no repeat
  let startOn = data.start_date || '';
  const showType = !proj && (isMeeting(data) || canCreateMeeting());
  const attendees = new Set(data.attendees || []);
  const newHead = (m) => dup ? (m ? 'Duplicate meeting' : 'Duplicate task') : (m ? 'New meeting' : 'New task');
  openSheet(`${sheetHead(editing ? (kind === 'meeting' ? 'Edit meeting' : 'Edit task') : newHead(kind === 'meeting'))}
    <form id="task-form" novalidate><div class="sheet-body">
      <div class="error on-top" id="t-error" role="alert">${esc(opts.error || '')}</div>
      ${dup ? `<div class="draft-note">${icon.copy(15)}<span>Copied from another task. Change anything you need, then create it.</span></div>` : ''}
      ${restored ? `<div class="draft-note" id="draft-note">${icon.clock(15)}<span>Picked up where you left off${draft.saved_at ? ` · saved ${esc(fmtDateTime(draft.saved_at))}` : ''}</span><button type="button" class="draft-discard" id="draft-discard">Start fresh</button></div>` : ''}
      ${showType ? `<div class="field">
        <div class="segmented kind-seg" role="radiogroup" aria-label="Type">
          <button type="button" role="radio" data-kind="task" class="${kind === 'task' ? 'active' : ''}" aria-checked="${kind === 'task'}">Task</button>
          <button type="button" role="radio" data-kind="meeting" class="${kind === 'meeting' ? 'active' : ''}" aria-checked="${kind === 'meeting'}" ${canCreateMeeting() || kind === 'meeting' ? '' : 'disabled'}>Meeting</button>
        </div></div>` : ''}
      <div class="field"><label for="t-title">Title</label><input class="input" id="t-title" maxlength="200" placeholder="${kind === 'meeting' ? 'What is the meeting about?' : 'What needs to be done?'}" value="${esc(data.title)}" required></div>
      ${editing ? `<div class="field"><label id="t-status-l">Work status</label>
        <div class="st-seg" role="radiogroup" aria-labelledby="t-status-l">${STATUSES.map((x) => `<button type="button" role="radio" aria-checked="${x.id === data.status}" class="st-opt tone-${x.tone} ${x.id === data.status ? 'on' : ''}" data-st="${x.id}">${x.label}</button>`).join('')}</div></div>` : ''}
      <input type="hidden" id="t-status" value="${esc(data.status)}">
      <div class="field"><label for="t-desc">Description</label><textarea class="textarea" id="t-desc" rows="3" placeholder="Anything they need to know">${esc(data.description)}</textarea></div>
      <div class="field" id="meet-field" style="display:none"><label>People in this meeting</label>
        <div class="tag-chips" id="t-people"></div>
        <button type="button" class="btn ghost sm" id="t-add-people" style="justify-self:start">${icon.plus(14)} Add people</button>
        <span class="small muted">They see this meeting in their own list and can add remarks. Only you can change it or mark it complete.</span></div>
      <div class="row ap-row"><div class="field" id="assignee-field"><label for="t-assignee">Assign to</label>
        <select class="select" id="t-assignee" ${anyone ? '' : 'disabled'}>${assigneeOptions(data.assigned_to, anyone)}</select>
        ${anyone ? '' : '<span class="small muted">Team members can add tasks for themselves. Managers can assign to anyone.</span>'}</div>
      <div class="field" id="plat-field" hidden></div></div>
      <div class="field"><label id="t-prio-l">Priority</label>
        <div class="st-seg" role="radiogroup" aria-labelledby="t-prio-l">${PRIORITIES.map((p) => `<button type="button" role="radio" aria-checked="${p.id === data.priority}" class="st-opt tone-${p.tone} ${p.id === data.priority ? 'on' : ''}" data-pr="${p.id}">${p.label}</button>`).join('')}</div>
        <input type="hidden" id="t-prio" value="${esc(data.priority)}"></div>
      <div class="row">
        <div class="field"><label id="t-due-l">${proj ? 'Dates' : kind === 'meeting' ? 'Meeting date' : 'Due date'}</label><input type="hidden" id="t-due" value="${esc(data.due_date || '')}"></div>
        <div class="field"><label>Time</label><input type="hidden" id="t-time" value="${esc(data.due_time || '')}"><div data-timepick></div></div>
      </div>
      <div class="field" ${proj ? 'hidden' : ''}><label for="t-repeat">Repeat</label>
        <select class="select" id="t-repeat" ${lockRepeat ? 'disabled' : ''}>
          <option value="">Doesn't repeat</option>${Object.entries(REPEATS).map(([k, v]) => `<option value="${k}" ${data.repeat === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select>
        <div class="day-chips" id="t-days-field" role="group" aria-label="Repeat every week on" ${data.repeat === 'weekly' ? '' : 'hidden'}>${WEEKDAYS.map(([n, l]) => `<button type="button" class="day-chip ${days.has(n) ? 'on' : ''}" data-day="${n}" aria-pressed="${days.has(n)}" ${lockRepeat ? 'disabled' : ''}>${l}</button>`).join('')}</div>
        <span class="small muted" id="t-repeat-hint"></span></div>
      <div class="field" id="links-field" ${(data.links || []).length ? '' : 'hidden'}><label>Links</label>
        <div id="links">${(data.links || []).map(linkRow).join('')}</div></div>
      <div data-reminders ${t && nextReminder(t) ? '' : 'hidden'}></div>
      <div class="more-row"><button type="button" class="btn" id="add-link">${icon.link(16)}Add link</button><button type="button" class="btn" id="add-rem" ${state.remindersReady && !(t && nextReminder(t)) ? '' : 'hidden'}>${icon.bell(16)}Set reminder</button></div>
    </div>
    <div class="sheet-foot">
      <span class="foot-note" id="t-foot" aria-live="polite"></span><span class="grow"></span>
      <button type="button" class="btn" ${editing || dup ? 'data-close' : 'data-cancel-draft'}>Cancel</button>
      <button type="submit" class="btn primary" id="t-submit">${editing ? 'Save changes' : kind === 'meeting' ? 'Create meeting' : 'Create task'}</button>
    </div></form>`, (ov) => {
    if (proj) mountSpanInput($('#t-due', ov), () => startOn, (v) => { startOn = v; }); else mountDateInput($('#t-due', ov));
    let drafted = restored;
    // Platform picker follows the assignee's department; hidden when that department has none.
    let chosenPlat = data.platform_id || '';
    let rem = null;
    // Draft auto-save (new tasks only). Switched on once the form is fully built.
    let draftOn = false;
    let draftTimer = 0;
    const saveDraft = () => {
      if (editing || dup || !draftOn) return;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(() => {
        if (!draftOn) return;
        const d = snapshotDraft();
        const has = draftHasContent(d);
        writeTaskDraft(has ? d : null);
        drafted = has; footNote();
      }, 250);
    };
    function snapshotDraft() {
        return {
          task_type: kind,
          title: $('#t-title', ov).value,
          description: $('#t-desc', ov).value,
          status: $('#t-status', ov).value,
          assigned_to: $('#t-assignee', ov).value,
          priority: $('#t-prio', ov).value,
          due_date: $('#t-due', ov).value,
          due_time: $('#t-time', ov).value,
          repeat: $('#t-repeat', ov).value,
          repeat_days: $('#t-repeat', ov).value === 'weekly' ? [...days] : null,
          platform_id: chosenPlat || null,
          attendees: [...attendees],
          links: $$('.link-row', ov).map((r) => ({ label: $('[data-l=label]', r).value, url: $('[data-l=url]', r).value })),
          saved_at: new Date().toISOString(),
        };
    }
    const assigneeId = () => kind === 'meeting' ? (editing ? t.created_by : state.me.id) : ((anyone ? $('#t-assignee', ov).value : state.me.id) || null);
    // Bottom left: who hears about it, or that the draft is kept.
    const footNote = () => {
      const who = kind === 'meeting' ? [...attendees].map(person) : [person(assigneeId())].filter((p) => p.active && p.id !== state.me.id);
      const same = editing && kind !== 'meeting' && assigneeId() === t.assigned_to;
      $('#t-foot', ov).textContent = who.length && !same ? `${who.length === 1 ? who[0].full_name.split(' ')[0] : `${who.length} people`} will be notified` : !editing && !dup && drafted ? 'Draft saved' : '';
    };
    const renderPlat = () => {
      const box = $('#plat-field', ov);
      const assignee = person(assigneeId() || data.assigned_to);
      const opts = platformsFor(assignee.department_id, data.platform_id);
      if (!opts.some((o) => o.id === chosenPlat)) chosenPlat = '';
      box.hidden = !opts.length;
      box.innerHTML = opts.length ? `<label for="t-plat">Platform</label>
        <select class="select" id="t-plat">
          <option value="" ${chosenPlat ? '' : 'selected'}>None</option>
          ${opts.map((o) => `<option value="${esc(o.id)}" ${o.id === chosenPlat ? 'selected' : ''}>${esc(o.name)}${o.archived ? ' (removed)' : ''}</option>`).join('')}
        </select>` : '';
      $('#t-plat', box)?.addEventListener('change', (e) => { chosenPlat = e.target.value; });
    };
    renderPlat();
    // Meeting: pick the people; Task: pick the assignee.
    const drawPeople = () => {
      const box = $('#t-people', ov);
      box.innerHTML = [...attendees].map(person).map((pp) => `<span class="tag-chip">${avatar(pp, 'sm')}${esc(pp.full_name)}<button type="button" data-unpeople="${esc(pp.id)}" aria-label="Remove ${esc(pp.full_name)}">${icon.x(12)}</button></span>`).join('');
      $$('[data-unpeople]', box).forEach((b) => b.addEventListener('click', () => { attendees.delete(b.dataset.unpeople); drawPeople(); }));
      $('#t-add-people', ov).innerHTML = `${icon.plus(14)} ${attendees.size ? 'Add more people' : 'Add people'}`;
      saveDraft();
    };
    $('#t-add-people', ov).addEventListener('click', (e) => {
      const owner = assigneeId();
      const pool = state.profiles.filter((pp) => pp.active && pp.id !== owner && !attendees.has(pp.id)).sort((a, b) => a.full_name.localeCompare(b.full_name));
      if (!pool.length) return toast('Everyone is already added', '', 'blue', icon.people);
      openMenu(e.currentTarget, pool.map((pp) => ({ label: pp.full_name, hint: orgLine(pp, pp.title || roleLabel(pp.role)), ic: false,
        onClick: () => { attendees.add(pp.id); clearFormError(ov); drawPeople(); } })), { title: 'Add to meeting', search: true, minWidth: 300 });
    });
    const applyKind = () => {
      const m = kind === 'meeting';
      $('#meet-field', ov).style.display = m ? '' : 'none';
      $('#assignee-field', ov).style.display = m ? 'none' : '';
      $('#t-due-l', ov).textContent = proj ? 'Dates' : m ? 'Meeting date' : 'Due date';
      $('#t-title', ov).placeholder = m ? 'What is the meeting about?' : 'What needs to be done?';
      if (!editing) { $('#t-submit', ov).textContent = m ? 'Create meeting' : 'Create task'; $('.sheet-head h2', ov).textContent = newHead(m); }
      $$('[data-kind]', ov).forEach((b) => { const on = b.dataset.kind === kind; b.classList.toggle('active', on); b.setAttribute('aria-checked', String(on)); });
      drawPeople(); renderPlat(); rem?.redraw(); footNote();
    };
    $$('[data-kind]', ov).forEach((b) => b.addEventListener('click', () => { kind = b.dataset.kind; clearFormError(ov); applyKind(); }));
    // Status and priority: a row of coloured buttons, each driving a hidden field.
    $$('.st-seg', ov).forEach((seg) => {
      const bs = $$('.st-opt', seg);
      bs.forEach((b) => b.addEventListener('click', () => {
        $(b.dataset.st ? '#t-status' : '#t-prio', ov).value = b.dataset.st || b.dataset.pr;
        bs.forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); });
      }));
      seg.addEventListener('keydown', (e) => {
        if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(e.key)) return; e.preventDefault();
        const n = bs[(bs.indexOf(document.activeElement) + (/Right|Down/.test(e.key) ? 1 : -1) + bs.length) % bs.length]; n.focus(); n.click();
      });
    });
    const repeatHint = () => {
      const rp = $('#t-repeat', ov).value;
      $('#t-days-field', ov).hidden = rp !== 'weekly';
      if (rp !== 'weekly') { $('#t-repeat-hint', ov).textContent = rp ? 'Next one is created when this is completed.' : ''; return; }
      const d = [...days].sort((a, b) => a - b);
      const due = $('#t-due', ov).value;
      const off = due && !d.includes(isoDow(due));
      $('#t-repeat-hint', ov).textContent = off
        ? `Will be due ${fmtDay(nextOnDays(due, d))}, the next ${dayNames(d, ' or ')}.`
        : `Next one is created on the next ${dayNames(d, ' or ')} when this is completed.`;
    };
    // Until a day is picked by hand, the day follows the due date.
    const syncDaysToDue = () => {
      if (daysTouched) return;
      days.clear(); days.add(isoDow($('#t-due', ov).value));
      $$('.day-chip', ov).forEach((b) => { const on = days.has(+b.dataset.day); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    };
    $('#t-repeat', ov).addEventListener('change', () => { syncDaysToDue(); repeatHint(); });
    $$('.day-chip', ov).forEach((b) => b.addEventListener('click', () => {
      const n = +b.dataset.day;
      const due = $('#t-due', ov).value;
      if (!daysTouched && !due) days.clear();   // today's weekday was only a suggestion
      if (days.has(n) && days.size === 1) return;  // keep at least one day
      if (days.has(n)) days.delete(n); else days.add(n);
      daysTouched = true;
      $$('.day-chip', ov).forEach((x) => { const on = days.has(+x.dataset.day); x.classList.toggle('on', on); x.setAttribute('aria-pressed', String(on)); });
      // The due date moves along to a picked day, so a "Mon" repeat is really due on a Monday.
      if (!due || !days.has(isoDow(due))) { $('#t-due', ov).value = nextOnDays(due > localToday() ? due : localToday(), [...days]); rem?.redraw(); }
      repeatHint(); saveDraft();
    }));
    repeatHint();
    mountTimePicker($('[data-timepick]', ov), $('#t-time', ov));
    rem = mountReminders($('[data-reminders]', ov), {
      task: t, getDue: () => ({ date: $('#t-due', ov).value || ($('#t-time', ov).value ? localToday() : ''), time: $('#t-time', ov).value }),
      needDue: () => {
        if (!$('#t-due', ov).value) $('#t-due', ov).value = localToday();
        if (!$('#t-time', ov).value) { const n = new Date(Date.now() + 60 * 60e3); $('#t-time', ov).value = `${String(n.getHours()).padStart(2, '0')}:00`; }
        $('#t-time', ov).dispatchEvent(new Event('change'));
        const ti = $('.tp-btn', ov); ti.classList.add('flash'); setTimeout(() => ti.classList.remove('flash'), 1400);
        toast('Due time set to ' + fmtTime($('#t-time', ov).value) + ' today', 'Change the date or time if needed; the reminder follows it.', 'blue', icon.clock);
      },
      assigneeId, chosen: opts.reminders,
    });
    if (opts.reminders?.sel.offsets.size || opts.reminders?.sel.customs.length) { $('[data-reminders]', ov).hidden = false; $('#add-rem', ov).hidden = true; }
    applyKind();
    $('#t-assignee', ov).addEventListener('change', () => { renderPlat(); rem.redraw(); footNote(); });
    ['#t-due', '#t-time'].forEach((sel) => ['change', 'input'].forEach((ev) => $(sel, ov).addEventListener(ev, () => {
      // Picking a time with no date means today.
      if (sel === '#t-time' && $('#t-time', ov).value && !$('#t-due', ov).value) $('#t-due', ov).value = localToday();
      syncDaysToDue(); repeatHint();
      rem.redraw();
    })));
    const linksEl = $('#links', ov);
    const bindRm = () => $$('[data-rm]', linksEl).forEach((b) => { b.onclick = () => { b.closest('.link-row').remove(); $('#links-field', ov).hidden = !linksEl.children.length; saveDraft(); }; });
    bindRm();
    $('#add-rem', ov).addEventListener('click', (e) => { $('[data-reminders]', ov).hidden = false; e.currentTarget.hidden = true; });
    $('#add-link', ov).addEventListener('click', () => { $('#links-field', ov).hidden = false; linksEl.insertAdjacentHTML('beforeend', linkRow()); bindRm(); $$('[data-l="label"]', linksEl).pop().focus(); });
    if (!editing && !dup) {
      ['input', 'change'].forEach((ev) => $('#task-form', ov).addEventListener(ev, saveDraft));
      $$('[data-kind], .st-opt', ov).forEach((b) => b.addEventListener('click', saveDraft));
      // Closing by outside click, Esc or the X keeps the draft. Cancel throws it away, with an Undo.
      $('[data-cancel-draft]', ov)?.addEventListener('click', () => {
        clearTimeout(draftTimer); draftOn = false; ov._onDismiss = null;
        const kept = readTaskDraft();
        closeSheet();
        if (!draftHasContent(kept)) return;
        writeTaskDraft(null);
        toast('Draft discarded', '', 'blue', icon.info, { ms: 3000, action: 'Undo', onAction: () => { writeTaskDraft(kept); openTaskEditor(); } });
      });
      // Clicking outside (or Esc / X) with a title filled in creates the task right away, so it shows up as a card.
      ov._onDismiss = () => autoCreate();
      $('#draft-discard', ov)?.addEventListener('click', () => {
        clearTimeout(draftTimer); draftOn = false;
        writeTaskDraft(null);
        openTaskEditor(null, prefill);
      });
      draftOn = true;
    }
    // Reads the form into a task payload. auto = saving on close: fill in safe defaults instead of stopping.
    const buildPayload = (auto = false) => {
      let links = $$('.link-row', linksEl).map((r) => ({ label: $('[data-l=label]', r).value.trim(), url: normalizeUrl($('[data-l=url]', r).value) })).filter((l) => l.url);
      const bad = links.find((l) => !safeUrl(l.url));
      if (auto) links = links.filter((l) => safeUrl(l.url));
      const payload = {
        title: $('#t-title', ov).value.trim(),
        description: $('#t-desc', ov).value.trim(),
        assigned_to: assigneeId(),
        priority: $('#t-prio', ov).value,
        due_date: $('#t-due', ov).value || ($('#t-time', ov).value ? localToday() : null),
        due_time: $('#t-time', ov).value || null,
        status: $('#t-status', ov).value,
        links,
      };
      // Only send platform_id when platforms exist, so databases without migration 006 keep working.
      if (state.platforms.length || data.platform_id) payload.platform_id = chosenPlat || null;
      if (!state.remindersReady && !payload.due_time) delete payload.due_time;  // database not updated yet
      const rp = $('#t-repeat', ov).value || null;
      if (repeatReady() || rp) payload.repeat = rp;
      const rd = rp === 'weekly' ? [...days].sort((a, b) => a - b) : null;
      if (rd || repeatDaysReady()) payload.repeat_days = rd;
      if (proj) Object.assign(payload, { start_date: startOn || payload.due_date || null, ...(editing ? {} : { project_id: proj.id, parent_id: data.parent_id || null }) });
      const held = fixedDays({ repeat: rp, repeat_days: rd });
      if (rp && !payload.due_date) payload.due_date = localToday();
      if (held) payload.due_date = nextOnDays(payload.due_date, held);
      if (kind === 'meeting' || (meetingsReady() && 'task_type' in data)) { payload.task_type = kind; payload.attendees = kind === 'meeting' ? [...attendees] : []; }
      if (auto && !payload.assigned_to) payload.assigned_to = state.me.id;
      if (!payload.title) return { payload, error: kind === 'meeting' ? 'Give the meeting a title.' : 'Give the task a title.', focus: '#t-title' };
      if (kind === 'meeting' && !attendees.size) return { payload, error: 'Add at least one person to the meeting.', focus: '#t-add-people' };
      if (!payload.assigned_to) return { payload, error: 'Choose who this task is for.', focus: '#t-assignee' };
      if (bad && !auto) return { payload, error: `"${bad.url}" is not a valid link.` };
      return { payload };
    };
    let creating = false;
    const autoCreate = async () => {
      if (editing || creating) return;
      clearTimeout(draftTimer);
      const { payload, error } = buildPayload(true);
      if (error) {
        // Not enough to make a task yet (no title, or a meeting with nobody in it): keep it as a draft instead.
        const d = snapshotDraft();
        writeTaskDraft(draftHasContent(d) ? d : null);
        if (draftHasContent(d)) toast('Kept as a draft', error.replace(/\.$/, '') + ' to create it. Open New task to continue.', 'blue', icon.clock, { ms: 3000 });
        return;
      }
      creating = true; draftOn = false;
      const kept = snapshotDraft();
      writeTaskDraft(null);
      const { row, saved } = createTask(payload);
      setTimeout(route);
      toast(isMeeting(row) ? 'Meeting saved' : 'Task saved', row.assigned_to === state.me.id ? 'Created when you closed the form.' : `Created for ${person(row.assigned_to).full_name} when you closed the form.`, 'green', icon.check, {
        ms: 3500, action: 'Undo', onAction: async () => {
          const gone = removeTask(row.id);
          if (kept) writeTaskDraft(kept);
          route(); openTaskEditor();
          try { await gone; } catch (ex) { fail(ex); updateCounts(); }
        },
      });
      try { await rem.save(await saved); redrawQuietly(); } catch (ex) {
        if (kept && !draftHasContent(readTaskDraft())) writeTaskDraft(kept);
        notSaved(ex, isMeeting(row) ? 'Meeting not created' : 'Task not created', (error) => openTaskEditor(null, kept || {}, { ...opts, error }));
      }
    };
    $('#task-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (creating) return;   // a double click
      const { payload, error, focus } = buildPayload();
      clearFormError(ov);
      if (error) return formError(ov, '#t-error', error, focus);
      // The form closes and the change shows right away. If saving fails, the form comes back as it was.
      creating = true; draftOn = false; clearTimeout(draftTimer); ov._onDismiss = null;
      const form = snapshotDraft(), reminders = rem.chosen();
      if (editing) {
        const saved = saveTask(t.id, payload);
        closeSheet(); route();
        try {
          const u = await saved;
          if (u.status === 'completed') completeLinkedTodos(t.id).then(updateCounts);
          await rem.save(u);
          toast(kind === 'meeting' ? 'Meeting updated' : 'Task updated', '', 'blue', icon.check);
          redrawQuietly();
        } catch (ex) { notSaved(ex, kind === 'meeting' ? 'Meeting not updated' : 'Task not updated', (error) => { const x = byId(state.tasks, t.id); if (x) openTaskEditor(x, payload, { error, reminders }); }); }
        return;
      }
      if (!dup) writeTaskDraft(null);
      const { row, saved } = createTask(payload);
      closeSheet();
      if (!isMeeting(row) && row.assigned_to !== state.me.id && location.hash === '#/tasks' && isManager()) location.hash = '#/assigned'; else route();
      try {
        const n = await saved;
        const later = isUpcomingRepeat(n) ? ` It shows in the list from ${fmtDate(n.due_date)}, and on the Calendar now.` : '';
        if (isMeeting(n)) toast('Meeting created', `Added to the list of ${namesLine(attendeesOf(n))}.${later}`, 'green', icon.people);
        else toast('Task created', (n.assigned_to === state.me.id ? (later ? 'Repeats are added to your list on the day they\'re due.' : 'Added to your list.') : `Assigned to ${person(n.assigned_to).full_name}.`) + later, 'green', icon.check);
        await rem.save(n);
        redrawQuietly();
      } catch (ex) {
        if (!dup && !proj && !draftHasContent(readTaskDraft()) && !$('#task-form')) writeTaskDraft(form);
        const { project_id = null, parent_id = null, start_date = null } = payload;
        notSaved(ex, isMeeting(row) ? 'Meeting not created' : 'Task not created', (error) => openTaskEditor(null, { ...form, ...(proj ? { project_id, parent_id, start_date } : {}) }, { ...opts, error, reminders }));
      }
    });
  });
}
// A save from a form that is already closed did not go through: open the form again with the reason on top,
// or offer that when something else is open by now.
function notSaved(ex, title, reopen) {
  if (ex?.quiet) return;
  const why = ex?.message || String(ex);
  route();
  if (!$('.overlay, .confirm-ov, .fmenu') && !typingInPage()) reopen(`${title}. ${why}`);
  else toast(title, why, 'red', icon.info, { ms: 12000, action: 'Open form', onAction: () => reopen(`${title}. ${why}`) });
}
const redrawQuietly = () => { if (!$('.overlay, .fmenu, .pl-bar.dragging') && !typingInPage() && drawnAs !== drawing()) redrawPage(); };
// Form errors show in a red bar at the top of the form, with the field they are about outlined.
function formError(ov, sel, text, field = '') {
  $(sel, ov).textContent = text;
  const el = field && $(field, ov); if (!el) return;
  el.closest('.field')?.classList.add('bad');
  (el.matches('select.xsel-native') ? el.nextElementSibling : el).focus();
}
function clearFormError(ov) {
  $$('.error.on-top', ov).forEach((e) => { e.textContent = ''; });
  $$('.field.bad', ov).forEach((f) => f.classList.remove('bad'));
}
['input', 'change'].forEach((ev) => document.addEventListener(ev, (e) => { const f = e.target.closest?.('.overlay form'); if (f && $('.error.on-top', f)?.textContent) clearFormError(f); }));

// =====================================================================
//  Bulk import from a Google Sheet / Excel / CSV
// =====================================================================
// Reads the sheet the team already keeps (S.NO, Task Name, Platform, Priority,
// Start Date, End Date, Work Status, Remark), shows a preview, then creates
// every row as a task in one go (import_tasks in migration 016).
const IMPORT_MAX = 500;
const normKey = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const IMPORT_COLS = [
  ['sno', /^(s ?no|sr ?no|sl ?no|serial( no)?|no|#)$/],
  ['title', /^(task( name| title)?|title|name|activity|work|task details)$/],
  ['platform', /^(platform|channel|marketplace|market place)s?$/],
  ['priority', /^priority$/],
  ['start', /^(start( date)?|from|begin date|date)$/],
  ['due', /^(end( date)?|due( date)?|deadline|target( date)?|till|to|finish date)$/],
  ['status', /^((work|task) )?status$/],
  ['remark', /^(remarks?|notes?|comments?)$/],
  ['description', /^(description|details)$/],
];
// The column order of the team's sheet, used when the header row was not copied.
const SHEET_ORDER = ['sno', 'title', 'platform', 'priority', 'start', 'due', 'status', 'remark'];

// Tab or comma separated text, with "quoted" cells (Google Sheets quotes cells that hold line breaks).
function parseDelimited(text) {
  const firstLine = text.split(/\r?\n/, 1)[0];
  const delim = firstLine.includes('\t') ? '\t' : firstLine.includes(',') ? ',' : '\t';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Sheet dates like "5-Aug-2026", "05/08/2026" (day first), "2026-08-05" or an Excel day number → "2026-08-05".
function parseSheetDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return { iso: null };
  const ok = (y, m, d) => {
    y = +y; if (y < 100) y += 2000;
    const dt = new Date(Date.UTC(y, m - 1, +d));
    if (dt.getUTCMonth() !== m - 1 || y < 2000 || y > 2100) return { iso: null, bad: true };
    return { iso: dt.toISOString().slice(0, 10) };
  };
  const mon = (w) => MONTHS.indexOf(String(w).slice(0, 3).toLowerCase()) + 1;
  let m;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return ok(m[1], +m[2], m[3]);
  if ((m = s.match(/^(?:[a-z]+,?\s+)?(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]+([a-z]{3,})[\s\-/.,]+(\d{2,4})$/i)) && mon(m[2])) return ok(m[3], mon(m[2]), m[1]);
  if ((m = s.match(/^(?:[a-z]+,?\s+)?([a-z]{3,})[\s\-/.]+(\d{1,2})(?:st|nd|rd|th)?[\s,\-/.]+(\d{2,4})$/i)) && mon(m[1])) return ok(m[3], mon(m[1]), m[2]);
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/))) {
    // India writes the day first; switch only when that cannot be right (e.g. 08/25/2026).
    return +m[2] > 12 && +m[1] <= 12 ? ok(m[3], +m[1], m[2]) : ok(m[3], +m[2], m[1]);
  }
  if (/^\d{5}(\.\d+)?$/.test(s) && +s > 36000 && +s < 73000) {  // Excel serial day
    return { iso: new Date(Date.UTC(1899, 11, 30) + Math.floor(+s) * 864e5).toISOString().slice(0, 10) };
  }
  return { iso: null, bad: true };
}
function parseSheetStatus(v) {
  const s = normKey(v);
  if (!s) return { id: 'not_started' };
  if (/^(not started|not yet|yet to start|pending|to do|todo|open|new|planned|not done)/.test(s)) return { id: 'not_started' };
  if (/^(complete|completed|done|finished|closed|delivered|resolved|live)\b/.test(s) || s === 'complete') return { id: 'completed' };
  if (/hold|paus|block|wait|stuck/.test(s)) return { id: 'on_hold' };
  if (/progress|wip|ongoing|working|started|doing|running|active/.test(s)) return { id: 'in_progress' };
  return { id: 'not_started', unknown: true };
}
function parseSheetPriority(v) {
  const s = normKey(v);
  if (!s) return { id: 'medium' };
  if (/^(urgent|critical|highest|asap|p0|top)/.test(s)) return { id: 'urgent' };
  if (/^(high|p1|important)/.test(s)) return { id: 'high' };
  if (/^(medium|normal|mid|moderate|average|p2)/.test(s)) return { id: 'medium' };
  if (/^(low|lowest|minor|p3|p4)/.test(s)) return { id: 'low' };
  return { id: 'medium', unknown: true };
}
// Typo-tolerant match ("Flipakrt" → "Flipkart"): edit distance with swapped letters counting as one.
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
const squash = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function similarName(a, b) {
  const x = squash(a), y = squash(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const n = Math.max(x.length, y.length);
  if (n >= 5 && editDistance(x, y) <= (n >= 10 ? 2 : 1)) return true;
  // "Swiggy Instamart" ↔ "Instamart"
  const [s, l] = x.length < y.length ? [x, y] : [y, x];
  return s.length >= 5 && l.includes(s);
}

// Usual spellings, so a typo in the sheet ("Flipakrt") doesn't become a new platform name.
const KNOWN_PLATFORMS = ['Amazon', 'Flipkart', 'Myntra', 'Meesho', 'Nykaa', 'Ajio', 'Jiomart', 'Blinkit', 'Zepto', 'Swiggy Instamart', 'BigBasket',
  'Tata Cliq', 'Snapdeal', 'FirstCry', 'Purplle', 'Shopify', 'D2C', 'Meta', 'Facebook', 'Instagram', 'Google', 'YouTube', 'Website', 'Other'];
const tidyPlatformName = (name) => KNOWN_PLATFORMS.find((k) => squash(k) === squash(name)) || KNOWN_PLATFORMS.find((k) => similarName(k, name) && squash(k).length >= squash(name).length - 2) || name;

// Rows of cells → { rows, cols, headerFound }
function readSheetRows(grid) {
  grid = grid.map((r) => r.map((c) => String(c ?? '').trim())).filter((r) => r.some((c) => c));
  let header = -1, map = null;
  for (let i = 0; i < Math.min(grid.length, 6) && header < 0; i++) {
    const m = {};
    grid[i].forEach((c, j) => { const k = normKey(c); const hit = IMPORT_COLS.find(([key, re]) => re.test(k) && !(key in m)); if (hit) m[hit[0]] = j; });
    if ('title' in m && Object.keys(m).length >= 2) { header = i; map = m; }
  }
  if (!map) {
    // No header copied: assume the team's sheet order (or the same order without S.NO).
    const first = grid[0] || [];
    const order = /^\d+$/.test(first[0] || '') ? SHEET_ORDER : SHEET_ORDER.slice(1);
    map = Object.fromEntries(order.map((k, j) => [k, j]));
  }
  const body = grid.slice(header + 1);
  const get = (r, k) => (k in map ? r[map[k]] ?? '' : '');
  const rows = body.map((r, i) => {
    const title = get(r, 'title');
    const st = parseSheetStatus(get(r, 'status')), pr = parseSheetPriority(get(r, 'priority'));
    const sd = parseSheetDate(get(r, 'start')), dd = parseSheetDate(get(r, 'due'));
    const issues = [];
    if (!title) issues.push('No task name');
    if (sd.bad) issues.push(`Start date "${get(r, 'start')}" not understood`);
    if (dd.bad) issues.push(`End date "${get(r, 'due')}" not understood`);
    if (st.unknown) issues.push(`Status "${get(r, 'status')}" read as Not started`);
    if (pr.unknown) issues.push(`Priority "${get(r, 'priority')}" read as Medium`);
    if (sd.iso && dd.iso && dd.iso < sd.iso) issues.push('End date is before the start date');
    return { n: get(r, 'sno') || String(i + 1), title: title.slice(0, 200), platform: get(r, 'platform'), status: st.id, priority: pr.id,
      start_date: sd.iso, due_date: dd.iso, remark: get(r, 'remark'), description: get(r, 'description'),
      issues, skip: !title };
  }).filter((r) => r.title || r.platform || r.remark);
  return { rows, cols: map, headerFound: header >= 0 };
}

async function readImportFile(file) {
  if (/\.(csv|tsv|txt)$/i.test(file.name)) return parseDelimited(await file.text());
  await loadScript('js/vendor/xlsx.mini.min.js');
  const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  return window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
}
// A Google Sheets link → its CSV. Works when the sheet is shared as "Anyone with the link".
async function readSheetLink(url) {
  const m = String(url).match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/);
  if (!m) throw new Error('That is not a Google Sheets link. Copy the link from the address bar of the sheet.');
  const gid = (String(url).match(/[#&?]gid=(\d+)/) || [])[1];
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${m[1]}/gviz/tq?tqx=out:csv${gid ? `&gid=${gid}` : ''}`).catch(() => null);
  const text = res && res.ok ? await res.text() : '';
  if (!text || /^\s*<(!doctype|html)/i.test(text)) throw new Error('Could not open that sheet. In Google Sheets use Share → General access → "Anyone with the link", or copy the rows and paste them instead.');
  return parseDelimited(text);
}

// Remembers the last sheet link and start date on this device, so the next pull starts where the last one ended.
const impPref = (k, v) => {
  try { if (v === undefined) return localStorage.getItem('taskflow-import-' + k) || ''; localStorage.setItem('taskflow-import-' + k, v || ''); } catch {}
  return '';
};
const isoAddDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function openImport() {
  if (!canBulkImport()) return toast('Bulk import is turned off', 'Ask an admin to turn it on in Settings.', 'orange', icon.lock);
  let parsed = null;     // { rows, cols, headerFound }
  let platMap = {};      // squashed sheet name → 'id:<uuid>' | 'new:<name>' | ''
  const excluded = new Set();  // rows unticked in the preview
  let withDups = false, look = 'cards';
  const defaultTo = isManager() && location.hash === '#/assigned' ? '' : state.me.id;
  openSheet(`${sheetHead('Import tasks from a sheet')}
    <div class="sheet-body imp">
      <p class="small muted" style="margin:0">Each row becomes a task. Columns read: <b>Task Name</b>, Platform, Priority, Start Date, End Date (due date), Work Status and Remark. The header row helps but is not required.</p>
      <div class="segmented imp-tabs" role="tablist">
        <button type="button" class="active" data-src="paste">${icon.copy(15)} Paste rows</button>
        <button type="button" data-src="file">${icon.upload(15)} Upload file</button>
        <button type="button" data-src="link">${icon.link(15)} Sheet link</button>
      </div>
      <div data-pane="paste"><textarea class="textarea imp-paste" id="imp-paste" rows="5" placeholder="In Google Sheets select the rows (with the header row), press Ctrl+C, then paste here with Ctrl+V"></textarea></div>
      <div data-pane="file" hidden><label class="imp-drop" for="imp-file">${icon.upload(22)}<span><b>Choose an .xlsx or .csv file</b><small>In Google Sheets: File → Download → Microsoft Excel (.xlsx). The first tab is read.</small></span></label>
        <input type="file" id="imp-file" accept=".xlsx,.xlsm,.csv,.tsv,.txt" hidden></div>
      <div data-pane="link" hidden><div class="imp-link"><input class="input" id="imp-url" placeholder="https://docs.google.com/spreadsheets/d/…" inputmode="url">
        <button type="button" class="btn" id="imp-load">Load</button></div>
        <span class="small muted">The sheet must be shared as "Anyone with the link can view". The tab open in the link is read.</span></div>
      <div class="row imp-range">
        <div class="field"><label>Only rows from</label><input class="input" type="hidden" id="imp-from" value="${esc(impPref('from'))}"></div>
        <div class="field"><label>Till <span class="muted" style="font-weight:400">(optional)</span></label><input class="input" type="hidden" id="imp-till"></div>
      </div>
      <span class="small muted imp-range-hint">Rows are picked by their Start Date (or End Date when there is no start date). Leave empty to take every row.</span>
      <div class="field"><label for="imp-to">Assign all tasks to</label>
        <select class="select" id="imp-to" ${isManager() ? '' : 'disabled'}>${assigneeOptions(defaultTo)}</select></div>
      <div id="imp-preview"></div>
      <div class="error" id="imp-error"></div>
    </div>
    <div class="sheet-foot">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="button" class="btn primary" id="imp-go" disabled>Import</button>
    </div>`, (ov) => {
    ['#imp-from', '#imp-till'].forEach((sel) => mountDateInput($(sel, ov)));
    const err = $('#imp-error', ov), prev = $('#imp-preview', ov), go = $('#imp-go', ov);
    const assignee = () => person($('#imp-to', ov).value || '');
    if (impPref('url')) $('#imp-url', ov).value = impPref('url');
    // Which rows fall in the chosen dates, and which are already in TaskFlow.
    const rowDay = (r) => r.start_date || r.due_date;
    const classify = () => {
      const from = $('#imp-from', ov).value, till = $('#imp-till', ov).value, a = assignee();
      const have = new Set(state.tasks.filter((t) => t.assigned_to === a.id).map((t) => [squash(t.title), t.start_date || '', t.due_date || ''].join('|')));
      parsed.rows.forEach((r, i) => {
        r.i = i;
        const d = rowDay(r);
        r.outside = !!(from || till) && (!d || (from && d < from) || (till && d > till));
        r.dup = !!a.id && have.has([squash(r.title), r.start_date || '', r.due_date || ''].join('|'));
        r.take = !r.skip && !r.outside && (!r.dup || withDups) && !excluded.has(i);
      });
      return { from, till };
    };

    $$('[data-src]', ov).forEach((b) => b.addEventListener('click', () => {
      $$('[data-src]', ov).forEach((x) => x.classList.toggle('active', x === b));
      $$('[data-pane]', ov).forEach((p) => { p.hidden = p.dataset.pane !== b.dataset.src; });
      $(`[data-pane="${b.dataset.src}"] input:not([type=file]), [data-pane="${b.dataset.src}"] textarea`, ov)?.focus();
    }));

    // Platform choice for every distinct name in the sheet, based on the assignee's department.
    const buildPlatMap = () => {
      const dept = assignee().department_id;
      const existing = platformsFor(dept);
      const removed = state.platforms.filter((p) => dept && p.department_id === dept && p.archived);
      const counts = new Map();
      parsed.rows.forEach((r) => { if (r.platform && !r.outside) counts.set(r.platform, (counts.get(r.platform) || 0) + 1); });
      const names = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a));
      const next = {}; const newOnes = [];
      names.forEach((name) => {
        const key = squash(name);
        if (key in next) return;
        const hit = existing.find((p) => squash(p.name) === key) || existing.find((p) => similarName(p.name, name))
          || (canManagePlatforms(dept) ? removed.find((p) => squash(p.name) === key) : null);
        if (hit) { next[key] = hit.archived ? 'new:' + hit.name : 'id:' + hit.id; return; }
        const twin = newOnes.find((x) => similarName(x, name));
        const nice = twin || tidyPlatformName(name);
        next[key] = dept && canManagePlatforms(dept) ? 'new:' + nice : '';
        if (!twin) newOnes.push(nice);
      });
      // Keep choices the person already changed, when they still make sense.
      Object.keys(next).forEach((k) => { if (k in platMap && (platMap[k] === '' || platMap[k].startsWith('new:') || existing.some((p) => 'id:' + p.id === platMap[k]))) next[k] = platMap[k]; });
      platMap = next;
      return { dept, existing, names, counts };
    };

    const render = () => {
      err.textContent = '';
      if (!parsed) { prev.innerHTML = ''; go.disabled = true; go.textContent = 'Import'; return; }
      if (!parsed.rows.length) { prev.innerHTML = `<div class="imp-empty">No task rows found. Make sure the copied range includes the Task Name column.</div>`; go.disabled = true; return; }
      const a = assignee();
      const { from, till } = classify();
      const { dept, existing, names, counts } = buildPlatMap();
      const canNew = dept && canManagePlatforms(dept);
      const shown = parsed.rows.filter((r) => !r.outside);
      const use = shown.filter((r) => r.take);
      const outside = parsed.rows.length - shown.length, dups = shown.filter((r) => r.dup && !r.skip).length;
      const card = (r) => {
        const pr = prioOf(r.priority), st = statusOf(r.status);
        const note = r.skip ? 'No task name, skipped' : r.dup ? 'Already in TaskFlow' : r.issues[0] || '';
        return `<label class="imp-card ${r.take ? '' : 'off'} ${r.issues.length && !r.skip ? 'warn' : ''}" ${r.issues.length ? `title="${esc(r.issues.join(' · '))}"` : ''}>
          <input type="checkbox" data-row="${r.i}" ${r.take ? 'checked' : ''} ${r.skip || (r.dup && !withDups) ? 'disabled' : ''} aria-label="Import row ${esc(r.n)}">
          <div class="imp-card-top"><span class="imp-no">#${esc(r.n)}</span><span class="pill tone-${pr.tone}">${pr.label}</span>${platLabel(r, true)}<span class="pill dot tone-${st.tone}">${st.label}</span></div>
          <b class="imp-card-title">${r.title ? esc(r.title) : '<span class="muted">(no task name)</span>'}</b>
          <div class="imp-card-dates">${icon.cal(13)}${r.start_date ? `Start ${esc(fmtDate(r.start_date))}` : 'No start date'}<span>→</span>${r.due_date ? `Due ${esc(fmtDate(r.due_date))}` : 'No due date'}</div>
          ${r.remark ? `<div class="imp-card-remark">${icon.chat(13)}<span>${esc(r.remark)}</span></div>` : ''}
          ${note ? `<div class="imp-issue">${icon.alert(12)} ${esc(note)}</div>` : ''}
        </label>`;
      };
      const by = Object.fromEntries(STATUSES.map((s) => [s.id, use.filter((r) => r.status === s.id).length]));
      const platLabel = (r, chip) => {
        if (!r.platform) return chip ? '' : '<span class="muted">—</span>';
        const v = platMap[squash(r.platform)] || '';
        const name = v.startsWith('id:') ? platformOf(v.slice(3))?.name : v.startsWith('new:') ? v.slice(4) : '';
        return name ? `<span class="plat-chip">${icon.tag(12)}${esc(name)}</span>${name !== r.platform ? `<small class="muted"> from "${esc(r.platform)}"</small>` : ''}` : `<span class="muted" title="Not matched">${esc(r.platform)} → none</span>`;
      };
      prev.innerHTML = `
        ${outside ? `<div class="imp-note">${icon.cal(14)} ${outside} row${outside === 1 ? '' : 's'} ${from && till ? `outside ${esc(fmtDate(from))} – ${esc(fmtDate(till))}` : from ? `before ${esc(fmtDate(from))}` : `after ${esc(fmtDate(till))}`} left out.</div>` : ''}
        ${dups ? `<label class="imp-note toggle"><input type="checkbox" id="imp-dups" ${withDups ? 'checked' : ''}><span>${dups} row${dups === 1 ? ' is' : 's are'} already in TaskFlow for this person and ${withDups ? 'will be added again' : 'will be skipped'}. Tick to import ${dups === 1 ? 'it' : 'them'} anyway.</span></label>` : ''}
        <div class="imp-sum"><b>${use.length} task${use.length === 1 ? '' : 's'} ready</b>${STATUSES.filter((s) => by[s.id]).map((s) => `<span class="pill dot tone-${s.tone}">${by[s.id]} ${esc(s.label.toLowerCase())}</span>`).join('')}
          ${parsed.headerFound ? '' : '<span class="small muted">No header row found, so the usual column order was used.</span>'}</div>
        ${use.length > IMPORT_MAX ? `<div class="imp-warn">${icon.alert(14)} Only ${IMPORT_MAX} rows can be imported at a time. Import the first ${IMPORT_MAX}, then the rest.</div>` : ''}
        ${names.length ? `<div class="imp-plats"><div class="imp-h">Platforms <span class="small muted">${a.id && dept ? `for ${esc(deptName(dept))}` : ''}</span></div>
          ${!a.department_id && a.id ? `<div class="small muted">${esc(a.full_name)} has no department, so tasks are imported without a platform.</div>` : names.filter((n, i) => names.findIndex((x) => squash(x) === squash(n)) === i).map((n) => {
            const k = squash(n), v = platMap[k] || '';
            const newName = v.startsWith('new:') ? v.slice(4) : n;
            return `<div class="imp-prow"><span class="imp-pname">${esc(n)} <small class="muted">${counts.get(n)} row${counts.get(n) === 1 ? '' : 's'}</small></span><span class="imp-arrow">→</span>
              <select class="select" data-pmap="${esc(k)}" aria-label="Platform for ${esc(n)}">
                ${existing.map((p) => `<option value="id:${esc(p.id)}" ${v === 'id:' + p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
                ${canNew ? `<option value="new:${esc(newName)}" ${v.startsWith('new:') ? 'selected' : ''}>Add new: ${esc(newName)}</option>` : ''}
                <option value="" ${v === '' ? 'selected' : ''}>No platform</option>
              </select></div>`;
          }).join('')}
          ${!canNew && dept ? `<div class="small muted">Only ${esc(deptName(dept))}'s manager or an admin can add new platforms.</div>` : ''}</div>` : ''}
        <div class="imp-look"><div class="segmented"><button type="button" data-look="cards" class="${look === 'cards' ? 'active' : ''}">${icon.grid(14)} Cards</button><button type="button" data-look="table" class="${look === 'table' ? 'active' : ''}">${icon.rows(14)} Table</button></div>
          <span class="small muted">Untick a card to leave that row out.</span></div>
        ${look === 'cards' ? `<div class="imp-cards">${shown.slice(0, IMPORT_MAX + 50).map(card).join('') || '<div class="imp-empty">No rows in these dates.</div>'}</div>` : `<div class="imp-table-wrap"><table class="lv imp-table"><thead><tr><th class="lv-n">#</th><th>Task</th><th>Platform</th><th>Priority</th><th>Start</th><th>Due</th><th>Status</th><th>Remark</th></tr></thead>
          <tbody>${shown.slice(0, IMPORT_MAX + 50).map((r) => `<tr class="${r.take ? '' : 'skip'} ${r.issues.length ? 'warn' : ''}" ${r.issues.length ? `title="${esc(r.issues.join(' · '))}"` : ''}>
            <td class="lv-n"><input type="checkbox" data-row="${r.i}" ${r.take ? 'checked' : ''} ${r.skip || (r.dup && !withDups) ? 'disabled' : ''} aria-label="Import row ${esc(r.n)}"> ${esc(r.n)}</td>
            <td class="lv-title"><span class="lv-t">${r.title ? esc(r.title) : '<span class="muted">(no task name, skipped)</span>'}</span>${r.dup && !r.skip ? `<span class="imp-issue">${icon.alert(12)} Already in TaskFlow</span>` : r.issues.length && !r.skip ? `<span class="imp-issue">${icon.alert(12)} ${esc(r.issues[0])}</span>` : ''}</td>
            <td>${platLabel(r)}</td>
            <td><span class="pill tone-${prioOf(r.priority).tone}">${prioOf(r.priority).label}</span></td>
            <td class="lv-date">${r.start_date ? esc(fmtDate(r.start_date)) : '<span class="muted">—</span>'}</td>
            <td class="lv-date">${r.due_date ? esc(fmtDate(r.due_date)) : '<span class="muted">—</span>'}</td>
            <td><span class="pill dot tone-${statusOf(r.status).tone}">${statusOf(r.status).label}</span></td>
            <td class="imp-remark">${esc(r.remark)}</td></tr>`).join('')}</tbody></table></div>`}
        <p class="small muted" style="margin:6px 0 0">Completed rows keep the dates from the sheet, so they count on time in performance. ${a.id && a.id !== state.me.id ? `${esc(a.full_name)} gets one alert for the whole import.` : ''}</p>`;
      $$('[data-pmap]', prev).forEach((s) => s.addEventListener('change', () => { platMap[s.dataset.pmap] = s.value; render(); }));
      $$('[data-row]', prev).forEach((c) => c.addEventListener('change', () => { if (c.checked) excluded.delete(+c.dataset.row); else excluded.add(+c.dataset.row); render(); }));
      $$('[data-look]', prev).forEach((b) => b.addEventListener('click', () => { look = b.dataset.look; render(); }));
      $('#imp-dups', prev)?.addEventListener('change', (e) => { withDups = e.target.checked; render(); });
      const n = Math.min(use.length, IMPORT_MAX);
      go.disabled = !n || !a.id;
      go.textContent = n ? `Import ${n} task${n === 1 ? '' : 's'}` : 'Import';
      if (!a.id) err.textContent = 'Choose who these tasks are for.';
    };
    const take = (grid) => { parsed = readSheetRows(grid); excluded.clear(); render(); };
    ['#imp-from', '#imp-till'].forEach((sel) => $(sel, ov).addEventListener('change', () => { if (parsed) render(); }));
    const fromText = () => { const t = $('#imp-paste', ov).value; if (t.trim()) take(parseDelimited(t)); else { parsed = null; render(); } };
    $('#imp-paste', ov).addEventListener('input', fromText);
    $('#imp-file', ov).addEventListener('change', async (e) => {
      const f = e.target.files[0]; if (!f) return;
      $('.imp-drop b', ov).textContent = f.name;
      try { take(await readImportFile(f)); } catch (ex) { parsed = null; render(); err.textContent = 'Could not read that file: ' + ex.message; }
    });
    const drop = $('.imp-drop', ov);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', async (e) => {
      e.preventDefault(); drop.classList.remove('over');
      const f = e.dataTransfer.files[0]; if (!f) return;
      $('.imp-drop b', ov).textContent = f.name;
      try { take(await readImportFile(f)); } catch (ex) { parsed = null; render(); err.textContent = 'Could not read that file: ' + ex.message; }
    });
    const loadLink = async () => {
      const b = $('#imp-load', ov); b.disabled = true; b.textContent = 'Loading…';
      try { take(await readSheetLink($('#imp-url', ov).value.trim())); impPref('url', $('#imp-url', ov).value.trim()); } catch (ex) { parsed = null; render(); err.textContent = ex.message; }
      b.disabled = false; b.textContent = 'Load';
    };
    $('#imp-load', ov).addEventListener('click', loadLink);
    $('#imp-url', ov).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); loadLink(); } });
    $('#imp-to', ov).addEventListener('change', render);

    go.addEventListener('click', async () => {
      const a = assignee(); if (!a.id || !parsed) return;
      classify();
      const picked = parsed.rows.filter((r) => r.take).slice(0, IMPORT_MAX);
      const rows = picked.map((r) => {
        const v = r.platform && a.department_id ? platMap[squash(r.platform)] || '' : '';
        return { title: r.title, description: r.description || '', status: r.status, priority: r.priority, start_date: r.start_date, due_date: r.due_date,
          assigned_to: a.id, remark: r.remark || '', ...(v.startsWith('id:') ? { platform_id: v.slice(3) } : v.startsWith('new:') ? { platform_name: v.slice(4) } : {}) };
      });
      go.disabled = true; go.textContent = 'Importing…'; err.textContent = '';
      try {
        const res = await store.importTasks(rows);
        // Next time, start the day after the newest row just imported.
        const last = picked.map(rowDay).filter(Boolean).sort().pop();
        if (last) impPref('from', isoAddDays(last, 1));
        await loadAll();
        closeSheet();
        toast(`Imported ${res.created} task${res.created === 1 ? '' : 's'}`, [a.id === state.me.id ? 'Added to your list.' : `Assigned to ${a.full_name}.`, res.platforms_created ? `${res.platforms_created} new platform${res.platforms_created === 1 ? '' : 's'} added.` : ''].filter(Boolean).join(' '), 'green', icon.check);
        Object.assign(state.filter, { status: 'all' });
        if (a.id !== state.me.id && location.hash === '#/tasks' && isManager()) location.hash = '#/assigned'; else route();
      } catch (ex) { err.textContent = ex.message; go.disabled = false; go.textContent = `Import ${rows.length} task${rows.length === 1 ? '' : 's'}`; }
    });
  });
}

// =====================================================================
//  Settings (admins)
// =====================================================================
// Laid out like a phone's Settings app: grouped rows with an icon, a value and a
// chevron, each opening its own page (#/settings/<page>) with a back button.
const WHO_LABEL = { admins: 'Admins', managers: 'Admins and managers', everyone: 'Everyone' };
function renderSettings(page = '') {
  const ready = state.settings !== null;
  const bi = setting('bulk_import'), lv = setting('list_view'), mt = setting('meetings'), mtReady = meetingsReady();
  const go = (p) => { location.hash = '#/settings' + (p ? '/' + p : ''); };
  const sw = (id, on, label, enabled = ready) => `<label class="sw"><input type="checkbox" role="switch" id="${id}" ${on ? 'checked' : ''} ${enabled ? '' : 'disabled'} aria-label="${esc(label)}"><i></i></label>`;
  const sq = (tone, ic) => `<span class="sq tone-${tone}">${ic(18)}</span>`;
  const text = (b, small = '') => `<span class="grow"><b>${esc(b)}</b>${small ? `<small>${esc(small)}</small>` : ''}</span>`;
  const go2 = (p, tone, ic, label, value, small) => `<button type="button" class="srow" data-go="${p}">${sq(tone, ic)}${text(label, small)}<em>${esc(value)}</em>${icon.chevR(16)}</button>`;
  const pick = (name, cur, enabled) => `<h2 class="sec">Who can use it</h2><div class="ncard">${[['admins', 'Admins only'], ['managers', 'Admins and managers'], ['everyone', 'Everyone']].map(([v, l]) => `<label class="srow"><input type="radio" name="${name}" value="${v}" ${cur === v ? 'checked' : ''} ${enabled ? '' : 'disabled'}>${text(l)}</label>`).join('')}</div>`;
  const warn = (file) => `<div class="notice">${icon.info(18)}<div>This needs a one-time database update: run <b>supabase/migrations/${file}</b> in Supabase (SQL Editor), then reload.</div></div>`;
  const needs016 = ready ? '' : warn('016_settings_and_import.sql');
  const head = { ic: icon.gear, tone: 'gray', title: 'Settings', sub: 'Changes apply to everyone in the company. Only admins see this page.' };
  let html = '';
  if (page) head.back = { href: '#/settings', label: 'Settings' };

  if (page === 'branding') {
    const b = brandValue; Object.assign(head, { ic: icon.brush, title: 'Branding', sub: 'Your app name, icon and favicon, as everyone sees them.' });
    const img = (key, src, title, small, size) => `<div class="srow is-tall">${src}${text(title, small)}<span class="sacts">${b[key] ? `<button type="button" class="btn" data-reset="${key}" ${ready ? '' : 'disabled'}>Reset</button>` : ''}<button type="button" class="btn" data-pick="${key}" ${ready ? '' : 'disabled'}>${icon.upload(16)}${b[key] ? 'Change' : 'Upload'}</button></span></div>`;
    html = `${needs016}<div class="ncard">
        <form class="srow is-tall" id="br-name-form"><label for="br-name"><b>App name</b><small>Leave empty for ${esc(CONFIG.APP_NAME)}</small></label><span class="grow"></span><input class="input" id="br-name" maxlength="40" value="${esc(b.name || '')}" placeholder="${esc(CONFIG.APP_NAME)}" ${ready ? '' : 'disabled'}><button type="submit" class="btn primary" ${ready ? '' : 'disabled'}>Save</button></form>
        ${img('icon', brandImg('mark', 48), 'App icon', 'Shown in the menu, on the sign-in page and on the phone home screen. Square, ideally 512 by 512.')}
        ${img('favicon', `<img src="${esc(b.favicon || b.icon || 'icons/favicon.svg' + ICON_V)}" alt="Current favicon" width="32" height="32">`, 'Favicon', 'The small icon in the browser tab. Simple shapes look best.')}</div>
      <p class="foot">Phones that already added the app to the home screen keep the old icon until it is removed and added again.</p>
      <input type="file" id="br-file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif" hidden>`;
  } else if (page === 'bulk-import') {
    Object.assign(head, { ic: icon.upload, tone: 'blue', title: 'Bulk import', sub: 'Bring tasks in from Google Sheets, Excel or CSV.' });
    html = `${needs016}<div class="ncard"><div class="srow">${text('Bulk import', 'Shows an Import button on the task pages. Every row in the sheet becomes a task.')}${sw('set-bi', bi.enabled, 'Bulk import')}</div></div>${bi.enabled ? pick('bi-who', bi.who, ready) + '<p class="foot">Team members can import tasks only for themselves.</p>' : ''}`;
  } else if (page === 'meetings') {
    Object.assign(head, { ic: icon.people, tone: 'green', title: 'Meetings', sub: 'Tag people on a meeting so it shows in their list.' });
    html = `${needs016}${ready && !mtReady ? warn('017_meetings.sql') : ''}<div class="ncard"><div class="srow">${text('Meetings', 'Adds a Meeting option to New task. The people tagged can add remarks. Only the organiser can complete it.')}${sw('set-mt', mt.enabled, 'Meetings', ready && mtReady)}</div></div>${mt.enabled ? pick('mt-who', mt.who, ready && mtReady) : ''}`;
  } else {
    if (page) { go(''); return; }
    html = `${needs016}<div class="card brand-row">${brandImg('mark', 62)}<div class="grow"><h2>${esc(appName())}</h2><p class="card-sub">Your app name, icon and favicon, as everyone sees them.</p></div><button type="button" class="btn" data-go="branding">${icon.brush(16)}Change branding</button></div>
      <div><h2 class="sec">Features</h2><div class="ncard">
        ${go2('bulk-import', 'blue', icon.upload, 'Bulk import', bi.enabled ? WHO_LABEL[bi.who] || 'On' : 'Off', 'Bring tasks in from Google Sheets, Excel or CSV')}
        ${go2('meetings', 'green', icon.people, 'Meetings', !mtReady ? 'Needs an update' : mt.enabled ? WHO_LABEL[mt.who] || 'On' : 'Off', 'Tag people on a meeting so it shows in their list')}
        <div class="srow">${sq('purple', icon.rows)}${text('List view', 'One row per task, like a spreadsheet')}${sw('set-lv', lv.enabled, 'List view')}</div></div></div>`;
  }
  $('#view').innerHTML = pageHTML(head, `<div class="n-page">${html}</div>`);

  $$('[data-go]').forEach((b) => b.addEventListener('click', (e) => { e.preventDefault(); go(b.dataset.go); }));
  const save = async (key, value, msg) => {
    try {
      const s = await store.saveSetting(key, value);
      state.settings = [...(state.settings || []).filter((x) => x.key !== key), s];
      if (key === 'branding') { setBranding(s.value); renderShell(); route(); }
      toast(msg, '', 'green', icon.check);
    } catch (ex) { fail(ex); }
    if (key !== 'branding') renderSettings(page);
  };
  $('#set-bi')?.addEventListener('change', (e) => save('bulk_import', { ...bi, enabled: e.target.checked }, e.target.checked ? 'Bulk import turned on' : 'Bulk import turned off'));
  $$('[name="bi-who"]').forEach((r) => r.addEventListener('change', () => save('bulk_import', { ...bi, who: r.value }, 'Saved')));
  $('#set-lv')?.addEventListener('change', (e) => save('list_view', { enabled: e.target.checked }, e.target.checked ? 'List view turned on' : 'List view turned off'));
  $('#set-mt')?.addEventListener('change', (e) => save('meetings', { ...mt, enabled: e.target.checked }, e.target.checked ? 'Meetings turned on' : 'Meetings turned off'));
  $$('[name="mt-who"]').forEach((r) => r.addEventListener('change', () => save('meetings', { ...mt, who: r.value }, 'Saved')));

  if (page === 'branding') {
    // Only keep the keys that are set, so "Reset" really falls back to the default.
    const saveBrand = (patch, msg) => {
      const v = { ...brandValue, ...patch };
      Object.keys(v).forEach((k) => { if (!v[k]) delete v[k]; });
      return save('branding', v, msg);
    };
    $('#br-name-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const name = $('#br-name').value.trim().slice(0, 40);
      saveBrand({ name }, name ? `Name changed to ${name}` : 'Name reset');
    });
    let picking = 'icon';
    const file = $('#br-file');
    $$('[data-pick]').forEach((b) => b.addEventListener('click', () => { picking = b.dataset.pick; file.value = ''; file.click(); }));
    file.addEventListener('change', async () => {
      const f = file.files[0]; if (!f) return;
      try {
        const data = picking === 'icon' ? await imageToDataUrl(f, 512, 680000) : await imageToDataUrl(f, 64, 190000);
        await saveBrand({ [picking]: data }, picking === 'icon' ? 'App icon updated' : 'Favicon updated');
      } catch (ex) { fail(ex); }
    });
    $$('[data-reset]').forEach((b) => b.addEventListener('click', () => saveBrand({ [b.dataset.reset]: '' }, b.dataset.reset === 'icon' ? 'App icon reset' : 'Favicon reset')));
  }
}

// =====================================================================
//  KPI views
// =====================================================================
// Flat building blocks shared by Performance, Workload and the department page.
function ringSvg(share, text = '') {
  const r = 34, c = 2 * Math.PI * r;
  return `<span class="hring"><svg width="84" height="84" viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="${r}" fill="none" stroke="var(--violet-track)" stroke-width="10"/>
    <circle cx="42" cy="42" r="${r}" fill="none" stroke="var(--violet-ring)" stroke-width="10" stroke-linecap="round" stroke-dasharray="${c * Math.max(0, Math.min(1, share || 0))} ${c}" transform="rotate(-90 42 42)"/></svg>${text ? `<em>${text}</em>` : ''}</span>`;
}
const heroCard = (label, value, sub, right = '') => `<div class="hero"><div><span>${esc(label)}</span><b>${esc(value)}</b><p>${esc(sub)}</p></div>${right}</div>`;
const statCard = (label, value, sub, bad = false) => `<div class="card stat2"><span>${esc(label)}</span><b class="${bad ? 'bad' : ''}">${esc(value)}</b><p>${esc(sub)}</p></div>`;
const splitBar = (parts, cls = '') => { const l = parts.filter((p) => p.n); return `<div class="split ${cls}" role="img" aria-label="${esc(l.map((p) => `${p.n} ${p.label.toLowerCase()}`).join(', ') || 'No tasks yet')}">${l.map((p) => `<i class="tone-${p.tone}" style="flex:${p.n}" title="${esc(p.label)}: ${p.n}"></i>`).join('')}</div>`; };
const bandTone = (t) => ({ neutral: 'gray' }[t] || t);
const firstName = (p) => p.full_name.split(' ')[0];

function kpiBody(k, who) {
  const max = Math.max(1, ...k.weekly), best = k.weekly.length > 1 ? k.weekly.length - 2 : 0; // the last full week is the dark bar
  const mon = mondayOf(new Date()), open = ['not_started', 'in_progress', 'on_hold'].map((id) => ({ label: statusOf(id).label, tone: statusOf(id).tone, n: k[id] }));
  return `<div class="tiles">
      ${heroCard(who.label, k.score === null ? 'No score yet' : k.score, k.score === null ? 'It appears once there are tasks to count.' : `${k.band.label}. From completion, on-time delivery and overdue work.`, k.score === null ? '' : ringSvg(k.score / 100, 'out of<br>100'))}
      ${statCard('Completed', k.completed, `of ${nTasks(k.total)}`)}
      ${statCard('On time', k.completed ? pct(k.onTimeRate) : 'None yet', k.completed_late ? `${k.completed_late} finished late` : 'nothing finished late')}
      ${statCard('Overdue now', k.overdue_open, `of ${k.open} open task${k.open === 1 ? '' : 's'}`, k.overdue_open > 0)}
    </div>
    <div class="two-wide">
      <div class="card"><h2>Completed per week</h2><p class="card-sub">${esc(who.who)}, last 8 weeks</p>
        <div class="wbars">${k.weekly.map((v, i) => `<div><em>${v}</em><i class="${i === best ? 'on' : ''}" style="height:${Math.max(3, Math.round(v / max * 112))}px"></i><span>${esc(dayMon(isoOf(addDays(mon, -7 * (k.weekly.length - 1 - i)))))}</span></div>`).join('')}</div></div>
      <div class="card"><h2>Open work by status</h2><p class="card-sub">${nTasks(k.open)}</p>
        ${k.open ? splitBar(open) : ''}<div class="slist">${open.map((s) => `<div class="tone-${s.tone}"><i></i><span>${s.label}</span><b>${s.n}</b></div>`).join('')}</div></div>
    </div>`;
}
const scoreNote = (k) => `<p class="foot">The score is 40% completion, 40% on-time delivery and 20% open tasks that are not overdue.${k.avg_completion_hours == null ? '' : ` A task takes ${fmtHrs(k.avg_completion_hours)} on average.`}</p>`;

// Per-platform numbers, from kpi_platforms() rows (one per person and platform).
function platformBreakdown(rows) {
  if (!rows.some((r) => r.platform_id)) return '';
  const by = new Map();
  rows.forEach((r) => {
    const a = by.get(r.platform_id || '') || { total: 0, completed: 0, open: 0, overdue_open: 0, completed_on_time: 0 };
    Object.keys(a).forEach((f) => { a[f] += r[f] || 0; });
    by.set(r.platform_id || '', a);
  });
  const list = [...by.entries()].map(([id, a]) => ({ id, pl: platformOf(id), ...a })).sort((x, y) => (x.id ? 0 : 1) - (y.id ? 0 : 1) || y.total - x.total);
  const many = new Set(list.filter((r) => r.pl).map((r) => r.pl.department_id)).size > 1;
  return `<section><h2 class="sec">By platform</h2><div class="tb-wrap"><table class="tb"><thead><tr><th>Platform</th><th>Tasks</th><th>Completed</th><th>On time</th><th>Open</th><th>Overdue</th></tr></thead><tbody>
    ${list.map((r) => `<tr><td><b>${r.pl ? esc(r.pl.name) : 'No platform'}</b>${r.pl && (many || r.pl.archived) ? `<small>${esc([many ? deptName(r.pl.department_id) : '', r.pl.archived ? 'removed' : ''].filter(Boolean).join(', '))}</small>` : ''}</td>
      <td>${r.total}</td><td>${r.completed}</td><td>${r.completed ? pct(r.completed_on_time / r.completed) : '<span class="muted">None yet</span>'}</td><td>${r.open}</td><td class="${r.overdue_open ? 'bad' : ''}">${r.overdue_open}</td></tr>`).join('')}</tbody></table></div></section>`;
}
const loading = '<div class="boot is-part"><div class="spinner"></div></div>';

async function renderKpi(userId) {
  const self = userId === state.me.id, p = person(userId), here = location.hash;
  const head = { ic: icon.chart, tone: 'purple', title: self ? 'My Performance' : p.full_name, sub: self ? 'Built from the tasks assigned to you.' : orgLine(p, p.title || roleLabel(p.role)), back: self && !isManager() ? null : { href: '#/team-kpi', label: 'Team Performance' } };
  $('#view').innerHTML = pageHTML(head, loading);
  try {
    const [rows, plats] = await Promise.all([store.kpiStats(self ? 'me' : 'user', self ? null : userId), store.kpiPlatforms(self ? 'me' : 'user', self ? null : userId).catch(() => [])]);
    if (location.hash !== here) return;
    if (!rows.length) { $('.pb').innerHTML = `<div class="empty"><h3>Not available</h3><p>Managers see the performance of their own team members. Only admins see other managers and admins.</p></div>`; return; }
    const k = computeKpi(rows[0]);
    $('.pb').innerHTML = kpiBody(k, { label: self ? 'Your score' : 'Score', who: self ? 'You' : firstName(p) }) + platformBreakdown(plats) + scoreNote(k);
  } catch (e) { fail(e); }
}

const perfHead = (tab, sub, tools = '') => ({ ic: icon.chart, tone: 'purple', title: 'Team Performance', sub, tabs: [{ id: 'perf', label: 'Performance', ic: icon.chart, on: tab === 'perf' }, { id: 'load', label: 'Workload', ic: icon.team, on: tab === 'load' }], tools });
const bindPerfTabs = () => $$('.tabs [data-mode]').forEach((b) => b.addEventListener('click', () => { location.hash = b.dataset.mode === 'load' ? '#/team-kpi/workload' : '#/team-kpi'; }));

async function renderTeamKpi() {
  const here = location.hash;
  if (!$('.kpi-page')) $('#view').innerHTML = pageHTML(perfHead('perf', isAdmin() ? 'Combined performance of everyone, across all departments.' : 'Combined performance of you and the people you manage.'), loading, 'kpi-page');
  bindPerfTabs();
  try {
    const [raw, plats] = await Promise.all([store.kpiStats('department'), store.kpiPlatforms('department').catch(() => [])]);
    if (location.hash !== here) return;
    const rows = raw.map(computeKpi).map((k) => ({ ...k, p: person(k.user_id) }));
    const s = state.kpiSort, val = (r) => s.key === 'name' ? r.p.full_name : (r[s.key] ?? -1);
    rows.sort((a, b) => { const x = val(a), y = val(b); return (typeof x === 'string' ? x.localeCompare(y) : x - y) * s.dir; });
    // One set of numbers for the whole team: add up everyone's counts.
    const agg = { total: 0, completed: 0, in_progress: 0, on_hold: 0, not_started: 0, overdue_open: 0, completed_on_time: 0, completed_late: 0, high_priority_completed: 0, weekly: Array(8).fill(0) };
    let hrs = 0;
    rows.forEach((r) => {
      Object.keys(agg).forEach((k) => { if (k !== 'weekly') agg[k] += r[k] || 0; });
      r.weekly.forEach((v, i) => { agg.weekly[i] += v; });
      if (r.avg_completion_hours != null) hrs += Number(r.avg_completion_hours) * r.completed;
    });
    agg.avg_completion_hours = agg.completed ? hrs / agg.completed : null;
    const team = computeKpi(agg);
    const th = (key, label) => `<th ${s.key === key ? `aria-sort="${s.dir < 0 ? 'descending' : 'ascending'}"` : ''}><button type="button" data-sort="${key}" title="Sort by ${label.toLowerCase()}">${label}${s.key === key ? (s.dir < 0 ? ' ↓' : ' ↑') : ''}</button></th>`;
    $('.pb').innerHTML = kpiBody(team, { label: 'Team score', who: isAdmin() ? 'Everyone' : 'Your team' })
      + `<section><h2 class="sec">By person</h2>${rows.length ? `<div class="tb-wrap"><table class="tb is-click"><thead><tr>${th('name', 'Person')}${th('score', 'Score')}${th('completed', 'Completed')}${th('onTimeRate', 'On time')}${th('open', 'Open')}${th('overdue_open', 'Overdue')}</tr></thead><tbody>
        ${rows.map((r) => `<tr data-user="${esc(r.user_id)}" tabindex="0"><td><div class="who2">${avatar(r.p)}<div><b>${esc(r.p.full_name)}${r.p.id === state.me.id ? ' (you)' : ''}</b><small>${esc(orgWide(r.p))}</small></div></div></td>
          <td>${r.score === null ? '<span class="muted">None yet</span>' : `<div class="score tone-${bandTone(r.band.tone)}"><b>${r.score}</b><span><i style="width:${r.score}%"></i></span><em class="pill">${esc(r.band.label)}</em></div>`}</td>
          <td>${r.completed} of ${r.total}</td><td>${r.completed ? pct(r.onTimeRate) : '<span class="muted">None yet</span>'}</td><td>${r.open}</td><td class="${r.overdue_open ? 'bad' : ''}">${r.overdue_open}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><h3>No one here yet</h3></div>'}</section>`
      + platformBreakdown(plats) + scoreNote(team);
    $$('[data-sort]').forEach((h) => h.addEventListener('click', () => { const k = h.dataset.sort; s.dir = s.key === k ? -s.dir : (k === 'name' ? 1 : -1); s.key = k; renderTeamKpi(); }));
    $$('tr[data-user]').forEach((tr) => { const go = () => { location.hash = '#/kpi/' + encodeURIComponent(tr.dataset.user); }; tr.addEventListener('click', go); tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === tr) go(); }); });
  } catch (e) { fail(e); }
}
// "Operations, Delivery"
const orgWide = (p) => [p.department_id && deptName(p.department_id), p.team_id && teamName(p.team_id)].filter(Boolean).join(', ') || roleLabel(p.role);

// =====================================================================
//  Projects: bigger work, split into tasks and sub-tasks (migration 022)
// =====================================================================
// A project's tasks are ordinary tasks with a project_id, and sub-tasks also have a
// parent_id. A task that has sub-tasks is a heading: only its sub-tasks are counted.
function projectsReady() { return Array.isArray(state.projects); }
function projectOf(id) { return (id && byId(state.projects || [], id)) || null; }
const parentIds = fromList(() => state.tasks, (l) => new Set(l.map((x) => x.parent_id).filter(Boolean)));
function hasSubs(t) { return !!t.project_id && parentIds().has(t.id); }
function headingView(t) {
  const subs = state.tasks.filter((x) => x.parent_id === t.id), done = subs.filter((x) => x.status === 'completed');
  const [a, b] = spanOfAll(subs.map(taskSpan)), all = done.length === subs.length;
  return { ...t, subs: { n: subs.length, done: done.length }, start_date: a || t.start_date, due_date: b || t.due_date, due_time: b ? null : t.due_time,
    status: all ? 'completed' : subs.some((x) => x.status !== 'not_started') ? 'in_progress' : 'not_started',
    completed_at: all ? done.map((x) => x.completed_at || '').sort().pop() || null : null };
}
const subsPill = (t) => t.subs ? `<span class="pill tone-gray" title="Status and dates come from its sub-tasks">${t.subs.done} of ${plural(t.subs.n, 'sub-task')} done</span>` : '';
function canPlan(p) { return !!p && (p.lead_id === state.me.id || p.created_by === state.me.id || isAdmin()); }
const pj = { tab: 'active', who: 'all', open: {}, adding: null };

const byStart = (a, b) => (a.start_date || a.due_date || '9999').localeCompare(b.start_date || b.due_date || '9999') || (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.created_at.localeCompare(b.created_at) || a.title.localeCompare(b.title);
const taskSpan = (t) => [t.start_date || t.due_date || '', t.due_date || t.start_date || ''];
function spanOfAll(spans) {
  const a = spans.map((s) => s[0]).filter(Boolean).sort(), b = spans.map((s) => s[1]).filter(Boolean).sort();
  return [a[0] || '', b[b.length - 1] || ''];
}
// Everything one project's pages need, worked out from the task list.
function projectInfo(p) {
  const all = state.tasks.filter((t) => t.project_id === p.id), ids = new Set(all.map((t) => t.id)), today = localToday();
  const tasks = all.filter((t) => !ids.has(t.parent_id)).map((t) => {
    const subs = all.filter((s) => s.parent_id === t.id).sort(byStart), own = taskSpan(t), [a, b] = subs.length ? spanOfAll(subs.map(taskSpan)) : own;
    return { t, subs, a: a || own[0], b: b || own[1], done: subs.filter((s) => s.status === 'completed').length };
  }).sort((x, y) => (x.a || '9999').localeCompare(y.a || '9999') || (x.b || '9999').localeCompare(y.b || '9999') || byStart(x.t, y.t));
  const work = tasks.flatMap((x) => x.subs.length ? x.subs : [x.t]), open = work.filter((t) => t.status !== 'completed');
  const late = open.filter((t) => t.due_date && t.due_date < today).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const next = [...open].sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || byStart(a, b))[0];
  const people = [...new Set([p.lead_id, ...all.map((t) => t.assigned_to)])].map(person);
  const own = spanOfAll(tasks.map((x) => [x.a, x.b])), span = [p.start_date || own[0], p.end_date || own[1]];
  const done = work.length - open.length;
  const status = p.finished_at ? ['Finished', 'green'] : late.length ? [`${late.length} late`, 'red'] : work.length && !open.length ? ['All done', 'green']
    : !done && !work.some((t) => t.status !== 'not_started') ? ['Not started', 'gray'] : ['On track', 'green'];
  return { p, tasks, work, open, late, next, people, span, done, status };
}
const progressBar = (n, of) => `<div class="pj-bar"><i style="width:${of ? Math.round(100 * n / of) : 0}%"></i></div>`;
const addProjectBtn = () => isManager() ? `<button type="button" class="btn primary" id="pj-add" aria-label="Add project">${icon.plus(16)}<span>Add project</span></button>` : '';
function whoFilter(people) {
  if (people.length < 2) return '';
  return `<select class="select sm" id="pj-who" aria-label="Person"><option value="all">Everyone</option>${[...people].sort((a, b) => a.full_name.localeCompare(b.full_name)).map((x) => `<option value="${esc(x.id)}" ${pj.who === x.id ? 'selected' : ''}>${esc(x.full_name)}${x.id === state.me.id ? ' (you)' : ''}</option>`).join('')}</select>`;
}
function dueWords(t) {
  const s = dueInfo(t);
  return !s ? 'No date' : s.state === 'overdue' ? `Was due ${fmtDate(t.due_date)}` : s.state === 'today' ? 'Due today' : daysBetween(localToday(), t.due_date) === 2 ? 'Due tomorrow' : `Due ${fmtDate(t.due_date)}`;
}

function renderProjects() {
  const all = state.projects.map(projectInfo), people = [...new Map(all.flatMap((x) => x.people).map((x) => [x.id, x])).values()];
  if (pj.who !== 'all' && !people.some((x) => x.id === pj.who)) pj.who = 'all';
  const mine = all.filter((x) => pj.who === 'all' || x.people.some((y) => y.id === pj.who));
  const active = mine.filter((x) => !x.p.finished_at), finished = mine.filter((x) => x.p.finished_at);
  const list = (pj.tab === 'active' ? active : finished).sort((a, b) => (a.span[1] || '9999').localeCompare(b.span[1] || '9999') || a.p.name.localeCompare(b.p.name));
  const head = { ic: icon.plan, tone: 'purple', title: 'Projects', sub: 'Bigger pieces of work, split into tasks and sub-tasks with a person and dates.', primary: addProjectBtn() };
  $('#view').innerHTML = pageHTML(head, !all.length
    ? `<div class="empty"><div class="art">${icon.plan(30)}</div><h3>No projects yet</h3><p>${isManager() ? 'Add one for work that takes several tasks and people, such as opening a warehouse.' : 'Projects you lead or have a task in will show up here.'}</p></div>`
    : `<div class="bar"><div class="segmented" role="group" aria-label="Which projects">${[['active', 'Active', active.length], ['finished', 'Finished', finished.length]].map(([k, l, n]) => `<button type="button" class="${pj.tab === k ? 'active' : ''}" data-pj-tab="${k}">${l}<span class="n">${n}</span></button>`).join('')}</div><span class="grow"></span>${whoFilter(people)}</div>
      ${list.length ? `<div class="tb-wrap"><table class="tb is-click pj-list"><thead><tr><th>Project</th><th>Progress</th><th>Dates</th><th>People</th><th>Next up</th><th>Status</th></tr></thead><tbody>
      ${list.map(({ p, work, done, span, people: ppl, next, status }) => `<tr data-go="#/projects/${encodeURIComponent(p.id)}">
        <td><a href="#/projects/${encodeURIComponent(p.id)}"><b>${esc(p.name)}</b></a><small>Led by ${esc(person(p.lead_id).full_name)}</small></td>
        <td>${work.length ? `${done} of ${work.length} done${progressBar(done, work.length)}` : 'No tasks yet'}</td>
        <td>${span[0] || span[1] ? esc(spanLabel(span[0] || span[1], span[1])) : 'No dates'}</td>
        <td>${avatarStack(ppl)}</td>
        <td>${next ? `${esc(next.title)}<small class="${dueInfo(next)?.state === 'overdue' ? 'bad' : ''}">${dueWords(next)}</small>` : work.length ? 'Nothing left to do' : ''}</td>
        <td><span class="pill tone-${status[1]}">${status[0]}</span></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="card pj-none">${pj.tab === 'active' ? 'No active projects' : 'No finished projects'}${pj.who === 'all' ? '' : ' for this person'}.</div>`}`, 'pj-page');
  $$('[data-pj-tab]').forEach((b) => b.addEventListener('click', () => { pj.tab = b.dataset.pjTab; renderProjects(); }));
  $$('[data-go]').forEach((r) => r.addEventListener('click', (e) => { if (!e.target.closest('a')) location.hash = r.dataset.go; }));
  $('#pj-who')?.addEventListener('change', (e) => { pj.who = e.target.value; renderProjects(); });
  $('#pj-add')?.addEventListener('click', () => openProjectForm());
}

// ---------- one project ----------
// The time line can be read by day, week or month. Until someone picks one, it uses weeks,
// or months for a project longer than 16 weeks. The choice is remembered on this device.
const PLAN_SCALES = { day: 'Day', week: 'Week', month: 'Month' };
function planScale(info) {
  const [a, b] = spanOfAll([info.span, ...info.tasks.map((x) => [x.a, x.b])]);
  const today = localToday(), first = a || today, last = b && b > first ? b : first, cols = [];
  let mode = null; try { mode = localStorage.getItem('taskflow-plan-scale'); } catch {}
  const mon = mondayOf(dayOf(first)), weeks = Math.ceil(daysBetween(isoOf(mon), last) / 7);
  if (!PLAN_SCALES[mode]) mode = weeks <= 16 ? 'week' : 'month';
  const monthOf = (d, i) => d.toLocaleDateString('en-IN', { month: 'short', ...(d.getMonth() === 0 || !i ? { year: 'numeric' } : {}) });
  if (mode === 'day') for (let i = 0; i < 7 * Math.max(4, weeks); i++) { const d = addDays(mon, i), iso = isoOf(d); cols.push({ a: iso, b: iso, label: String(d.getDate()), top: d.toLocaleDateString('en-IN', { weekday: 'short' }), month: d.getDay() === 1 || d.getDate() === 1 ? (d.getDate() === 1 || !i ? monthOf(d, i) : d.toLocaleDateString('en-IN', { month: 'short' })) : '', off: d.getDay() === 0 }); }
  else if (mode === 'week') for (let i = 0; i < Math.max(6, weeks); i++) { const d = addDays(mon, 7 * i); cols.push({ a: isoOf(d), b: isoOf(addDays(d, 6)), label: fmtDate(isoOf(d)) }); }
  else {
    const f = dayOf(first);
    for (let i = 0; i < 4 || cols[i - 1].b < last; i++) { const d = new Date(f.getFullYear(), f.getMonth() + i, 1); cols.push({ a: isoOf(d), b: isoOf(new Date(d.getFullYear(), d.getMonth() + 1, 0)), label: monthOf(d, i) }); }
  }
  const start = cols[0].a, end = cols[cols.length - 1].b, days = daysBetween(start, end);
  return { mode, cols, start, days, end, x: (iso) => 100 * (daysBetween(start, iso) - 1) / days };
}
function planBar(a, b, s, { tone = '', id = '', label = '', bad = false, share = null, title = '' }) {
  if (!a || !b) return '';
  const l = s.x(a), w = Math.max(100 / s.days, s.x(b) + 100 / s.days - l), right = l + w < 80;
  return `<span class="pl-bar ${tone ? 'tone-' + tone : 'is-head'}" ${id ? `data-drag="${esc(id)}"` : ''} title="${esc(title)}" style="left:${l.toFixed(3)}%;width:${w.toFixed(3)}%">${share == null ? '' : `<i style="width:${share}%"></i>`}</span>
    ${label ? `<span class="pl-lab ${bad ? 'bad' : ''}" style="${right ? `left:calc(${(l + w).toFixed(3)}% + 8px)` : `right:calc(${(100 - l).toFixed(3)}% + 8px)`}">${esc(label)}</span>` : ''}`;
}
const rowActs = (t, sub) => `<span class="pl-acts">${sub ? '' : `<button type="button" class="icon-btn pl-more" data-more="${esc(t.id)}" aria-label="More for ${esc(t.title)}" title="More">${icon.dots(16)}</button>`}<button type="button" class="icon-btn pl-del" data-del="${esc(t.id)}" aria-label="Delete ${esc(t.title)}" title="Delete">${icon.trash(16)}</button></span>`;
function planRow(t, s, plan, { sub = false, first = false } = {}) {
  const st = statusOf(t.status), today = localToday(), late = t.status !== 'completed' && t.due_date && t.due_date < today, [a, b] = taskSpan(t);
  const lateBy = late ? `${daysBetween(t.due_date, today) - 1}d late` : '', when = a ? spanLabel(a, b) : '';
  const face = statusIcon[t.status](16);
  return `<div class="pl-row ${sub ? 'is-sub' : 'is-task'} ${t.status === 'completed' ? 'is-done' : ''}" data-row="${esc(t.id)}">
    <div class="pl-t">${canChangeStatus(t) ? `<button type="button" class="pl-st tone-txt-${st.tone}" data-status-btn="${esc(t.id)}" aria-label="${esc(st.label)}. Change status" title="${esc(st.label)}">${face}</button>` : `<span class="pl-st tone-txt-${st.tone}" title="${esc(st.label)}">${face}</span>`}
      <button type="button" class="pl-name" data-open="${esc(t.id)}">${esc(t.title)}</button>${openBlockers(t.id).length ? blockedPill(t) : ''}${plan ? rowActs(t, sub) : ''}</div>
    ${planWho(t, plan)}
    <div class="pl-when">${plan ? `<button type="button" data-dates="${esc(t.id)}" class="${late ? 'bad' : ''}">${icon.cal(14)}${when || 'Set dates'}${late ? `, ${lateBy}` : ''}</button>` : `<span class="${late ? 'bad' : ''}">${when || 'No dates'}${late ? `, ${lateBy}` : ''}</span>`}</div>
    <div class="pl-line">${planBar(a, b, s, { tone: late ? 'red' : st.tone, id: plan ? t.id : '', label: lateBy || when, bad: !!late, title: `${t.title}, ${when}` })}${!a && plan ? `<button type="button" class="link-btn pl-set" data-dates="${esc(t.id)}">Set dates</button>` : ''}</div></div>`;
}
function planWho(t, plan) {
  const p = person(t.assigned_to), inner = `${avatar(p, 'sm')}<span>${esc(firstName(p))}</span>`;
  return plan ? `<button type="button" class="pl-who" data-who="${esc(t.id)}" aria-label="${esc(p.full_name)}. Change person" title="${esc(p.full_name)}">${inner}</button>` : `<span class="pl-who" title="${esc(p.full_name)}">${inner}</span>`;
}
function renderProject(id) {
  const p = projectOf(id);
  if (!p) { location.hash = '#/projects'; return; }
  if (pj.at !== id) Object.assign(pj, { at: id, adding: null });
  const info = projectInfo(p), plan = canPlan(p), s = planScale(info), today = localToday();
  if (pj.who !== 'all' && !info.people.some((x) => x.id === pj.who)) pj.who = 'all';
  const isIt = (t) => pj.who === 'all' || t.assigned_to === pj.who;
  const rows = info.tasks.map((x) => ({ ...x, shown: isIt(x.t) && pj.who !== 'all' ? x.subs : x.subs.filter(isIt) })).filter((x) => isIt(x.t) || x.shown.length);
  const open = (pj.open[id] ||= {});
  // Closed at first: tasks that are finished or start later than two weeks from now, so a long plan opens on current work.
  const soon = isoOf(addDays(new Date(), 14)), isOpen = (x) => open[x.t.id] ?? (pj.who !== 'all' || info.tasks.length <= 3 || (x.done < x.subs.length && (!x.a || x.a <= soon)));
  const cell = (k, v, cls = '') => `<div><span>${k}</span><b class="${cls}">${v}</b></div>`;
  const addRow = (key, label) => !plan || p.finished_at ? '' : pj.adding === key ? addForm(key) : `<button type="button" class="pl-add" data-add="${esc(key)}">${icon.plus(14)}${label}</button>`;
  const subAdd = (key) => { const h = addRow(key, 'Add sub-task'); return h && pj.adding !== key ? `<div class="pl-sub">${h}</div>` : h; };
  const more = plan ? `<button type="button" class="icon-btn" id="pj-more" aria-haspopup="menu" aria-label="Project options" title="Project options">${icon.dots()}</button>` : '';
  const K = [...STATUSES.map((x) => [x.label, x.tone]), ['Late', 'red']];
  const at = `${id} ${s.mode}`, sx = pj.sat === at && $('.pl-scroll') ? $('.pl-scroll').scrollLeft : null, typing = document.activeElement?.closest?.('.pl-new') && document.activeElement.selectionStart;
  $('#view').innerHTML = pageHTML({ ic: icon.plan, tone: 'purple', title: p.name, sub: `Led by ${person(p.lead_id).full_name}${p.finished_at ? `, finished ${fmtDate(localDay(p.finished_at))}` : ''}`, back: { href: '#/projects', label: 'Projects' }, chips: isPhone() ? '' : whoFilter(info.people), right: more, primary: addProjectBtn() },
    `<div class="card pj-sum"><div class="pj-prog"><p><span>Progress</span><b>${info.work.length ? `${info.done} of ${info.work.length} done` : 'No tasks yet'}</b></p>${progressBar(info.done, info.work.length)}</div>
      ${cell('Dates', info.span[0] || info.span[1] ? esc(spanLabel(info.span[0] || info.span[1], info.span[1])) : 'Not set')}
      ${info.late.length ? cell('Late', info.late.length === 1 ? esc(info.late[0].title) : nTasks(info.late.length), 'bad') : cell('Next up', info.next ? esc(info.next.title) : 'Nothing left to do')}
      <div><span>People</span>${avatarStack(info.people, 5)}</div></div>
    <div class="card pj-plan"><div class="bar"><div class="grow"><h2>Plan</h2><p class="card-sub">Open a task to see its sub-tasks.${plan ? '<span class="wide-only"> Drag a bar to change its dates.</span>' : ''}</p></div>
        <div class="legend">${K.map(([l, t]) => `<span class="tone-${t}"><i></i>${l}</span>`).join('')}<span class="is-today"><i></i>Today</span></div>${isPhone() ? whoFilter(info.people) : ''}
        <div class="segmented wide-only" role="group" aria-label="Show the time line by">${Object.entries(PLAN_SCALES).map(([k, l]) => `<button type="button" class="${s.mode === k ? 'active' : ''}" aria-pressed="${s.mode === k}" data-scale="${k}">${l}</button>`).join('')}</div></div>
      ${rows.length ? `<div class="pl-scroll"><div class="pl by-${s.mode}" style="--cols:${s.cols.length}">
        <div class="pl-head"><span>Task</span><span>Person</span><div class="pl-cols">${s.cols.map((c) => `<span class="${c.a <= today && c.b >= today ? 'now' : ''}" style="flex:${daysBetween(c.a, c.b)}">${c.top ? `<em>${esc(c.month)}</em><small>${esc(c.top)}</small>` : ''}${esc(c.label)}</span>`).join('')}</div></div>
        <div class="pl-body"><div class="pl-grid" aria-hidden="true">${s.cols.map((c) => `<i ${c.off ? 'class="off"' : ''} style="left:${s.x(c.a).toFixed(3)}%"></i>`).join('')}${today >= s.start && today <= s.end ? `<i class="now" style="left:${(s.x(today) + 50 / s.days).toFixed(3)}%"></i>` : ''}</div>
        ${rows.map((x) => { const on = isOpen(x);
          if (!x.subs.length) return `<section>${planRow(x.t, s, plan)}${pj.adding === x.t.id ? addRow(x.t.id) : ''}</section>`;
          return `<section><div class="pl-row is-task" data-row="${esc(x.t.id)}"><div class="pl-t"><button type="button" class="pl-tog" data-tog="${esc(x.t.id)}" aria-expanded="${on}">${icon.chevR(15)}<b>${esc(x.t.title)}</b><small>${x.done} of ${x.subs.length}</small></button>${plan ? rowActs(x.t) : ''}</div>
            ${planWho(x.t, plan)}<div class="pl-when"><span>${x.a ? esc(spanLabel(x.a, x.b)) : ''}</span></div><div class="pl-line">${planBar(x.a, x.b, s, { share: Math.round(100 * x.done / x.subs.length), title: `${x.t.title}, ${spanLabel(x.a, x.b)}` })}</div></div>
            ${on ? x.shown.map((t) => planRow(t, s, plan, { sub: true })).join('') + subAdd(x.t.id) : ''}</section>`; }).join('')}</div></div></div>`
        : `<p class="pj-empty">${info.tasks.length ? 'Nothing here for this person.' : 'No tasks yet. Add the first one below.'}</p>`}
      <div class="pl-foot">${addRow('new', 'Add task')}</div></div>`, 'pj-page');
  bindProject(p, info, s);
  const sc = $('.pl-scroll');
  // First look at this project and view: bring today near the left edge. After that, stay where the person scrolled to.
  if (sc) { sc.scrollLeft = sx ?? Math.max(0, $('.pl-cols', sc).offsetWidth * (s.x(today) / 100) - (s.mode === 'day' ? 3 * $('.pl-cols span', sc).offsetWidth : 90)); pj.sat = at; }
  if (typeof typing === 'number') { const i = $('.pl-new .input'); i?.focus({ preventScroll: true }); i?.setSelectionRange(typing, typing); }
}
// The small form that opens in place of "Add task" or "Add sub-task". It stays open, so several can be typed in a row.
let addDraft = null;
function addForm(key) {
  const w = person(addDraft.who);
  return `<form class="pl-new" data-new="${esc(key)}"><input class="input" maxlength="200" placeholder="${key === 'new' ? 'Name of the task' : 'Name of the sub-task'}" aria-label="${key === 'new' ? 'Name of the task' : 'Name of the sub-task'}" value="${esc(addDraft.title)}">
    <button type="button" class="btn" data-nw>${avatar(w, 'sm')}${esc(firstName(w))}</button><button type="button" class="btn" data-nd>${icon.cal(15)}${addDraft.from ? esc(spanLabel(addDraft.from, addDraft.to)) : 'Dates'}</button>
    <button type="submit" class="btn primary">Add</button><button type="button" class="icon-btn" data-nx aria-label="Close">${icon.x(16)}</button></form>`;
}
function personMenu(anchor, current, onPick) {
  const list = state.profiles.filter((p) => p.active && !p.deleted_at).sort((a, b) => (b.id === state.me.id) - (a.id === state.me.id) || a.full_name.localeCompare(b.full_name));
  openMenu(anchor, list.map((p) => ({ label: p.full_name + (p.id === state.me.id ? ' (you)' : ''), hint: p.title || roleLabel(p.role), ic: () => avatar(p, 'sm'), active: p.id === current, onClick: () => onPick(p.id) })), { search: list.length > 7, minWidth: 250 });
}
async function saveProjectTask(t, patch) {
  const saved = saveTask(t.id, patch);
  route();
  try { await saved; } catch (ex) { fail(ex); route(); }
}
function bindProject(p, info, s) {
  const redraw = () => renderProject(p.id), task = (id) => byId(state.tasks, id), dates = (t) => ({ from: t.start_date || t.due_date || '', to: t.due_date || t.start_date || '' });
  $('#pj-add')?.addEventListener('click', () => openProjectForm());
  $('#pj-who')?.addEventListener('change', (e) => { pj.who = e.target.value; redraw(); });
  $$('[data-tog]').forEach((b) => b.addEventListener('click', () => { pj.open[p.id][b.dataset.tog] = b.getAttribute('aria-expanded') !== 'true'; redraw(); $(`[data-tog="${CSS.escape(b.dataset.tog)}"]`)?.focus(); }));
  $$('[data-open]').forEach((b) => b.addEventListener('click', () => openTask(task(b.dataset.open))));
  $$('[data-who]').forEach((b) => b.addEventListener('click', () => { const t = task(b.dataset.who);
    personMenu(b, t.assigned_to, (id) => { if (id === t.assigned_to) return; const pl = platformOf(t.platform_id); saveProjectTask(t, { assigned_to: id, ...(pl && pl.department_id !== person(id).department_id ? { platform_id: null } : {}) }); }); }));
  $$('[data-dates]').forEach((b) => b.addEventListener('click', () => { const t = task(b.dataset.dates); openDatePop(b, { ...dates(t), range: true, onDone: (from, to) => saveProjectTask(t, { start_date: from, due_date: to }) }); }));
  $$('[data-del]').forEach((b) => b.addEventListener('click', () => deleteTaskAsk(task(b.dataset.del))));
  $$('[data-scale]').forEach((b) => b.addEventListener('click', () => { try { localStorage.setItem('taskflow-plan-scale', b.dataset.scale); } catch {} redraw(); $(`[data-scale="${b.dataset.scale}"]`)?.focus(); }));
  const startAdding = (key) => {
    const par = info.tasks.find((x) => x.t.id === key);
    pj.adding = key; addDraft = { title: '', who: par ? par.t.assigned_to : p.lead_id, from: '', to: '' };
    if (par) pj.open[p.id][key] = true;
    redraw(); $('.pl-new .input')?.focus();
  };
  $$('[data-add]').forEach((b) => b.addEventListener('click', () => startAdding(b.dataset.add)));
  $$('[data-more]').forEach((b) => b.addEventListener('click', () => { const t = task(b.dataset.more);
    openMenu(b, [{ label: 'Open details', ic: icon.eye, onClick: () => openTask(t) }, { label: 'Edit', ic: icon.pencil, onClick: () => openTaskEditor(t) }, { label: 'Add sub-task', ic: icon.plus, onClick: () => startAdding(t.id) }, { label: 'Delete', ic: icon.trash, danger: true, onClick: () => deleteTaskAsk(t) }], { compact: true }); }));
  const f = $('.pl-new');
  if (f) {
    const input = $('.input', f), close = () => { pj.adding = null; redraw(); }, again = () => { redraw(); $('.pl-new .input')?.focus(); };
    input.addEventListener('input', () => { addDraft.title = input.value; });
    f.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    $('[data-nx]', f).addEventListener('click', close);
    $('[data-nw]', f).addEventListener('click', (e) => personMenu(e.currentTarget, addDraft.who, (id) => { addDraft.who = id; again(); }));
    $('[data-nd]', f).addEventListener('click', (e) => openDatePop(e.currentTarget, { from: addDraft.from, to: addDraft.to, range: true, onDone: (a, b) => { addDraft.from = a; addDraft.to = b; again(); } }));
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = input.value.trim(); if (!title) { input.focus(); return; }
      const key = f.dataset.new, parent = key === 'new' ? null : key;
      const was = { ...addDraft, title };
      const { saved } = createTask({ title, assigned_to: addDraft.who, start_date: addDraft.from || null, due_date: addDraft.to || null, project_id: p.id, parent_id: parent });
      addDraft = { ...addDraft, title: '', from: '', to: '' };
      again(); updateCounts();
      try { await saved; } catch (ex) {
        fail(ex);
        if (!location.hash.endsWith(p.id)) return;
        if (pj.adding === key && !addDraft.title) addDraft = was;   // put the name back to try again
        redraw(); updateCounts();
      }
    });
  }
  $('#pj-more')?.addEventListener('click', (e) => openMenu(e.currentTarget, [
    { label: 'Edit project', ic: icon.pencil, onClick: () => openProjectForm(p) },
    p.finished_at ? { label: 'Open again', ic: icon.repeat, onClick: () => finishProject(p, false) } : { label: 'Mark as finished', ic: icon.check, onClick: () => finishProject(p, true) },
    ...(p.created_by === state.me.id || isAdmin() ? [{ label: 'Delete project', ic: icon.trash, danger: true, onClick: () => deleteProjectAsk(p) }] : []),
  ], { compact: true }));
  $$('[data-drag]').forEach((bar) => bindBarDrag(bar, s, task(bar.dataset.drag), dates(task(bar.dataset.drag))));
}
// Drag the middle of a bar to move it, or an end to make it longer or shorter. A plain click opens the task.
function bindBarDrag(bar, s, t, { from, to }) {
  bar.addEventListener('pointerdown', (e) => {
    if (e.button || e.pointerType === 'touch') return;
    e.preventDefault(); bar.setPointerCapture(e.pointerId);
    const r = bar.getBoundingClientRect(), day = bar.parentElement.getBoundingClientRect().width / s.days, grip = Math.min(9, r.width / 4);
    const mode = e.clientX - r.left < grip ? 'a' : r.right - e.clientX < grip ? 'b' : 'move', lab = bar.nextElementSibling, x0 = e.clientX;
    let a = from, b = to, moved = false;
    const move = (ev) => {
      const n = Math.round((ev.clientX - x0) / day), shift = (iso) => isoOf(addDays(dayOf(iso), n));
      moved ||= Math.abs(ev.clientX - x0) > 4; if (!moved) return;
      bar.classList.add('dragging');
      a = mode === 'b' ? from : shift(from); b = mode === 'a' ? to : shift(to);
      if (a > b) { if (mode === 'a') a = b; else b = a; }
      bar.style.left = s.x(a) + '%'; bar.style.width = s.x(b) + 100 / s.days - s.x(a) + '%';
      if (lab?.classList.contains('pl-lab')) { lab.textContent = spanLabel(a, b); lab.classList.remove('bad'); lab.style.right = 'auto'; lab.style.left = `calc(${s.x(b) + 100 / s.days}% + 8px)`; }
    };
    const up = (ev) => {
      ['pointermove', 'pointerup', 'pointercancel'].forEach((k, i) => bar.removeEventListener(k, i ? up : move)); bar.classList.remove('dragging');
      if (!moved && ev.type === 'pointerup') openTask(t);
      else if (ev.type === 'pointerup' && (a !== from || b !== to)) saveProjectTask(t, { start_date: a, due_date: b }); else route();
    };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  });
}
async function finishProject(p, done) {
  const open = done ? projectInfo(p).open.length : 0;
  if (open && !await confirmDialog({ title: 'Mark this project as finished?', body: `${nTasks(open)} ${open === 1 ? 'is' : 'are'} still open and will stay in people's own lists.`, confirm: 'Mark as finished', tone: 'primary' })) return;
  try { Object.assign(p, await store.updateProject(p.id, { finished_at: done ? new Date().toISOString() : null })); toast(done ? 'Project finished' : 'Project is active again', p.name, 'green', icon.check); route(); } catch (ex) { fail(ex); }
}
async function deleteProjectAsk(p) {
  const n = projectInfo(p).work.length;
  if (!await confirmDialog({ title: `Delete "${p.name}"?`, body: n ? `Its ${nTasks(n)}, with their remarks and history, will be removed for everyone and cannot be brought back. To keep them, mark the project as finished instead.` : 'It has no tasks yet.', confirm: n ? `Delete project and ${nTasks(n)}` : 'Delete' })) return;
  try {
    await store.deleteProject(p.id);
    state.projects = state.projects.filter((x) => x.id !== p.id); state.tasks = state.tasks.filter((t) => t.project_id !== p.id);
    location.hash = '#/projects'; route(); updateCounts(); toast('Project deleted', p.name, 'gray', icon.trash);
  } catch (ex) { fail(ex); }
}

// ---------- add or edit a project ----------
function openProjectForm(p = null) {
  const row = (who) => ({ title: '', who, from: '', to: '', subs: [] });
  const d = p ? { name: p.name, lead: p.lead_id, from: p.start_date || '', to: p.end_date || '' } : { name: '', lead: state.me.id, from: '', to: '' };
  d.tasks = p ? [] : [row(d.lead)];
  const at = (path) => { const [i, j] = path.split('.').map(Number); return Number.isNaN(j) || j === undefined ? d.tasks[i] : d.tasks[i].subs[j]; };
  const line = (x, path, sub) => `<div class="np-row ${sub ? 'is-sub' : ''}" data-p="${path}"><input class="np-in" maxlength="200" value="${esc(x.title)}" placeholder="${sub ? 'Name of the sub-task' : 'Name of the task'}" aria-label="${sub ? 'Name of the sub-task' : 'Name of the task'}">
    <button type="button" class="np-btn" data-w>${avatar(person(x.who), 'sm')}<span>${esc(firstName(person(x.who)))}</span></button><button type="button" class="np-btn np-date ${x.from ? '' : 'is-empty'}" data-d>${icon.cal(14)}<span>${x.from ? esc(spanLabel(x.from, x.to)) : 'Dates'}</span></button>
    <button type="button" class="icon-btn" data-x aria-label="Remove${x.title ? ' ' + esc(x.title) : ''}">${icon.x(15)}</button></div>`;
  openSheet(`${sheetHead(p ? 'Edit project' : 'New project')}<form id="np" novalidate><div class="sheet-body">
      <div class="error on-top" id="np-err" role="alert"></div>
      <div class="field"><label for="np-name">Project name</label><input class="input" id="np-name" maxlength="120" placeholder="What is the project?" value="${esc(d.name)}"></div>
      <div class="row"><div class="field"><label id="np-ll">Led by</label><button type="button" class="input date-btn" id="np-lead"></button></div><div class="field"><label id="np-dl">Dates</label><button type="button" class="input date-btn" id="np-dates"></button></div></div>
      ${p ? '' : '<div class="field"><label>Tasks</label><div id="np-list"></div></div>'}
      </div>
    <div class="sheet-foot"><span class="foot-note">${p ? '' : 'You can add tasks later too'}</span><span class="grow"></span><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">${p ? 'Save changes' : 'Create project'}</button></div></form>`, (ov) => {
    ov.firstElementChild.classList.add('sheet-mid');
    const top = () => {
      const l = person(d.lead);
      $('#np-lead', ov).innerHTML = `${avatar(l, 'sm')}<span>${esc(l.full_name)}</span>${icon.chev(16)}`;
      $('#np-dates', ov).innerHTML = `${icon.cal(17)}<span>${d.from ? esc(spanLabel(d.from, d.to)) : 'Pick the dates'}</span>${icon.chev(16)}`; $('#np-dates', ov).classList.toggle('placeholder', !d.from);
    };
    const list = $('#np-list', ov);
    const draw = (focus = '') => {
      if (!list) return;
      list.innerHTML = d.tasks.map((t, i) => `<section>${line(t, String(i), false)}${t.subs.map((x, j) => line(x, `${i}.${j}`, true)).join('')}<button type="button" class="pl-add" data-sub="${i}">${icon.plus(14)}Add sub-task</button></section>`).join('') + `<button type="button" class="pl-add" data-task-add>${icon.plus(14)}Add task</button>`;
      if (focus) $(`[data-p="${focus}"] .np-in`, list)?.focus();
    };
    const add = (i = null) => { // i: the task that gets a sub-task
      if (i == null) { d.tasks.push(row(d.tasks.at(-1)?.who || d.lead)); draw(String(d.tasks.length - 1)); }
      else { const t = d.tasks[i]; t.subs.push(row(t.who)); draw(`${i}.${t.subs.length - 1}`); }
    };
    top(); draw();
    $('#np-lead', ov).addEventListener('click', (e) => personMenu(e.currentTarget, d.lead, (id) => { d.tasks.forEach((t) => { if (!t.title && !t.subs.length && t.who === d.lead) t.who = id; }); d.lead = id; top(); draw(); }));
    $('#np-dates', ov).addEventListener('click', (e) => openDatePop(e.currentTarget, { from: d.from, to: d.to, range: true, onDone: (a, b) => { d.from = a; d.to = b; top(); } }));
    list?.addEventListener('input', (e) => { const r = e.target.closest('[data-p]'); if (r) at(r.dataset.p).title = e.target.value; });
    // Enter goes on to the next line, so a plan can be typed in one go.
    list?.addEventListener('keydown', (e) => { if (e.key !== 'Enter' || !e.target.matches('.np-in')) return; e.preventDefault(); if (!e.target.value.trim()) return; const [i, j] = e.target.closest('[data-p]').dataset.p.split('.'); add(j === undefined ? null : +i); });
    list?.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.sub) return add(+b.dataset.sub);
      if ('taskAdd' in b.dataset) return add();
      const path = b.closest('[data-p]').dataset.p, x = at(path), [i, j] = path.split('.').map(Number);
      if ('w' in b.dataset) personMenu(b, x.who, (id) => { x.who = id; draw(); });
      else if ('d' in b.dataset) openDatePop(b, { from: x.from || d.from, to: x.from ? x.to : '', range: true, onDone: (a, z) => { x.from = a; x.to = z; draw(); } });
      else if ('x' in b.dataset) { if (path.includes('.')) d.tasks[i].subs.splice(j, 1); else d.tasks.splice(i, 1); draw(); }
    });
    $('#np', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('#np-err', ov), name = $('#np-name', ov).value.trim();
      clearFormError(ov);
      if (!name) return formError(ov, '#np-err', 'Give the project a name.', '#np-name');
      if (d.tasks.some((t) => !t.title.trim() && t.subs.some((x) => x.title.trim()))) { err.textContent = 'Give every task that has sub-tasks a name.'; return; }
      const out = (x) => ({ title: x.title.trim(), assigned_to: x.who, start_date: x.from || null, due_date: x.to || null }), base = { name, lead_id: d.lead, start_date: d.from || null, end_date: d.to || null };
      const btn = $('button[type=submit]', ov); btn.disabled = true;
      try {
        if (p) { Object.assign(p, await store.updateProject(p.id, base)); closeSheet(); route(); toast('Project updated', '', 'blue', icon.check); return; }
        const id = await store.createProject({ ...base, tasks: d.tasks.filter((t) => t.title.trim()).map((t) => ({ ...out(t), subs: t.subs.filter((x) => x.title.trim()).map(out) })) });
        [state.projects] = await Promise.all([store.listProjects(), loadTasks()]);
        closeSheet(); location.hash = '#/projects/' + encodeURIComponent(id); updateCounts();
        toast('Project created', projectInfo(projectOf(id)).people.length > 1 ? 'Everyone in it has been told.' : '', 'green', icon.check);
      } catch (ex) { err.textContent = ex.message; btn.disabled = false; }
    });
  });
}

// ---------- Workload: who has how much on their plate ----------
// This and next week look at open work; This month adds what was finished; past dates show finished work only.
const wl = { mode: 'week', from: '', to: '', draft: null, rows: null, seen: null };
const workPeople = () => state.profiles.filter((p) => p.active && !p.deleted_at && (isAdmin() || p.id === state.me.id || p.manager_id === state.me.id || (p.role === 'member' && !p.manager_id && p.department_id && p.department_id === state.me.department_id)));
const countsAsWork = (t) => !isMeeting(t) && !hasSubs(t);
function wlRange() {
  const mon = mondayOf(new Date()), d = new Date();
  if (wl.mode === 'next') return [isoOf(addDays(mon, 7)), isoOf(addDays(mon, 13))];
  if (wl.mode === 'month') return [isoOf(new Date(d.getFullYear(), d.getMonth(), 1)), isoOf(new Date(d.getFullYear(), d.getMonth() + 1, 0))];
  if (wl.mode === 'custom') return [wl.from, wl.to];
  return [isoOf(mon), isoOf(addDays(mon, 6))];
}
// Columns: days for a week, weeks for up to ten weeks, months beyond that.
function wlCols(from, to) {
  const n = daysBetween(from, to), cols = [], mon = (iso) => dayOf(iso).toLocaleDateString('en-IN', { month: 'short' });
  if (n <= 7) { for (let i = 0; i < n; i++) { const a = isoOf(addDays(dayOf(from), i)); cols.push({ a, b: a, l1: dayOf(a).toLocaleDateString('en-IN', { weekday: 'short' }), l2: String(dayOf(a).getDate()) }); } return cols; }
  for (let a = from; a <= to;) {
    const end = n <= 70 ? isoOf(addDays(mondayOf(dayOf(a)), 6)) : isoOf(new Date(dayOf(a).getFullYear(), dayOf(a).getMonth() + 1, 0)), b = end < to ? end : to;
    cols.push(n <= 70 ? { a, b, l1: a === b ? String(dayOf(a).getDate()) : `${dayOf(a).getDate()}–${dayOf(b).getDate()}`, l2: mon(b) } : { a, b, l1: mon(a), l2: a.slice(0, 4) });
    a = isoOf(addDays(dayOf(b), 1));
  }
  return cols;
}
function renderWorkload() {
  const today = localToday(), mon = mondayOf(new Date());
  if (wl.mode === 'custom' && !wl.from) { wl.from = isoOf(addDays(mon, -28)); wl.to = isoOf(addDays(mon, -1)); }
  // Managers can count all of their team's work, but not read the tasks they are not part of.
  if (!isAdmin() && wl.seen !== state.tasks) { wl.seen = state.tasks; store.teamWorkload().then((r) => { wl.rows = r; if (r && location.hash === '#/team-kpi/workload') renderWorkload(); }).catch(() => {}); }
  const source = !isAdmin() && wl.rows ? wl.rows.map((r) => byId(state.tasks, r.id) || r) : state.tasks;
  const [from, to] = wlRange(), people = workPeople(), ids = new Set(people.map((p) => p.id)), pool = source.filter((t) => countsAsWork(t) && ids.has(t.assigned_to));
  const isLateT = (t) => t.status !== 'completed' && t.due_date && t.due_date < today, isIn = (d) => d && d >= from && d <= to;
  const doneDay = (t) => t.completed_at && localDay(t.completed_at), late = (t) => t.due_date && doneDay(t) > t.due_date;
  const past = to < today, week = wl.mode === 'week', nextWk = wl.mode === 'next';
  // which tasks count, and the day each one sits on
  const items = pool.filter((t) => t.status === 'completed' ? !week && !nextWk && isIn(doneDay(t)) : week || (!past && isIn(t.due_date)))
    .map((t) => ({ t, day: t.status === 'completed' ? doneDay(t) : t.due_date, kind: t.status === 'completed' ? (past ? (late(t) ? 'late' : 'ontime') : 'done') : isLateT(t) ? 'overdue' : t.status }));
  const K = past ? [['ontime', 'On time', 'green'], ['late', 'Late', 'orange']] : [...(week || nextWk ? [] : [['done', 'Finished', 'green']]), ['overdue', 'Overdue', 'red'], ['in_progress', 'In progress', 'blue'], ['not_started', 'Not started', 'purple'], ['on_hold', 'On hold', 'yellow']];
  const order = Object.fromEntries(K.map(([k], i) => [k, i]));
  const rows = people.map((p) => ({ p, l: items.filter((x) => x.t.assigned_to === p.id).sort((a, b) => order[a.kind] - order[b.kind] || (a.day || '9').localeCompare(b.day || '9')) })).sort((a, b) => b.l.length - a.l.length || a.p.full_name.localeCompare(b.p.full_name));
  let cols = wlCols(from, to);
  if (week || nextWk) cols = cols.filter((c, i) => i < 5 || items.some((x) => x.day === c.a)); // weekends only when something is due then
  const max = Math.max(1, ...rows.map((r) => r.l.length)), top = rows[0], overdue = pool.filter(isLateT).length, n = items.length;
  const done = items.filter((x) => x.t.status === 'completed'), busy = rows.filter((r) => r.l.length).length;
  const topCard = (label, sub) => top?.l.length ? statCard(label, firstName(top.p), sub) : statCard(label, 'No one', 'nothing here yet');
  const month = dayOf(from).toLocaleDateString('en-IN', { month: 'long' }), span = spanLabel(from, to);
  const title = week ? 'Workload' : `Workload, ${span}`, unit = cols[0] && cols[0].a === cols[0].b ? 'day' : daysBetween(from, to) <= 70 ? 'week' : 'month';
  const tiles = past ? [heroCard(span, nTasks(n), `finished in these ${daysBetween(from, to)} days`), topCard('Most finished', nTasks(top?.l.length || 0)), statCard('On time', n ? pct(1 - items.filter((x) => x.kind === 'late').length / n) : 'None', n ? `${n - items.filter((x) => x.kind === 'late').length} of ${nTasks(n)}` : 'nothing finished'), statCard('Finished late', items.filter((x) => x.kind === 'late').length, 'after the due date')]
    : week ? [heroCard('Due by Sunday', nTasks(items.filter((x) => x.day && x.day <= to).length), `of ${n} open across ${plural(busy, 'person', 'people')}`), topCard('Most open work', `${top?.l.length} open, ${top?.l.filter((x) => isIn(x.day)).length} due this week`), statCard('Lighter loads', plural(rows.filter((r) => r.l.length <= 2).length, 'person', 'people'), 'with 2 open tasks or fewer'), statCard('Overdue', overdue, 'across the team', overdue > 0)]
    : nextWk ? [heroCard('Due next week', nTasks(n), `${span}, across ${plural(busy, 'person', 'people')}`), topCard('Most work', `${nTasks(top?.l.length || 0)} due`), statCard('Nothing due', plural(rows.length - busy, 'person', 'people'), 'free to take more'), statCard('Overdue', overdue, 'still open today', overdue > 0)]
    : [heroCard(wl.mode === 'month' ? month : span, nTasks(n), `${done.length} finished, ${n - done.length} still to do`), topCard('Most work', nTasks(top?.l.length || 0)), statCard('Finished', n ? pct(done.length / n) : 'None', `${done.length} of ${nTasks(n)}`), statCard('Overdue', overdue, 'across the team', overdue > 0)];
  const sub = past ? 'Past dates show the work each person finished. One block is one task.' : week ? 'Who has how much on their plate, counted from open tasks. One block is one task.' : nextWk ? 'What is due next week. One block is one task.' : `Everything finished or due in ${wl.mode === 'month' ? month : 'these dates'}. One block is one task.`;
  const colSub = past ? `Each column counts tasks finished that ${unit}.` : week || nextWk ? 'The day columns count tasks due that day.' : `Each column counts tasks finished or due that ${unit}.`;
  const barHead = past ? 'Finished tasks' : week ? 'Open tasks' : nextWk ? 'Due next week' : wl.mode === 'month' ? 'Tasks this month' : 'Tasks in these dates';
  const tools = `<div class="segmented" role="group" aria-label="Dates">${[['week', 'This week'], ['next', 'Next week'], ['month', 'This month'], ['custom', 'Custom']].map(([k, l]) => `<button type="button" class="${wl.mode === k ? 'active' : ''}" data-wl="${k}">${l}</button>`).join('')}</div>`;
  $('#view').innerHTML = pageHTML(perfHead('load', sub, tools), `<div class="tiles">${tiles.join('')}</div>
    <div class="wl-cols ${wl.mode === 'custom' ? 'has-cal' : ''}">
      <div class="card wl"><div class="bar"><div class="grow"><h2>${esc(title)}</h2><p class="card-sub">${esc(colSub)}</p></div><div class="legend">${K.map(([, l, t]) => `<span class="tone-${t}"><i></i>${l}</span>`).join('')}</div></div>
        <div class="wl-scroll"><table style="--cols:${cols.length}"><thead><tr><th>Person</th>${cols.map((c) => `<th class="c ${c.a <= today && c.b >= today && !past ? 'now' : ''}">${esc(c.l1)}<br>${esc(c.l2)}</th>`).join('')}<th colspan="2" class="b">${barHead}</th></tr></thead><tbody>
        ${rows.map(({ p, l }) => `<tr><td><a class="who2" href="#/kpi/${encodeURIComponent(p.id)}">${avatar(p)}<div><b>${esc(p.full_name)}</b><small>${esc(p.team_id ? teamName(p.team_id) : p.department_id ? deptName(p.department_id) : roleLabel(p.role))}</small></div></a></td>
          ${cols.map((c) => { const k = l.filter((x) => x.day >= c.a && x.day <= c.b).length; return `<td class="c"><span class="${k ? 'on' : ''}">${k || ''}</span></td>`; }).join('')}
          <td class="b"><div class="blocks" style="--max:${max}">${l.map((x) => `<i class="tone-${K[order[x.kind]][2]}" data-task="${esc(x.t.id)}" title="${esc(`${x.t.title || 'A task you are not part of'}. ${K[order[x.kind]][1]}${x.day ? ', ' + fmtDate(x.day) : ''}`)}"></i>`).join('')}</div></td><td class="n"><b>${l.length}</b></td></tr>`).join('')}</tbody></table></div></div>
      ${wl.mode === 'custom' ? '<aside class="card wl-cal" aria-label="Custom dates"></aside>' : ''}
    </div>`, 'kpi-page');
  bindPerfTabs();
  $$('[data-wl]').forEach((b) => b.addEventListener('click', () => { wl.mode = b.dataset.wl; wl.draft = null; renderWorkload(); }));
  $$('.blocks [data-task]').forEach((b) => b.addEventListener('click', () => openTask(byId(state.tasks, b.dataset.task))));
  if (wl.mode === 'custom') drawWlCal();
}
// The calendar beside the numbers: click a start day, then an end day, then Show.
function drawWlCal() {
  const box = $('.wl-cal'), d = wl.draft ||= { from: wl.from, to: wl.to, month: (() => { const m = dayOf(wl.from); m.setDate(1); return m; })(), picking: false };
  const y1 = Math.min(new Date().getFullYear(), ...state.tasks.map((t) => +(t.created_at || '9999').slice(0, 4))), y2 = Math.max(new Date().getFullYear() + 1, d.month.getFullYear());
  const n = d.from ? daysBetween(d.from, d.to || d.from) : 0, same = d.from === wl.from && (d.to || d.from) === wl.to;
  box.innerHTML = `<h2>Custom dates</h2><div class="wc-ft"><label>From<span>${d.from ? esc(dayMon(d.from, true)) : 'Pick a day'}</span></label><label>To<span>${d.to ? esc(dayMon(d.to, true)) : 'Pick a day'}</span></label></div>
    <div class="dp-head"><button type="button" class="icon-btn" data-mv="-1" aria-label="Previous month">${icon.chevL(18)}</button>
      <select class="select sm" id="wc-m" aria-label="Month">${Array.from({ length: 12 }, (_, i) => `<option value="${i}" ${i === d.month.getMonth() ? 'selected' : ''}>${new Date(2026, i, 1).toLocaleDateString('en-IN', { month: 'long' })}</option>`).join('')}</select>
      <select class="select sm" id="wc-y" aria-label="Year">${Array.from({ length: y2 - y1 + 1 }, (_, i) => y1 + i).map((y) => `<option ${y === d.month.getFullYear() ? 'selected' : ''}>${y}</option>`).join('')}</select>
      <button type="button" class="icon-btn" data-mv="1" aria-label="Next month">${icon.chevR(18)}</button></div>
    ${monthGrid(d.month, d.from, d.to)}
    <p class="card-sub">Click a start day, then an end day. Pick a month and year above to go further back.</p>
    <div class="wc-foot"><button type="button" class="btn" data-clear>Clear</button><button type="button" class="btn primary" data-show ${d.from && !same ? '' : 'disabled'}>${same ? `Showing ${plural(n, 'day')}` : `Show ${plural(n || 0, 'day')}`}</button></div>`;
  $$('[data-mv]', box).forEach((b) => b.addEventListener('click', () => { d.month = new Date(d.month.getFullYear(), d.month.getMonth() + +b.dataset.mv, 1); drawWlCal(); $(`[data-mv="${b.dataset.mv}"]`, box).focus(); }));
  $('#wc-m', box).addEventListener('change', (e) => { d.month = new Date(d.month.getFullYear(), +e.target.value, 1); drawWlCal(); });
  $('#wc-y', box).addEventListener('change', (e) => { d.month = new Date(+e.target.value, d.month.getMonth(), 1); drawWlCal(); });
  $$('[data-d]', box).forEach((b) => b.addEventListener('click', () => {
    const v = b.dataset.d;
    if (d.picking && v >= d.from) { d.to = v; d.picking = false; } else { d.from = v; d.to = ''; d.picking = true; }
    drawWlCal(); $(`[data-d="${v}"]`, box)?.focus();
  }));
  $('[data-clear]', box).addEventListener('click', () => { Object.assign(d, { from: '', to: '', picking: false }); drawWlCal(); });
  $('[data-show]', box).addEventListener('click', () => { wl.from = d.from; wl.to = d.to || d.from; d.to = wl.to; d.picking = false; renderWorkload(); });
}

// =====================================================================
//  People & teams
// =====================================================================
// Departments & teams (admins): one card per department with its leads, a few
// task numbers and its teams (expand a team to see its people and their load).
// Each card opens a full department page at #/departments/<id>.
const DEPT_TONES = ['purple', 'orange', 'green', 'blue', 'yellow', 'red'];
const deptTone = (id) => DEPT_TONES[Math.max(0, state.departments.findIndex((d) => d.id === id)) % DEPT_TONES.length];
const deptInitials = (name) => { const w = name.trim().split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x[0])); return (w.length > 1 ? w[0][0] + w[1][0] : name.trim().slice(0, 2)).toUpperCase(); };
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const deptOpen = new Set();   // team ids expanded on the People page (kept while the app is open)
const ROLE_TONE = { admin: 'purple', manager: 'blue', member: 'gray' };
// Task numbers for a set of people (tasks assigned to them; meetings left out).
function workOf(ids) {
  const set = new Set(ids), today = localToday();
  const mine = state.tasks.filter((t) => countsAsWork(t) && set.has(t.assigned_to));
  const open = mine.filter((t) => t.status !== 'completed'), done = mine.filter((t) => t.status === 'completed');
  const dueDone = done.filter((t) => t.due_date && t.completed_at);
  const late = dueDone.filter((t) => istDate(t.completed_at) > t.due_date).length;
  return {
    tasks: mine, open, done, late,
    overdue: open.filter((t) => t.due_date && t.due_date < today),
    rate: mine.length ? done.length / mine.length : null,
    onTime: dueDone.length ? 1 - late / dueDone.length : null,
    byStatus: Object.fromEntries(STATUSES.map((s) => [s.id, mine.filter((t) => t.status === s.id).length])),
  };
}
const istDate = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
function deptPeople(d, live = state.profiles.filter((p) => !p.deleted_at)) {
  const teams = state.teams.filter((t) => t.department_id === d.id).sort((a, b) => a.name.localeCompare(b.name));
  const people = live.filter((p) => p.department_id === d.id);
  const leads = people.filter((p) => p.active && (p.role === 'manager' || p.role === 'admin'));
  const loose = people.filter((p) => !p.team_id || !teams.some((t) => t.id === p.team_id));
  return { teams, people, leads, loose };
}
const joinNames = (l) => l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
const leadsText = (leads) => leads.length ? `Led by ${joinNames(leads.length > 3 ? [...leads.slice(0, 2).map((p) => p.full_name), `${leads.length - 2} more`] : leads.map((p) => p.full_name))}` : 'No manager yet';
// Finished first, then what is open.
const workParts = (w) => ['completed', 'not_started', 'in_progress', 'on_hold'].map((id) => ({ label: statusOf(id).label, tone: statusOf(id).tone, n: w.byStatus[id] }));

function deptCard(d, live) {
  const { teams, people, leads, loose } = deptPeople(d, live), n = workOf(people.map((p) => p.id)), tone = deptTone(d.id);
  const row = (key, name, ps, t) => {
    const w = workOf(ps.map((p) => p.id)), open = deptOpen.has(key);
    return `<div class="dteam tone-${tone} ${open ? 'open' : ''}"><button type="button" class="dt-row" data-team-toggle="${esc(key)}" aria-expanded="${open}">${icon.chevR(15)}<b>${esc(name)}</b>${ps.length ? avatarStack(ps, 3) : '<span>No one yet</span>'}<em>${w.open.length} open</em></button>
      ${open ? `<div class="dt-in">${ps.map((p) => { const x = workOf([p.id]); return `<button type="button" data-member="${esc(p.id)}">${avatar(p, 'sm')}<span>${esc(p.full_name)}</span>${x.overdue.length ? `<span class="bad">${x.overdue.length} overdue</span>` : ''}<em>${x.open.length} open</em></button>`; }).join('')}
        ${t ? `<div class="dt-acts"><button type="button" class="link-btn" data-add-person="${esc(d.id)}" data-team="${esc(t.id)}">Add person</button><button type="button" class="link-btn" data-edit-team="${esc(t.id)}">Rename team</button><button type="button" class="link-btn" data-del-team="${esc(t.id)}">Delete team</button></div>` : ''}</div>` : ''}</div>`;
  };
  return `<article class="card dcard"><header><span class="badge2 tone-${tone}" aria-hidden="true">${esc(deptInitials(d.name))}</span><div class="grow"><h3>${esc(d.name)}</h3><p>${esc(leadsText(leads))}</p></div>
      <button type="button" class="icon-btn" data-edit-dept="${esc(d.id)}" aria-label="Rename ${esc(d.name)}" title="Rename">${icon.pencil(16)}</button><button type="button" class="icon-btn" data-del-dept="${esc(d.id)}" aria-label="Delete ${esc(d.name)}" title="Delete">${icon.trash(16)}</button></header>
    <div class="dnums"><div><b>${people.length}</b>People</div><div><b>${n.open.length}</b>Open</div><div><b class="${n.overdue.length ? 'bad' : ''}">${n.overdue.length}</b>Overdue</div><div><b>${n.done.length}</b>Done</div></div>
    ${splitBar(workParts(n), 'thin')}<p class="card-sub">${n.rate === null ? 'No tasks yet' : `${pct(n.rate)} done${n.onTime === null ? '' : `, ${pct(n.onTime)} on time`}`}</p>
    <div class="dteams">${teams.map((t) => row(t.id, t.name, people.filter((p) => p.team_id === t.id), t)).join('')}${loose.length ? row('loose:' + d.id, teams.length ? 'Not in a team' : 'Everyone', loose, null) : ''}${!teams.length && !loose.length ? '<p class="card-sub">No teams or people yet.</p>' : ''}</div>
    <footer><button type="button" class="btn ghost" data-add-team="${esc(d.id)}">${icon.plus(16)}Add team</button><button type="button" class="btn ghost" data-add-person="${esc(d.id)}">${icon.plus(16)}Add person</button><span class="grow"></span><a class="link-btn2" href="#/departments/${encodeURIComponent(d.id)}">Open department${icon.chevR(15)}</a></footer></article>`;
}

// Full page for one department: numbers, each team with its people and their load, what is late and what was finished.
function renderDepartment(id) {
  const d = byId(state.departments, id);
  if (!d) { location.hash = '#/people'; return; }
  const { teams, people, leads, loose } = deptPeople(d), w = workOf(people.map((p) => p.id));
  const load = new Map(people.map((p) => [p.id, workOf([p.id])])), max = Math.max(1, ...[...load.values()].map((x) => x.open.length));
  const groups = [...teams.map((t) => ({ t, ps: people.filter((p) => p.team_id === t.id) })), ...(loose.length ? [{ t: null, ps: loose }] : [])];
  const task = (t, right) => `<button type="button" class="drow" data-open-task="${esc(t.id)}">${avatar(person(t.assigned_to), 'sm')}<span><b>${esc(t.title)}</b><small>${esc(person(t.assigned_to).full_name)}</small></span>${right}</button>`;
  const overdue = [...w.overdue].sort((a, b) => a.due_date.localeCompare(b.due_date));
  const recent = w.done.filter((t) => t.completed_at).sort((a, b) => b.completed_at.localeCompare(a.completed_at)).slice(0, 6);
  $('#view').innerHTML = pageHTML({ ic: icon.team, tone: deptTone(d.id), title: d.name, sub: leadsText(leads), back: { href: '#/people', label: 'People & Teams' },
    primary: `<button type="button" class="btn primary" data-add-person="${esc(d.id)}" aria-label="Add person">${icon.plus(16)}<span>Add person</span></button>` },
  `<div class="tiles">
      ${heroCard('On time', w.onTime === null ? 'None yet' : pct(w.onTime), w.done.length ? `${nTasks(w.done.length)} completed, ${w.late} of them late` : 'No tasks completed yet', w.onTime === null ? '' : ringSvg(w.onTime))}
      ${statCard('People', people.length, plural(teams.length, 'team'))}${statCard('Open tasks', w.open.length, `${w.byStatus.in_progress} in progress`)}${statCard('Overdue', w.overdue.length, w.overdue.length ? 'needs attention' : 'all on track', w.overdue.length > 0)}
    </div>
    <div class="card"><div class="bar"><h2 class="grow">Where the work is</h2><div class="legend">${workParts(w).map((s) => `<span class="tone-${s.tone}"><i></i>${s.label} <b>${s.n}</b></span>`).join('')}</div></div>${splitBar(workParts(w))}</div>
    <div class="two"><div class="stack2">${groups.map(({ t, ps }) => `<div class="card dlist"><div class="bar"><h2 class="grow">${t ? esc(t.name) : 'Not in a team'}</h2><span class="muted">${plural(ps.length, 'person', 'people')}</span></div>
        ${[...ps].sort((a, b) => load.get(b.id).open.length - load.get(a.id).open.length || a.full_name.localeCompare(b.full_name)).map((p) => { const x = load.get(p.id); return `<button type="button" class="drow" data-member="${esc(p.id)}">${avatar(p, 'sm')}<span><b>${esc(p.full_name)}</b></span>${x.overdue.length ? `<em class="pill tone-red">${x.overdue.length} overdue</em>` : ''}<i class="meter2"><i style="width:${Math.round(x.open.length / max * 100)}%"></i></i><b class="num">${x.open.length}</b></button>`; }).join('') || '<p class="card-sub">No one in this team yet.</p>'}</div>`).join('') || '<div class="card"><p class="card-sub">No teams or people yet.</p></div>'}</div>
      <div class="stack2"><div class="card dlist"><h2>Overdue</h2>${overdue.length ? overdue.slice(0, 8).map((t) => task(t, dueChip(t))).join('') + (overdue.length > 8 ? `<p class="card-sub">and ${overdue.length - 8} more</p>` : '') : '<p class="card-sub">Nothing is overdue.</p>'}</div>
        <div class="card dlist"><h2>Recently finished</h2>${recent.map((t) => task(t, `<small>${esc(fmtDate(istDate(t.completed_at)))}</small>`)).join('') || '<p class="card-sub">Nothing completed yet.</p>'}</div></div></div>`);
  bindPeople();
}

async function renderPeople() {
  const here = location.hash;
  try { state.invitations = await store.listInvitations(); } catch { state.invitations = []; }
  if (location.hash !== here) return;
  const live = state.profiles.filter((p) => !p.deleted_at);
  const visible = isAdmin() ? live : live.filter((p) => p.department_id === state.me.department_id || p.manager_id === state.me.id);
  const pending = state.invitations.filter((i) => !i.accepted_at);
  const rank = { admin: 0, manager: 1, member: 2 }, dOrder = (p) => { const i = state.departments.findIndex((d) => d.id === p.department_id); return i < 0 ? 99 : i; };
  visible.sort((a, b) => dOrder(a) - dOrder(b) || rank[a.role] - rank[b.role] || a.full_name.localeCompare(b.full_name));
  $('#view').innerHTML = pageHTML({ ic: icon.people, tone: 'green', title: 'People & Teams', sub: isAdmin() ? 'Add people, set roles and organise departments and teams.' : `People in ${deptName(state.me.department_id)}.`,
    primary: `<button type="button" class="btn primary" data-add-person="" aria-label="Add person">${icon.plus(16)}<span>Add person</span></button>` },
  `${isAdmin() ? `<section><div class="bar sec-bar"><div class="grow"><h2 class="sec">Departments</h2><p class="card-sub">${state.departments.length ? `${plural(state.departments.length, 'department')}, ${plural(state.teams.length, 'team')}` : 'Add a department, then its teams.'}</p></div><button type="button" class="btn" data-add-dept>${icon.plus(16)}Add department</button></div>
      <div class="dgrid">${state.departments.map((d) => deptCard(d, live)).join('')}</div></section>` : ''}
    ${pending.length ? `<section><h2 class="sec">Waiting to activate</h2><p class="card-sub">Create the account with a password you choose, or send the invite so they do it themselves.</p><div class="ncard">${pending.map((i) => `<div class="inv"><span class="avatar tone-gray">${esc(initials(i.full_name || i.email))}</span><div class="grow"><b>${esc(i.full_name || i.email)}</b><small>${esc([i.email, roleLabel(i.role), byId(state.teams, i.team_id)?.name].filter(Boolean).join(', '))}</small></div>
      <button type="button" class="btn sm" data-copy="${esc(i.email)}">Copy invite</button><button type="button" class="btn sm" data-activate="${esc(i.email)}">Activate now</button><button type="button" class="icon-btn" data-del-inv="${esc(i.email)}" aria-label="Remove invitation" title="Remove invitation">${icon.trash(16)}</button></div>`).join('')}</div></section>` : ''}
    <section><h2 class="sec">Directory</h2><p class="card-sub">${plural(visible.length, 'person', 'people')}</p>
      <div class="tb-wrap"><table class="tb dir"><thead><tr><th>Person</th><th>Department</th><th>Team</th><th>Role</th><th>Open tasks</th><th></th></tr></thead><tbody>
      ${visible.map((p) => `<tr class="${p.active ? '' : 'off'}"><td><div class="who2">${avatar(p)}<div><b>${esc(p.full_name)}${p.id === state.me.id ? ' (you)' : ''}</b><small>${esc(p.title || p.email)}</small></div></div></td><td>${p.department_id ? esc(deptName(p.department_id)) : ''}</td><td>${p.team_id ? esc(teamName(p.team_id)) : ''}</td>
        <td><span class="pill tone-${ROLE_TONE[p.role]}">${esc(roleLabel(p.role))}</span>${p.active ? '' : ' <span class="pill tone-gray">Inactive</span>'}</td><td>${workOf([p.id]).open.length}</td><td class="act">${isAdmin() ? `<button type="button" class="btn sm" data-member="${esc(p.id)}" aria-label="Edit ${esc(p.full_name)}">Edit</button>` : canSeeKpi(p) ? `<a class="btn sm" href="#/kpi/${encodeURIComponent(p.id)}">Performance</a>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`);
  bindPeople();
}
// Managers see their own numbers and their team members'; admins see everyone's.
const canSeeKpi = (p) => isAdmin() || p.id === state.me.id || (p.role === 'member' && (p.manager_id === state.me.id || (!p.manager_id && state.me.department_id && p.department_id === state.me.department_id && (!state.me.team_id || p.team_id === state.me.team_id))));

// Buttons shared by the People page and the department page.
function bindPeople() {
  const on = (sel, fn) => $$(`#view [data-${sel}]`).forEach((b) => b.addEventListener('click', () => fn(b.getAttribute(`data-${sel}`), b)));
  const again = async () => { await loadAll(); route(); };
  const nameIt = async (opts, save, done) => {
    const v = (await promptDialog({ ...opts, single: true }))?.trim();
    if (!v || v === opts.value) return;
    try { await save(v); await again(); toast(done, v, 'green', icon.check); } catch (ex) { fail(new Error(/duplicate key/i.test(ex.message) ? 'That name is already used.' : ex.message)); }
  };
  on('team-toggle', (k) => { if (!deptOpen.delete(k)) deptOpen.add(k); renderPeople(); });
  on('member', (id) => openPersonEditor(person(id)));
  on('open-task', (id) => openTask(byId(state.tasks, id)));
  on('add-person', (id, b) => openInvite(id, b.dataset.team || ''));
  on('add-dept', () => nameIt({ title: 'Add a department', placeholder: 'e.g. Marketing', confirm: 'Add department' }, (v) => store.createDepartment(v), 'Department added'));
  on('add-team', (id) => nameIt({ title: `Add a team to ${deptName(id)}`, placeholder: 'e.g. Support', confirm: 'Add team' }, (v) => store.createTeam(v, id), 'Team added'));
  on('edit-dept', (id) => nameIt({ title: 'Rename department', value: deptName(id) }, (v) => store.renameDepartment(id, v), 'Renamed'));
  on('edit-team', (id) => nameIt({ title: 'Rename team', value: teamName(id) }, (v) => store.renameTeam(id, v), 'Renamed'));
  const del = async (what, fn) => { if (!await confirmDialog({ title: `Delete ${what}?`, body: 'The people in it stay, but will no longer be in it.' })) return; try { await fn(); await again(); } catch (ex) { fail(ex); } };
  on('del-dept', (id) => del(`the ${deptName(id)} department`, () => store.deleteDepartment(id)));
  on('del-team', (id) => del(`the ${teamName(id)} team`, () => store.deleteTeam(id)));
  on('activate', (e) => { const inv = state.invitations.find((i) => i.email === e); if (inv) openActivate(inv); });
  on('del-inv', async (e) => { try { await store.deleteInvitation(e); renderPeople(); } catch (ex) { fail(ex); } });
  on('copy', async (e) => {
    const text = `You've been added to ${appName()}. Open ${location.origin + location.pathname}, choose "Activate your account" and sign up with ${e}.`;
    try { await navigator.clipboard.writeText(text); toast('Invite message copied', 'Paste it into email or chat.', 'green', icon.check); } catch { prompt('Copy this message', text); }
  });
}

// =====================================================================
//  Platforms (per department; managers manage their own department's)
// =====================================================================
function renderPlatforms() {
  const depts = isAdmin() ? state.departments : state.departments.filter((d) => d.id === state.me.department_id);
  const used = (id) => state.tasks.filter((t) => t.platform_id === id).length, byName = (a, b) => a.name.localeCompare(b.name);
  $('#view').innerHTML = pageHTML({ ic: icon.tag, tone: 'blue', title: 'Platforms', sub: isAdmin() ? 'Each department has its own list. People pick from it when they create a task.' : `The list people in ${deptName(state.me.department_id)} pick from when they create a task.` },
    depts.length ? `<div class="plats">${depts.map((d) => {
      const all = state.platforms.filter((p) => p.department_id === d.id), live = all.filter((p) => !p.archived).sort(byName), gone = all.filter((p) => p.archived).sort(byName), can = canManagePlatforms(d.id), tone = deptTone(d.id);
      return `<section class="card pcard2 tone-${tone}"><header><span class="badge2 tone-${tone}" aria-hidden="true">${esc(deptInitials(d.name))}</span><h2 class="grow">${esc(d.name)}</h2>${live.length ? '<small>Tasks</small>' : ''}</header>
        ${live.map((p) => `<div class="prow">${icon.tag(16)}<span>${esc(p.name)}</span><em>${used(p.id)}</em>${can ? `<button type="button" class="icon-btn" data-plat-rename="${esc(p.id)}" aria-label="Rename ${esc(p.name)}" title="Rename">${icon.pencil(16)}</button><button type="button" class="icon-btn" data-plat-remove="${esc(p.id)}" aria-label="Remove ${esc(p.name)}" title="Remove">${icon.trash(16)}</button>` : ''}</div>`).join('') || '<p class="card-sub">No platforms yet. Tasks for this department show no platform field until you add one.</p>'}
        ${gone.map((p) => `<div class="prow is-gone">${icon.tag(16)}<span>${esc(p.name)}, removed but still on older tasks</span>${can ? `<button type="button" class="btn sm" data-plat-restore="${esc(p.id)}">${icon.undo(15)}Restore</button>` : ''}</div>`).join('')}
        ${can ? `<form data-add-plat="${esc(d.id)}"><input class="input" maxlength="60" placeholder="Add a platform" aria-label="New platform for ${esc(d.name)}"><button type="submit" class="btn primary">${icon.plus(16)}Add</button></form>` : ''}</section>`;
    }).join('')}</div>` : `<div class="empty"><h3>No department</h3><p>Ask an admin to put you in a department to manage its platforms.</p></div>`);
  const reload = async () => { state.platforms = await store.listPlatforms(); renderPlatforms(); };
  $$('[data-add-plat]').forEach((f) => f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('input', f), name = input.value.trim();
    if (!name) return input.focus();
    try { await store.createPlatform(f.dataset.addPlat, name); await reload(); toast('Platform added', `"${name}" can now be picked on tasks.`, 'green', icon.tag); $(`[data-add-plat="${f.dataset.addPlat}"] input`)?.focus(); } catch (ex) { fail(ex); }
  }));
  $$('[data-plat-rename]').forEach((b) => b.addEventListener('click', async () => {
    const pl = byId(state.platforms, b.dataset.platRename), v = (await promptDialog({ title: 'Rename platform', value: pl.name, single: true }))?.trim();
    if (!v || v === pl.name) return;
    try { await store.renamePlatform(pl.id, v); await reload(); toast('Renamed', v, 'green', icon.check); } catch (ex) { fail(ex); }
  }));
  $$('[data-plat-remove]').forEach((b) => b.addEventListener('click', async () => {
    const pl = byId(state.platforms, b.dataset.platRemove);
    if (!await confirmDialog({ title: `Remove "${pl?.name}"?`, body: 'It can no longer be picked. Tasks that already use it keep it, and you can restore it later.', confirm: 'Remove' })) return;
    try { const r = await store.removePlatform(b.dataset.platRemove); await reload(); toast('Platform removed', r === 'archived' ? 'Older tasks keep it.' : '', 'gray', icon.trash); } catch (ex) { fail(ex); }
  }));
  $$('[data-plat-restore]').forEach((b) => b.addEventListener('click', async () => {
    try { await store.restorePlatform(b.dataset.platRestore); await reload(); toast('Platform restored', '', 'green', icon.check); } catch (ex) { fail(ex); }
  }));
}

// =====================================================================
//  Personal to-do list (private to each person)
// =====================================================================
const personalBlocked = () => state.personalError
  ? `<div class="notice">${icon.info(18)}<div>${esc(state.personalError)}</div></div>` : '';

// To-do: several lists shown as cards side by side (like Google Tasks). Each list has
// "Add a task", square checkboxes, a Pending section (with the reason) and a folded
// Completed section. The first list, "My Tasks", always exists.
const DEFAULT_LIST = { id: '', name: 'My Tasks' };
const todoListOf = (t) => (t.list_id && state.todoLists?.some((l) => l.id === t.list_id)) ? t.list_id : '';
const openDone = new Set();   // lists whose Completed section is open
async function renderTodos() {
  const known = state.todoLists !== undefined && !state.personalError;
  if (known) drawTodos();   // show what we have while checking for news
  const seen = () => JSON.stringify([state.todos, state.todoLists, DEFAULT_LIST.name, state.personalError]);
  const before = known ? seen() : null, since = performance.now();
  try {
    const [todos, lists, defName] = await Promise.all([store.listTodos(), store.listTodoLists ? store.listTodoLists().catch(() => null) : null,
      store.getDefaultListName ? store.getDefaultListName().catch(() => '') : '']);
    DEFAULT_LIST.name = defName || 'My Tasks';
    if (location.hash !== '#/todo') return;
    state.todos = saves.merge('todos', todos, since); state.todoLists = lists; state.personalError = '';
  } catch (e) { state.personalError = e.message; }
  // Tasks completed elsewhere tick their linked to-dos.
  for (const td of state.todos) {
    const task = td.task_id && !td.done ? byId(state.tasks, td.task_id) : null;
    if (task && task.status === 'completed') await completeLinkedTodos(task.id);
  }
  if (location.hash !== '#/todo' || before === seen()) return;
  // Something is new: draw again, keeping a to-do that is being typed.
  const typed = $$('.tl-input').filter((i) => i.value).map((i) => [i.closest('[data-list]').dataset.list, i.value, i === document.activeElement]);
  drawTodos();
  typed.forEach(([list, v, on]) => { const i = $(`[data-list="${list}"] .tl-input`); if (i) { i.value = v; if (on) i.focus(); } });
}
// To-do list widths: remembered per list on this device (drag the card's right edge or pick one from the list menu).
const TL_WIDTHS = [{ label: 'Narrow', px: 300 }, { label: 'Medium', px: 360 }, { label: 'Wide', px: 480 }, { label: 'Extra wide', px: 640 }];
const TL_DEFAULT_W = 360, TL_MIN_W = 260, TL_MAX_W = 960;
const tlWidthKey = (listId) => listId || 'default';
function tlWidths() { try { return JSON.parse(localStorage.getItem('taskflow-tl-widths') || '{}') || {}; } catch { return {}; } }
function tlWidth(listId) { const w = Number(tlWidths()[tlWidthKey(listId)]); return w ? Math.min(TL_MAX_W, Math.max(TL_MIN_W, w)) : TL_DEFAULT_W; }
function setTlWidth(listId, px) {
  const all = tlWidths(); const k = tlWidthKey(listId);
  if (!px || px === TL_DEFAULT_W) delete all[k]; else all[k] = Math.round(px);
  try { localStorage.setItem('taskflow-tl-widths', JSON.stringify(all)); } catch {}
}

const TL_TONES = ['purple', 'orange', 'green', 'blue', 'yellow', 'red'];
let tlShown = ''; // the list shown on a phone
function drawTodos() {
  const hasPending = state.todos.some((t) => 'pending' in t) || store.mode === 'demo';
  const listsReady = Array.isArray(state.todoLists);
  const lists = [DEFAULT_LIST, ...(state.todoLists || [])];
  if (!lists.some((l) => l.id === tlShown)) tlShown = '';
  const linked = (t) => { const task = t.task_id ? byId(state.tasks, t.task_id) : null; return task ? `<button type="button" class="pill tone-${statusOf(task.status).tone}" data-open-task="${esc(task.id)}" title="Open the full task">${icon.arrow(12)}Task, ${esc(statusOf(task.status).label)}</button>` : ''; };
  const row = (t) => `<li class="tl-row ${t.done ? 'is-done' : ''} ${t.pending ? 'is-pending' : ''}" data-todo="${esc(t.id)}" ${!t.done && !t.pending ? 'draggable="true"' : ''}>
      <button type="button" class="tl-check" data-toggle role="checkbox" aria-checked="${t.done}" aria-label="${t.done ? 'Mark as not done' : 'Mark as done'}" title="${t.done ? 'Mark as not done' : 'Mark as done'}"><span>${icon.checkmark(13)}</span></button>
      <div class="tl-main"><span class="todo-title" data-edit tabindex="0" title="Click to edit">${esc(t.title)}</span>
        ${t.pending || t.task_id ? `<div class="tl-meta">${t.pending ? `<button type="button" class="pill tone-yellow" data-why title="Edit the reason">${icon.clock(12)}<span class="cut">${esc(t.pending_note || 'No reason given')}</span></button>` : ''}${linked(t)}</div>` : ''}</div>
      <div class="tl-acts">
        ${!t.done && hasPending ? (t.pending ? `<button type="button" class="icon-btn" data-unpend aria-label="Move back to the list" title="Move back to the list">${icon.undo(15)}</button>`
          : `<button type="button" class="icon-btn" data-pend aria-label="Move to Pending" title="Move to Pending">${icon.clock(15)}</button>`) : ''}
        <button type="button" class="icon-btn" data-edit-btn aria-label="Edit" title="Edit">${icon.pencil(15)}</button>
        <button type="button" class="icon-btn" data-del aria-label="Delete" title="Delete">${icon.trash(15)}</button></div></li>`;
  const card = (l, i) => {
    const mine = state.todos.filter((t) => todoListOf(t) === l.id);
    const open = mine.filter((t) => !t.done && !t.pending).sort((a, b) => a.position - b.position);
    const pending = mine.filter((t) => !t.done && t.pending).sort((a, b) => (b.pending_at || '').localeCompare(a.pending_at || ''));
    const done = mine.filter((t) => t.done).sort((a, b) => (b.done_at || '').localeCompare(a.done_at || ''));
    return `<section class="tl-card tone-${TL_TONES[i % TL_TONES.length]} ${l.id === tlShown ? 'shown' : ''}" data-list="${esc(l.id)}" style="--tl-w:${tlWidth(l.id)}px">
      <div class="tl-resize" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Resize ${esc(l.name)}" title="Drag to make the list wider. Double-click to reset."></div>
      <header class="tl-head"><h2 class="tl-name" data-rename tabindex="0" title="Click to rename">${esc(l.name)}</h2>${open.length ? `<b>${open.length}</b>` : ''}<span class="grow"></span>
        <button type="button" class="icon-btn" data-list-menu aria-label="List options" title="List options">${icon.dots(18)}</button></header>
      <div class="tl-in"><form class="tl-add" data-add>${icon.plus(17)}<input class="tl-input" maxlength="300" placeholder="Add a task" aria-label="Add a task to ${esc(l.name)}" ${state.personalError ? 'disabled' : ''}></form>
        <ul class="tl-items" data-items>${open.map(row).join('')}</ul>
        ${!open.length && !pending.length ? `<p class="tl-empty">${done.length ? 'All done here.' : 'Nothing here yet.'}</p>` : ''}
        ${pending.length ? `<div class="tl-sec"><h3>Pending, ${pending.length}</h3><ul class="tl-items">${pending.map(row).join('')}</ul></div>` : ''}
        ${done.length ? `<details class="tl-sec" data-done ${openDone.has(l.id) ? 'open' : ''}><summary>${icon.chevR(15)}Completed, ${done.length}</summary><ul class="tl-items">${done.map(row).join('')}</ul></details>` : ''}</div></section>`;
  };
  $('#view').innerHTML = pageHTML({ ic: icon.list, tone: 'green', title: 'To-do', sub: `Your own lists. Only you can see them.${listsReady ? ' Drag a list by its right edge to make it wider.' : ''}`,
    primary: listsReady ? `<button type="button" class="btn primary" id="tl-new" aria-label="New list">${icon.plus(16)}<span>New list</span></button>` : '' },
  `${personalBlocked()}
    ${!state.personalError && (!hasPending || !listsReady) ? `<div class="notice">${icon.info(18)}<div>${!listsReady ? 'More lists need' : 'Pending needs'} a one-time database update: run supabase/migrations/${!listsReady ? '015_lists_and_repeat' : '010_todo_pending'}.sql in Supabase.</div></div>` : ''}
    ${lists.length > 1 ? `<div class="tl-tabs">${lists.map((l, i) => `<button type="button" class="tone-${TL_TONES[i % TL_TONES.length]} ${l.id === tlShown ? 'on' : ''}" data-tl="${esc(l.id)}">${esc(l.name)}</button>`).join('')}</div>` : ''}
    <div class="tl-board">${lists.map(card).join('')}</div>`);
  bindTodos(hasPending);
}

function bindTodos(hasPending) {
  const view = $('#view');
  const refresh = () => { drawTodos(); updateCounts(); };
  const redraw = () => { if (location.hash === '#/todo') refresh(); else updateCounts(); };   // after a save: the page may have changed
  // Shows a change at once and takes it back if it could not be saved.
  const change = async (id, patch) => {
    const saved = saveTodo(id, patch); refresh();
    try { await saved; return true; } catch (ex) { fail(ex); redraw(); return false; }
  };
  const newList = async () => {
    const name = await promptDialog({ title: 'New list', placeholder: 'e.g. Calls to make', confirm: 'Create list', single: true });
    if (!name?.trim()) return;
    try { const l = await store.addTodoList(name.trim()); state.todoLists.push(l); tlShown = l.id; refresh(); $(`[data-list="${l.id}"] .tl-input`)?.focus(); toast('List created', l.name, 'green', icon.list); } catch (ex) { fail(ex); }
  };
  $('#tl-new')?.addEventListener('click', newList);
  $$('[data-tl]').forEach((b) => b.addEventListener('click', () => { tlShown = b.dataset.tl; drawTodos(); }));

  $$('.tl-card', view).forEach((cardEl) => {
    const listId = cardEl.dataset.list;
    const l = listId ? byId(state.todoLists, listId) : DEFAULT_LIST;
    // add
    $('[data-add]', cardEl).addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('.tl-input', cardEl); const title = input.value.trim(); if (!title) return;
      const open = state.todos.filter((t) => todoListOf(t) === listId && !t.done && !t.pending);
      const top = open.length ? Math.min(...open.map((t) => t.position)) - 1 : Date.now() / 1000;
      input.value = '';
      const box = () => $(`[data-list="${listId}"] .tl-input`);
      const { saved } = createTodo(title, top, null, listId || null);
      refresh(); box()?.focus();
      try { await saved; } catch (ex) { const typed = box()?.value; redraw(); if (box()) box().value = typed || title; fail(ex); }
    });
    // rename
    const nm = $('[data-rename]', cardEl);
    const rename = async () => {
      const v = await promptDialog({ title: 'Rename list', value: l.name, single: true });
      if (!v?.trim() || v.trim() === l.name) return;
      try {
        if (l.id) Object.assign(l, await store.updateTodoList(l.id, { name: v.trim() }));
        else DEFAULT_LIST.name = (await store.setDefaultListName(v.trim())) || 'My Tasks';
        refresh();
      } catch (ex) { fail(ex); }
    };
    nm?.addEventListener('click', rename); nm?.addEventListener('keydown', (e) => { if (e.key === 'Enter') rename(); });
    // list menu
    $('[data-list-menu]', cardEl).addEventListener('click', (e) => {
      const done = state.todos.filter((t) => todoListOf(t) === listId && t.done);
      const cur = tlWidth(listId);
      openMenu(e.currentTarget, [
        { label: 'Rename list', ic: icon.pencil, onClick: rename },
        { group: 'Width' },
        ...TL_WIDTHS.map((w) => ({ label: w.label, ic: null, active: cur === w.px, onClick: () => { setTlWidth(listId, w.px); cardEl.style.setProperty('--tl-w', w.px + 'px'); } })),
        { group: '' },
        { label: `Clear completed (${done.length})`, ic: icon.check, onClick: async () => {
          if (!done.length) return toast('Nothing to clear', '', 'gray', icon.check);
          if (!await confirmDialog({ title: `Clear ${done.length} completed to-do${done.length === 1 ? '' : 's'}?`, confirm: 'Clear' })) return;
          const gone = Promise.all(done.map((t) => removeTodo(t.id))); refresh();
          try { await gone; } catch (ex) { fail(ex); redraw(); }
        } },
        ...(listId ? [{ label: 'Delete list', ic: icon.trash, danger: true, onClick: async () => {
          const n = state.todos.filter((t) => t.list_id === listId).length;
          if (!await confirmDialog({ title: `Delete "${l.name}"?`, body: n ? `Its ${n} to-do${n === 1 ? '' : 's'} will be deleted too.` : 'The list is empty.', confirm: 'Delete list' })) return;
          try { await store.deleteTodoList(listId); state.todoLists = state.todoLists.filter((x) => x.id !== listId); state.todos = state.todos.filter((t) => t.list_id !== listId); refresh(); toast('List deleted', l.name, 'gray', icon.trash); } catch (ex) { fail(ex); }
        } }] : []),
      ], { title: l.name });
    });
    // resize by dragging the right edge (or arrow keys on the handle)
    const handle = $('.tl-resize', cardEl);
    const applyW = (px) => { const w = Math.min(TL_MAX_W, Math.max(TL_MIN_W, Math.round(px))); cardEl.style.setProperty('--tl-w', w + 'px'); return w; };
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); handle.setPointerCapture(e.pointerId);
      const x0 = e.clientX, w0 = cardEl.getBoundingClientRect().width; let w = w0;
      cardEl.classList.add('resizing'); document.body.classList.add('tl-resizing');
      const move = (ev) => { w = applyW(w0 + ev.clientX - x0); };
      const up = () => {
        handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); handle.removeEventListener('pointercancel', up);
        cardEl.classList.remove('resizing'); document.body.classList.remove('tl-resizing'); setTlWidth(listId, w);
      };
      handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
    });
    handle.addEventListener('dblclick', () => { applyW(TL_DEFAULT_W); setTlWidth(listId, TL_DEFAULT_W); });
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 80 : 20;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); setTlWidth(listId, applyW(tlWidth(listId) + (e.key === 'ArrowRight' ? step : -step)));
    });
    $('[data-done]', cardEl)?.addEventListener('toggle', (e) => { e.target.open ? openDone.add(listId) : openDone.delete(listId); });
  });

  const askWhy = (t) => promptDialog({ title: t.pending ? 'Why is this pending?' : 'Move to Pending', body: t.title, placeholder: 'e.g. Waiting for the rate card from Prozo', value: t.pending_note || '', confirm: t.pending ? 'Save' : 'Move to Pending' });
  $$('[data-todo]', view).forEach((li) => {
    const id = li.dataset.todo; const t = byId(state.todos, id);
    $('[data-toggle]', li).addEventListener('click', async () => {
      li.classList.add('ticking');
      const done = !t.done, saved = saveTodo(id, { done, ...(done && hasPending ? { pending: false } : {}) });
      if (done) chime('green');
      setTimeout(redraw, done ? 420 : 0);
      try {
        await saved;
        const task = done && t.task_id ? byId(state.tasks, t.task_id) : null;
        if (task && task.status !== 'completed') {
          if (canChangeStatus(task)) await changeStatus(task.id, 'completed');
          else toast('To-do done', 'The task itself stays open: only the assignee or the person who created it can complete it.', 'orange', icon.lock);
        }
      } catch (ex) { fail(ex); redraw(); }
    });
    $('[data-pend]', li)?.addEventListener('click', async () => {
      const why = await askWhy(t); if (why === null) return;
      if (await change(id, { pending: true, pending_note: why, pending_at: stamp() })) toast('Moved to Pending', why || '', 'orange', icon.clock);
    });
    $('[data-unpend]', li)?.addEventListener('click', () => change(id, { pending: false }));
    const why = $('[data-why]', li);
    why?.addEventListener('click', async () => { const v = await askWhy(t); if (v !== null) change(id, { pending_note: v }); });
    $('[data-open-task]', li)?.addEventListener('click', () => openTask(byId(state.tasks, li.querySelector('[data-open-task]').dataset.openTask)));
    $('[data-del]', li).addEventListener('click', async () => {
      li.classList.add('removing');
      const gone = removeTodo(id); setTimeout(redraw, 180);
      try { await gone; } catch (ex) { fail(ex); redraw(); }
    });
    const title = $('[data-edit]', li);
    const startEdit = () => {
      if ($('input', li)) return;
      const ed = document.createElement('input');
      ed.className = 'input todo-edit'; ed.value = t.title; ed.maxLength = 300; ed.setAttribute('aria-label', 'Edit to-do');
      title.replaceWith(ed); ed.focus(); ed.select();
      let fin = false;
      const finish = async (ok) => {
        if (fin) return; fin = true;
        const v = ed.value.trim();
        if (!ok || !v || v === t.title) { ed.replaceWith(title); return; }
        const saved = saveTodo(id, { title: v });
        title.textContent = v; ed.replaceWith(title);
        try { await saved; } catch (ex) { fail(ex); redraw(); }
      };
      ed.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.stopPropagation(); finish(false); } });
      ed.addEventListener('blur', () => finish(true));
    };
    title.addEventListener('click', startEdit);
    $('[data-edit-btn]', li).addEventListener('click', startEdit);
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter') startEdit(); });
  });

  // Drag to reorder, or drop on another list to move it there.
  let dragging = null;
  view.ondragstart = (e) => {
    dragging = e.target.closest?.('.tl-row[draggable="true"]'); if (!dragging) return;
    dragging.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragging.dataset.todo);
  };
  $$('.tl-card', view).forEach((cardEl) => {
    const ul = $('.tl-items[data-items]', cardEl);
    cardEl.addEventListener('dragover', (e) => {
      if (!dragging) return; e.preventDefault(); cardEl.classList.add('drop');
      const after = [...ul.querySelectorAll('[data-todo]:not(.dragging)')].find((el) => e.clientY < el.getBoundingClientRect().top + el.offsetHeight / 2);
      if (after) ul.insertBefore(dragging, after); else ul.appendChild(dragging);
    });
    cardEl.addEventListener('dragleave', (e) => { if (!cardEl.contains(e.relatedTarget)) cardEl.classList.remove('drop'); });
  });
  view.ondragend = async () => {
    if (!dragging) return;
    const el = dragging; dragging = null; el.classList.remove('dragging');
    $$('.tl-card.drop', view).forEach((c) => c.classList.remove('drop'));
    const cardEl = el.closest('.tl-card'); const listId = cardEl.dataset.list;
    const ids = [...$('.tl-items[data-items]', cardEl).querySelectorAll('[data-todo]')].map((x) => x.dataset.todo);
    const i = ids.indexOf(el.dataset.todo);
    const pos = (k) => byId(state.todos, ids[k])?.position;
    const prev = i > 0 ? pos(i - 1) : null, next = i < ids.length - 1 ? pos(i + 1) : null;
    const t = byId(state.todos, el.dataset.todo);
    const np = prev === null && next === null ? t.position : prev === null ? next - 1 : next === null ? prev + 1 : (prev + next) / 2;
    const patch = {};
    if (np !== t.position) patch.position = np;
    if ((t.list_id || '') !== listId) patch.list_id = listId || null;
    if (!Object.keys(patch).length) return;
    const saved = saveTodo(t.id, patch); if ('list_id' in patch) refresh();
    try { await saved; if ('list_id' in patch) { toast('Moved', `To ${(listId ? byId(state.todoLists, listId) : DEFAULT_LIST).name}`, 'blue', icon.list); } }
    catch (ex) { fail(ex); redraw(); }
  };
}

// =====================================================================
//  Reports: completed work for a period, ready to send to management
// =====================================================================
const rpt = { period: 'this_week', from: '', to: '', person: 'all', platform: 'all' };
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function reportRange() {
  const d = new Date(); d.setHours(0, 0, 0, 0);
  const monday = (x) => { const y = new Date(x); y.setDate(y.getDate() - ((y.getDay() + 6) % 7)); return y; };
  const add = (x, n) => { const y = new Date(x); y.setDate(y.getDate() + n); return y; };
  switch (rpt.period) {
    case 'today': return [isoDay(d), isoDay(d), 'Today'];
    case 'yesterday': return [isoDay(add(d, -1)), isoDay(add(d, -1)), 'Yesterday'];
    case 'last_week': { const m = add(monday(d), -7); return [isoDay(m), isoDay(add(m, 6)), 'Last week']; }
    case 'this_month': return [isoDay(new Date(d.getFullYear(), d.getMonth(), 1)), isoDay(d), 'This month'];
    case 'last_month': return [isoDay(new Date(d.getFullYear(), d.getMonth() - 1, 1)), isoDay(new Date(d.getFullYear(), d.getMonth(), 0)), 'Last month'];
    case 'custom': return [rpt.from || isoDay(d), rpt.to || isoDay(d), 'Custom'];
    default: return [isoDay(monday(d)), isoDay(d), 'This week'];
  }
}
// Whose work this person may report on: admins everyone; managers themselves and the tasks they assign; members themselves.
const reportTasks = () => state.tasks.filter((t) => !hasSubs(t) && (isAdmin() || t.assigned_to === state.me.id || (isManager() && t.created_by === state.me.id)));

function buildReport() {
  const [from, to, label] = reportRange();
  const inPeople = (t) => rpt.person === 'all' || t.assigned_to === rpt.person;
  const inPlat = (t) => rpt.platform === 'all' || (rpt.platform === 'none' ? !t.platform_id : t.platform_id === rpt.platform);
  const pool = reportTasks().filter((t) => inPeople(t) && inPlat(t));
  const doneIn = pool.filter((t) => t.status === 'completed' && t.completed_at && localDay(t.completed_at) >= from && localDay(t.completed_at) <= to)
    .sort((a, b) => a.completed_at.localeCompare(b.completed_at));
  const onTime = (t) => !t.due_date || localDay(t.completed_at) <= t.due_date;
  const open = pool.filter((t) => t.status !== 'completed');
  const today = localToday();
  const overdue = open.filter((t) => t.due_date && t.due_date < today).sort((a, b) => a.due_date.localeCompare(b.due_date));
  const people = [...new Set([...doneIn, ...open].map((t) => t.assigned_to))].map((id) => {
    const d = doneIn.filter((t) => t.assigned_to === id), o = open.filter((t) => t.assigned_to === id);
    return { p: person(id), done: d.length, onTime: d.filter(onTime).length, open: o.length, overdue: o.filter((t) => t.due_date && t.due_date < today).length,
      hold: o.filter((t) => t.status === 'on_hold').length };
  }).sort((a, b) => b.done - a.done || a.p.full_name.localeCompare(b.p.full_name));
  const hrs = doneIn.map((t) => (new Date(t.completed_at) - new Date(t.created_at)) / 36e5).filter((h) => h >= 0);
  return { from, to, label, doneIn, open, overdue, people, onTime, onTimeN: doneIn.filter(onTime).length,
    avgHrs: hrs.length ? hrs.reduce((a, b) => a + b, 0) / hrs.length : null,
    scope: rpt.person === 'all' ? (isAdmin() ? 'Everyone' : isManager() ? 'My team' : state.me.full_name) : person(rpt.person).full_name,
    plat: rpt.platform === 'all' ? '' : rpt.platform === 'none' ? 'No platform' : (platformOf(rpt.platform)?.name || '') };
}
const fmtSpan = (r) => r.from === r.to ? dayMon(r.from, true) : `${dayMon(r.from, r.from.slice(0, 4) !== r.to.slice(0, 4))} to ${dayMon(r.to, true)}`;
const fmtHrs = (h) => h == null ? 'None yet' : h < 24 ? plural(Math.max(1, Math.round(h)), 'hour') : `${+(h / 24).toFixed(1)} days`;
const pctOf = (a, b) => b ? Math.round(a / b * 100) + '%' : 'None';

function reportText(r) {
  const L = [];
  L.push(`Task completion report · ${r.scope}${r.plat ? ' · ' + r.plat : ''}`);
  L.push(`${r.label}: ${fmtSpan(r)}`);
  L.push('');
  L.push(`Completed: ${r.doneIn.length} (on time ${pctOf(r.onTimeN, r.doneIn.length)})`);
  L.push(`Still open: ${r.open.length}${r.overdue.length ? ` · overdue: ${r.overdue.length}` : ''}`);
  if (r.people.length > 1) { L.push(''); L.push('By person:'); r.people.forEach((x) => L.push(`• ${x.p.full_name}: ${x.done} completed, ${x.open} open${x.overdue ? `, ${x.overdue} overdue` : ''}`)); }
  if (r.doneIn.length) { L.push(''); L.push('Completed tasks:'); r.doneIn.forEach((t) => L.push(`✓ ${t.title} (${person(t.assigned_to).full_name}${platformOf(t.platform_id) ? ', ' + platformOf(t.platform_id).name : ''}) · ${fmtDate(localDay(t.completed_at))}${r.onTime(t) ? '' : ' · late'}`)); }
  if (r.overdue.length) { L.push(''); L.push('Overdue:'); r.overdue.forEach((t) => L.push(`! ${t.title} (${person(t.assigned_to).full_name}) · due ${fmtDate(t.due_date)}`)); }
  L.push(''); L.push(`Prepared by ${state.me.full_name} with ${appName()} on ${fmtDateTime(new Date().toISOString())}`);
  return L.join('\n');
}
function reportCsv(r) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Task', 'Assigned to', 'Assigned by', 'Platform', 'Priority', 'Status', 'Due date', 'Completed on', 'On time']];
  [...r.doneIn, ...r.open].forEach((t) => rows.push([t.title, person(t.assigned_to).full_name, person(t.created_by).full_name, platformOf(t.platform_id)?.name || '',
    prioOf(t.priority).label, statusOf(t.status).label, t.due_date || '', t.completed_at ? localDay(t.completed_at) : '', t.completed_at ? (r.onTime(t) ? 'Yes' : 'No') : '']));
  return rows.map((x) => x.map(q).join(',')).join('\r\n');
}

function renderReports() {
  const r = buildReport(), all = reportTasks();
  const ppl = [...new Set(all.map((t) => t.assigned_to))].map(person).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const plats = [...new Set(all.map((t) => t.platform_id).filter(Boolean))].map(platformOf).filter(Boolean);
  const P = [['today', 'Today'], ['this_week', 'This week'], ['last_week', 'Last week'], ['this_month', 'This month'], ['last_month', 'Last month'], ['custom', 'Custom dates']];
  const tile = (k, v, sub = '', bad = false) => `<div class="r-tile"><span>${k}</span><b class="${bad ? 'bad' : ''}">${esc(v)}</b><small>${esc(sub)}</small></div>`;
  const late = r.doneIn.length - r.onTimeN, hold = r.open.filter((t) => t.status === 'on_hold').length;
  $('#view').innerHTML = pageHTML({ ic: icon.report, tone: 'green', title: 'Reports', sub: 'A summary of completed work, ready to send to management.',
    right: `<button type="button" class="btn" id="r-copy" aria-label="Copy">${icon.copy(16)}<span>Copy</span></button><button type="button" class="btn" id="r-mail" aria-label="Email">${icon.mail(16)}<span>Email</span></button><button type="button" class="btn" id="r-csv" aria-label="Excel">${icon.download(16)}<span>Excel</span></button>`,
    primary: `<button type="button" class="btn primary" id="r-print" aria-label="PDF or print">${icon.print(16)}<span>PDF or print</span></button>` },
  `<div class="bar r-filters"><div class="segmented" id="r-period">${P.map(([k, l]) => `<button type="button" class="${rpt.period === k ? 'active' : ''}" data-p="${k}">${k === 'custom' && rpt.period === 'custom' && rpt.from ? esc(spanLabel(rpt.from, rpt.to)) : l}</button>`).join('')}</div><span class="grow"></span>
      ${ppl.length > 1 ? `<select class="select sm" id="r-person" aria-label="Person"><option value="all">${isAdmin() ? 'Everyone' : 'Everyone on my tasks'}</option>${ppl.map((p) => `<option value="${esc(p.id)}" ${rpt.person === p.id ? 'selected' : ''}>${esc(p.id === state.me.id ? p.full_name + ' (me)' : p.full_name)}</option>`).join('')}</select>` : ''}
      ${plats.length ? `<select class="select sm" id="r-plat" aria-label="Platform"><option value="all">All platforms</option>${plats.map((p) => `<option value="${esc(p.id)}" ${rpt.platform === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}<option value="none" ${rpt.platform === 'none' ? 'selected' : ''}>No platform</option></select>` : ''}</div>
    <article class="card report" id="report">
      <header><div class="grow"><h2>Task completion report</h2><p>${esc([r.scope, r.plat].filter(Boolean).join(', '))}, ${esc(r.label === 'Custom' ? 'custom dates' : r.label.toLowerCase())}: <b>${esc(fmtSpan(r))}</b></p></div>
        <p class="r-by">Prepared by ${esc(state.me.full_name)}<br>${esc(fmtDateTime(new Date().toISOString()))}</p></header>
      <div class="r-tiles">${tile('Completed', r.doneIn.length, r.doneIn.length ? `${r.onTimeN} on time` : 'nothing in these dates')}${tile('On-time rate', pctOf(r.onTimeN, r.doneIn.length), late ? `${late} late` : 'none late')}${tile('Average time to finish', fmtHrs(r.avgHrs), 'from created to done')}${tile('Still open', r.open.length, hold ? `${hold} on hold` : 'none on hold')}${tile('Overdue', r.overdue.length, 'as of today', r.overdue.length > 0)}</div>
      ${r.people.length ? `<h3>By person</h3><div class="tb-wrap"><table class="tb"><thead><tr><th>Person</th><th>Completed</th><th>On time</th><th>Open</th><th>Overdue</th></tr></thead>
        <tbody>${r.people.map((x) => `<tr><td><div class="who2">${avatar(x.p, 'sm')}<b>${esc(x.p.full_name)}</b></div></td><td>${x.done}</td><td>${pctOf(x.onTime, x.done)}</td><td>${x.open}</td><td class="${x.overdue ? 'bad' : ''}">${x.overdue}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <h3>Completed tasks</h3>
      ${r.doneIn.length ? `<div class="tb-wrap"><table class="tb"><thead><tr><th>Task</th><th>Person</th><th>Platform</th><th>Due</th><th>Completed</th><th>Result</th></tr></thead>
        <tbody>${r.doneIn.map((t) => `<tr><td><b>${esc(t.title)}</b></td><td>${esc(person(t.assigned_to).full_name)}</td><td>${esc(platformOf(t.platform_id)?.name || 'None')}</td><td>${t.due_date ? esc(fmtDate(t.due_date)) : 'No date'}</td><td>${esc(fmtDate(localDay(t.completed_at)))}</td>
          <td>${r.onTime(t) ? '<span class="pill tone-green">On time</span>' : '<span class="pill tone-orange">Late</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="card-sub">No tasks were completed in these dates.</p>'}
      ${r.overdue.length ? `<h3>Overdue</h3><div class="tb-wrap"><table class="tb"><thead><tr><th>Task</th><th>Person</th><th>Due</th><th>Status</th></tr></thead>
        <tbody>${r.overdue.map((t) => `<tr><td><b>${esc(t.title)}</b></td><td>${esc(person(t.assigned_to).full_name)}</td><td class="bad">${esc(fmtDate(t.due_date))}</td><td>${esc(statusOf(t.status).label)}</td></tr>`).join('')}</tbody></table></div>` : ''}
    </article>`, 'rpt-page');

  $$('[data-p]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.p !== 'custom') { rpt.period = b.dataset.p; renderReports(); return; }
    openDatePop(b, { from: rpt.from || r.from, to: rpt.to || r.to, range: true, onDone: (from, to) => { Object.assign(rpt, { period: 'custom', from, to }); renderReports(); } });
  }));
  $('#r-person')?.addEventListener('change', (e) => { rpt.person = e.target.value; renderReports(); });
  $('#r-plat')?.addEventListener('change', (e) => { rpt.platform = e.target.value; renderReports(); });
  $('#r-copy').addEventListener('click', async () => {
    const text = reportText(r);
    try { await navigator.clipboard.writeText(text); toast('Report copied', 'Paste it into email, WhatsApp or Teams.', 'green', icon.copy); } catch { prompt('Copy this report', text); }
  });
  $('#r-mail').addEventListener('click', () => {
    const subject = `Task completion report · ${r.scope} · ${fmtSpan(r)}`;
    let body = reportText(r); if (body.length > 1800) body = body.slice(0, 1800) + '\n… (full report: use Copy or PDF)';
    location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  });
  $('#r-csv').addEventListener('click', () => {
    const blob = new Blob(['﻿' + reportCsv(r)], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `task-report-${r.from}-to-${r.to}.csv`;
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  });
  $('#r-print').addEventListener('click', () => window.print());
}

// =====================================================================
//  Personal notes (private to each person), with autosave
// =====================================================================
// A note without formatting is stored as plain text, as it always was. One with formatting is
// stored as RICH + a small, cleaned set of HTML tags, so notes.body needs no database change.
const RICH = '<!--rich-->';
const NOTE_MAX = 50000; // same limit as the check on notes.body
// Colours are saved as these exact values. look.css matches on them to show a readable shade in dark mode.
const INKS = [['Default', '#000000'], ['Red', '#c62645'], ['Orange', '#b85410'], ['Green', '#1c7d4d'], ['Blue', '#2563c9'], ['Purple', '#6a45d1'], ['Gray', '#6b6575']];
const MARKS = [['None', '#ffffff'], ['Yellow', '#f8e6a0'], ['Green', '#c6ebd3'], ['Blue', '#cfe2fd'], ['Pink', '#fbd3dc'], ['Purple', '#ddd3fb']];
const toHex = (c) => { const m = /^rgb\((\d+), ?(\d+), ?(\d+)\)$/.exec(c || ''); return (m ? '#' + m.slice(1).map((x) => (+x).toString(16).padStart(2, '0')).join('') : c || '').toLowerCase(); };
const inkOf = (el) => { const c = toHex(el.getAttribute?.('color') || el.style?.color); return INKS.some(([, v]) => v === c) ? c : ''; };
const markOf = (el) => { const c = toHex(el.style?.backgroundColor); return MARKS.some(([, v]) => v === c) ? c : ''; };
const NOTE_BLOCKS = { P: 'div', DIV: 'div', H1: 'h3', H2: 'h3', H3: 'h3', H4: 'h3', H5: 'h3', H6: 'h3', UL: 'ul', OL: 'ol', LI: 'li', TR: 'div', BLOCKQUOTE: 'div', PRE: 'div', SECTION: 'div', ARTICLE: 'div' };
const NOTE_DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'SVG', 'MATH', 'TITLE', 'HEAD', 'TEXTAREA', 'SELECT']);
// Rebuilds HTML from an allowed list of tags; no attribute is ever copied across except a known colour.
function cleanNote(root, { pasted = false } = {}) {
  const walk = (el, ink, mark) => [...el.childNodes].map((n) => {
    if (n.nodeType === 3) {
      if (!pasted) return esc(n.data);
      const t = n.data.replace(/[ \t\r\n]+/g, ' ');
      return t === ' ' && (!n.previousSibling || !n.nextSibling || NOTE_BLOCKS[n.previousSibling.nodeName] || NOTE_BLOCKS[n.nextSibling.nodeName]) ? '' : esc(t);
    }
    if (n.nodeType !== 1 || NOTE_DROP.has(n.nodeName.toUpperCase())) return '';
    const tag = n.nodeName;
    if (tag === 'BR') return '<br>';
    const own = pasted ? '' : inkOf(n), color = own && own !== (ink || INKS[0][1]) ? own : '';
    const bg = pasted ? '' : markOf(n), fill = bg && bg !== (mark || MARKS[0][1]) ? bg : '';
    let html = walk(n, own || ink, bg || mark);
    if (NOTE_BLOCKS[tag]) return `<${NOTE_BLOCKS[tag]}>${html}</${NOTE_BLOCKS[tag]}>`;
    if (!html) return '';
    const st = n.style || {}, w = st.fontWeight, deco = st.textDecorationLine || st.textDecoration || '';
    if (w ? w === 'bold' || +w >= 600 : tag === 'B' || tag === 'STRONG') html = `<b>${html}</b>`;
    if (st.fontStyle ? st.fontStyle === 'italic' : tag === 'I' || tag === 'EM') html = `<i>${html}</i>`;
    if (tag === 'U' || /underline/.test(tag === 'A' ? '' : deco)) html = `<u>${html}</u>`;
    if (['S', 'STRIKE', 'DEL'].includes(tag) || /line-through/.test(deco)) html = `<s>${html}</s>`;
    if (color) html = `<font color="${color}">${html}</font>`;
    if (fill) html = `<span style="background-color: ${fill}">${html}</span>`;
    return tag === 'TD' || tag === 'TH' ? html + ' ' : html;
  }).join('');
  return walk(root, '', '');
}
const parseNote = (html) => new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body; // inert: nothing in it loads or runs
// The words of a note, one line per block.
function blockText(root) {
  const lines = []; let cur = null;
  const end = () => { if (cur !== null) lines.push(cur); cur = null; };
  const walk = (el) => el.childNodes.forEach((n) => {
    if (n.nodeType === 3) { if (n.data) cur = (cur ?? '') + n.data; }
    else if (n.nodeName === 'BR') { lines.push(cur ?? ''); cur = null; }
    else if (NOTE_BLOCKS[n.nodeName]) { end(); walk(n); end(); }
    else walk(n);
  });
  walk(root); end();
  return lines.join('\n');
}
const plainToHTML = (text) => text.split(/\r?\n/).map((l) => `<div>${esc(l) || '<br>'}</div>`).join('');
const noteHTML = (body) => body.startsWith(RICH) ? cleanNote(parseNote(body.slice(RICH.length))) : plainToHTML(body);
const noteBody = (el) => { const html = cleanNote(el); return /<(?!\/|div>|br>)/.test(html) ? RICH + html : blockText(el); };
const noteTexts = new Map(); // note id -> { body, text }, so lists and search do not parse every note again
function noteText(n) {
  if (!n.body.startsWith(RICH)) return n.body;
  let hit = noteTexts.get(n.id);
  if (hit?.body !== n.body) noteTexts.set(n.id, hit = { body: n.body, text: blockText(parseNote(n.body.slice(RICH.length))) });
  return hit.text;
}

const NOTE_TOOLS = [
  ['heading', 'Heading', icon.heading], null,
  ['bold', 'Bold (Ctrl+B)', icon.bold], ['italic', 'Italic (Ctrl+I)', icon.italic], ['underline', 'Underline (Ctrl+U)', icon.underline], ['strikeThrough', 'Strikethrough', icon.strike], null,
  ['ink', 'Text color', icon.textColor], ['mark', 'Highlight', icon.marker], null,
  ['insertUnorderedList', 'Bullet list', icon.bullets], ['insertOrderedList', 'Numbered list', icon.numbers], null,
  ['clear', 'Clear formatting', icon.clearFormat],
];
const noteTools = () => `<div class="ntools" role="toolbar" aria-label="Text formatting">${NOTE_TOOLS.map((t) => t ? `<button type="button" class="icon-btn" data-fmt="${t[0]}" title="${t[1]}" aria-label="${t[1]}" ${t[0] === 'ink' || t[0] === 'mark' ? 'aria-haspopup="menu"' : t[0] === 'clear' ? '' : 'aria-pressed="false"'}>${t[2](18)}</button>` : '<i></i>').join('')}</div>`;
let noteRange = null; // last selection inside the note, kept while a colour menu has the focus
function syncNoteTools() {
  const body = $('#note-body'), sel = getSelection();
  if (!body || !sel.rangeCount || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode)) return;
  noteRange = sel.getRangeAt(0).cloneRange();
  const at = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  const up = (get) => { for (let n = at; n && n !== body; n = n.parentElement) { const v = get(n); if (v) return v; } return ''; };
  $$('[data-fmt]').forEach((b) => {
    const k = b.dataset.fmt;
    if (k === 'ink' || k === 'mark') { b.dataset.color = up(k === 'ink' ? inkOf : markOf); b.style.setProperty('--ink', b.dataset.color && b.dataset.color !== '#000000' && b.dataset.color !== '#ffffff' ? `var(--${k}-${b.dataset.color.slice(1)})` : ''); return; }
    if (k === 'clear') return;
    const on = k === 'heading' ? !!up((n) => n.nodeName === 'H3') : document.queryCommandState(k);
    b.classList.toggle('on', on); b.setAttribute('aria-pressed', on);
  });
}
document.addEventListener('selectionchange', syncNoteTools);
function wireNoteEditor(body) {
  document.execCommand('styleWithCSS', false, false);
  document.execCommand('defaultParagraphSeparator', false, 'div');
  noteRange = null;
  const blank = () => body.classList.toggle('is-blank', !body.textContent && !$('li, h3', body) && body.children.length < 2);
  blank(); body.addEventListener('input', () => { blank(); syncNoteTools(); });
  const focus = () => {
    const r = noteRange; body.focus({ preventScroll: true });
    const sel = getSelection();
    if (r && body.contains(r.startContainer)) { sel.removeAllRanges(); sel.addRange(r); } else { sel.selectAllChildren(body); sel.collapseToEnd(); }
  };
  const run = (cmd, v) => { focus(); document.execCommand(cmd, false, v); syncNoteTools(); };
  const pick = (btn, title, colors, cmd, kind) => openMenu(btn, colors.map(([label, v], i) => ({
    label, active: i ? btn.dataset.color === v : !btn.dataset.color || btn.dataset.color === v,
    ic: () => `<i class="nswatch ${kind}" style="--c:${i ? `var(--${kind}-${v.slice(1)})` : kind === 'ink' ? 'var(--text)' : 'transparent'}">${kind === 'ink' ? 'A' : ''}</i>`, onClick: () => run(cmd, v),
  })), { title });
  $$('[data-fmt]').forEach((b) => {
    b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the selection in the note
    b.addEventListener('click', () => {
      const k = b.dataset.fmt;
      if (k === 'ink') pick(b, 'Text color', INKS, 'foreColor', 'ink');
      else if (k === 'mark') pick(b, 'Highlight', MARKS, 'hiliteColor', 'mark');
      else if (k === 'heading') run('formatBlock', b.classList.contains('on') ? 'div' : 'h3');
      else if (k === 'clear') {
        run('removeFormat'); // lists stay; their own buttons turn them off
        const sel = getSelection(), r = sel.getRangeAt(0);
        const heads = $$('h3', body).filter((h) => r.intersectsNode(h));
        if (heads.length) {
          // turning a heading into normal text replaces its nodes, so remember the selection by letter position
          const pos = (node, off) => { const x = document.createRange(); x.selectNodeContents(body); x.setEnd(node, off); return x.toString().length; };
          const spot = (at) => { let n, last = null; for (const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT); (n = w.nextNode()); at -= n.length) { if (at <= n.length) return [n, at]; last = n; } return last ? [last, last.length] : [body, 0]; };
          const from = pos(r.startContainer, r.startOffset), to = pos(r.endContainer, r.endOffset);
          heads.forEach((h) => { sel.collapse(h, 0); document.execCommand('formatBlock', false, 'div'); });
          sel.setBaseAndExtent(...spot(from), ...spot(to));
        }
        syncNoteTools();
      } else run(k);
    });
  });
  const insert = (data) => {
    const html = data.getData('text/html'), clean = html ? cleanNote(parseNote(html), { pasted: true }) : '';
    if (/<(?!\/|div>|br>)/.test(clean)) document.execCommand('insertHTML', false, clean);
    else { const text = data.getData('text/plain'); if (text) document.execCommand('insertText', false, text.replace(/\r\n?/g, '\n')); }
  };
  body.addEventListener('paste', (e) => { e.preventDefault(); insert(e.clipboardData); });
  let own = false; // moving text around inside the note keeps its formatting
  body.addEventListener('dragstart', () => { own = true; }); body.addEventListener('dragend', () => { own = false; });
  body.addEventListener('drop', (e) => {
    if (own) return;
    e.preventDefault();
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && body.contains(r.startContainer)) noteRange = r;
    focus(); insert(e.dataTransfer);
  });
  body.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || e.ctrlKey || e.altKey || e.metaKey) return;
    if (document.queryCommandState('insertUnorderedList') || document.queryCommandState('insertOrderedList')) { e.preventDefault(); document.execCommand(e.shiftKey ? 'outdent' : 'indent'); }
  });
}

let noteSel = null;
async function renderNotes() {
  try { state.notes = await store.listNotes(); state.personalError = ''; } catch (e) { state.notes = []; state.personalError = e.message; }
  if (noteSel && !byId(state.notes, noteSel)) noteSel = null;
  if (!noteSel && state.notes.length && !matchMedia('(max-width: 860px)').matches) noteSel = sortedNotes()[0].id;
  drawNotes();
}
const sortedNotes = () => [...state.notes].sort((a, b) => (b.pinned - a.pinned) || b.updated_at.localeCompare(a.updated_at));
const noteTitle = (n) => n.title.trim() || noteText(n).trim().split('\n')[0].slice(0, 60) || 'Untitled note';

function drawNotes(q = $('#note-search')?.value || '') {
  const ql = q.trim().toLowerCase();
  const list = sortedNotes().filter((n) => !ql || (n.title + ' ' + noteText(n)).toLowerCase().includes(ql));
  const cur = noteSel ? byId(state.notes, noteSel) : null;
  const when = (iso) => { const w = fmtWhen(iso); return w.startsWith('Today') ? w : w.split(', ')[0]; };
  const savedAt = (iso) => `Saved ${when(iso).startsWith('Today') ? 'at ' + when(iso).slice(7) : 'on ' + when(iso)}`.replace('on Yesterday', 'yesterday');
  const snippet = (n) => { const b = noteText(n).trim(), t = noteTitle(n); return (n.title.trim() ? b : b.slice(t.length)).trim().replace(/\s+/g, ' ').slice(0, 70); };
  const itemText = (n) => `<b>${esc(noteTitle(n))}</b>${snippet(n) ? `<span>${esc(snippet(n))}</span>` : ''}<small>${esc(when(n.updated_at))}</small>`;
  $('#view').innerHTML = pageHTML({ ic: icon.note, tone: 'yellow', title: 'Notes', sub: 'Private notes that save as you type. Only you can see them.',
    primary: `<button type="button" class="btn primary" id="note-new" aria-label="New note" ${state.personalError ? 'disabled' : ''}>${icon.plus(16)}<span>New note</span></button>` }, `${personalBlocked()}
    <div class="notes2 ${cur ? 'editing' : ''}">
      <aside class="card nlist"><div class="nsearch">${icon.search(16)}<input type="search" id="note-search" placeholder="Search notes" value="${esc(q)}" aria-label="Search notes"></div>
        ${list.map((n) => `<button type="button" class="nitem tone-${avTone(n.id)} ${n.id === noteSel ? 'on' : ''}" data-note="${esc(n.id)}"><i></i><span>${itemText(n)}</span>${n.pinned ? icon.pin(15) : ''}</button>`).join('') || `<p class="card-sub">${ql ? 'No notes match.' : 'No notes yet. Press New note to start.'}</p>`}</aside>
      <div class="card neditor">${cur ? `<div class="nbar"><button type="button" class="btn ghost only-phone" id="note-back">${icon.chevL(16)}Notes</button><span id="note-status">${icon.checkmark(15)}<em>${esc(savedAt(cur.updated_at))}</em></span><span class="grow"></span>
            <button type="button" class="icon-btn ${cur.pinned ? 'is-on' : ''}" id="note-pin" aria-pressed="${cur.pinned}" aria-label="${cur.pinned ? 'Unpin' : 'Pin to top'}" title="${cur.pinned ? 'Unpin' : 'Pin to top'}">${icon.pin(17)}</button>
            <button type="button" class="icon-btn" id="note-del" aria-label="Delete note" title="Delete note">${icon.trash(17)}</button></div>
          <input class="ntitle" id="note-title" maxlength="200" placeholder="Title" value="${esc(cur.title)}" aria-label="Note title">
          ${noteTools()}
          <div class="nbody" id="note-body" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Note" data-placeholder="Start writing">${noteHTML(cur.body)}</div>`
        : `<div class="empty"><h3>No note selected</h3><p>Pick a note from the list or start a new one.</p></div>`}</div></div>`);
  const search = $('#note-search');
  search.addEventListener('input', () => { const pos = search.selectionStart; drawNotes(search.value); const s2 = $('#note-search'); s2.focus(); s2.setSelectionRange(pos, pos); });
  $('#note-new').addEventListener('click', async () => {
    try { const n = await store.addNote(); state.notes.push(n); noteSel = n.id; drawNotes(''); $('#note-title')?.focus(); } catch (ex) { fail(ex); }
  });
  $$('[data-note]').forEach((b) => b.addEventListener('click', async () => { await flushNote(); noteSel = b.dataset.note; drawNotes(search.value); }));
  if (!cur) return;
  const say = (s) => { const el = $('#note-status'); if (el) { $('em', el).textContent = s; el.classList.toggle('is-saved', s.startsWith('Saved')); } };
  const save = async () => {
    const patch = { title: $('#note-title').value, body: noteBody($('#note-body')) };
    if (patch.title === cur.title && patch.body === cur.body) { say('Saved'); return; }
    if (patch.body.length > NOTE_MAX) { say('Not saved: this note is too long. Move some of it to a new note.'); return; }
    say('Saving');
    try {
      Object.assign(cur, await store.updateNote(cur.id, patch)); say(savedAt(cur.updated_at));
      const item = $(`[data-note="${cur.id}"] > span`); if (item) item.innerHTML = itemText(cur);
    }
    catch (ex) { say('Not saved'); fail(ex); }
  };
  wireNoteEditor($('#note-body'));
  let timer = null;
  const queue = () => { say('Editing'); clearTimeout(timer); timer = setTimeout(save, 600); };
  flushNote = async () => { if (timer) { clearTimeout(timer); timer = null; await save(); } };
  ['#note-title', '#note-body'].forEach((sel) => { $(sel).addEventListener('input', queue); $(sel).addEventListener('blur', () => flushNote()); });
  $('#note-title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#note-body').focus(); } });
  $('#note-back')?.addEventListener('click', async () => { await flushNote(); noteSel = null; drawNotes(search.value); });
  $('#note-pin').addEventListener('click', async () => {
    await flushNote();
    try { Object.assign(cur, await store.updateNote(cur.id, { pinned: !cur.pinned })); drawNotes(search.value); } catch (ex) { fail(ex); }
  });
  $('#note-del').addEventListener('click', async (e) => {
    if (!await confirmDialog({ title: 'Delete this note?', body: `"${noteTitle(cur)}" will be deleted for good.` })) return;
    clearTimeout(timer); timer = null;
    try { await store.deleteNote(cur.id); state.notes = state.notes.filter((n) => n.id !== cur.id); noteSel = null; flushNote = async () => {}; drawNotes(search.value); toast('Note deleted', '', 'gray', icon.trash); } catch (ex) { fail(ex); }
  });
}
let flushNote = async () => {};
window.addEventListener('hashchange', () => { flushNote(); });
window.addEventListener('beforeunload', () => { flushNote(); });

// =====================================================================
//  Export a task list to Excel (.xlsx) or PDF. Runs in the browser; the
//  libraries are bundled in js/vendor and loaded only when needed.
// =====================================================================
const loaded = {};
const loadScript = (src) => (loaded[src] ||= new Promise((ok, no) => {
  const el = document.createElement('script'); el.src = src; el.onload = ok;
  el.onerror = () => { delete loaded[src]; no(new Error('Could not load the export tool. Check your connection and try again.')); };
  document.head.appendChild(el);
}));
function openExportMenu(anchor, ex) {
  if (!ex?.tasks.length) { toast('Nothing to export', 'There are no tasks in this list.', 'gray', icon.info); return; }
  const n = ex.tasks.length;
  openMenu(anchor, [
    { label: 'Excel (.xlsx)', hint: `${n} task${n === 1 ? '' : 's'}, one row each, with filters`, ic: icon.grid, onClick: () => runExport('xlsx', ex) },
    { label: 'PDF report', hint: 'Summary and a table, ready to share', ic: icon.report, onClick: () => runExport('pdf', ex) },
  ], { title: `Export ${ex.title}` });
}
async function runExport(kind, ex) {
  try {
    if (kind === 'xlsx') { await loadScript('js/vendor/xlsx.mini.min.js'); exportXlsx(ex); }
    else { await loadScript('js/vendor/jspdf.umd.min.js'); await loadScript('js/vendor/jspdf.plugin.autotable.min.js'); exportPdf(ex); }
  } catch (e) { fail(e); }
}
// A plain download link works on desktop browsers and on iPhone/Android.
function saveBlob(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
const exportName = (ex, ext) => `${appName()}-${ex.title}-${localToday()}`.replace(/[^\w-]+/g, '-').replace(/-+/g, '-').toLowerCase() + '.' + ext;
const latestRemark = (t) => remarksFor(t.id).slice().sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''))[0];
const isLate = (t) => t.status !== 'completed' && dueInfo(t)?.state === 'overdue';
function exportSummary(tasks) {
  return { total: tasks.length, done: tasks.filter((t) => t.status === 'completed').length, prog: tasks.filter((t) => t.status === 'in_progress').length,
    hold: tasks.filter((t) => t.status === 'on_hold').length, over: tasks.filter(isLate).length };
}
function exportRange(tasks) {
  const d = tasks.map((t) => t.due_date).filter(Boolean).sort();
  return d.length ? (d[0] === d[d.length - 1] ? fmtDate(d[0]) : `${fmtDate(d[0])} - ${fmtDate(d[d.length - 1])}`) : 'No due dates';
}
function exportScope() {
  const me = state.me;
  return [me.department_id ? deptName(me.department_id) : '', me.team_id ? teamName(me.team_id) : ''].filter(Boolean).join(' / ') || 'All teams';
}

function exportXlsx(ex) {
  const X = window.XLSX;
  const day = (iso) => iso ? (iso.length === 10 ? new Date(iso + 'T00:00:00') : istWall(iso)) : '';
  const head = ['Task', 'Platform', 'Priority', 'Status', 'Assigned by', 'Assigned to', 'Created', 'Due', 'Completed', 'Latest remark'];
  const rows = ex.tasks.map((t) => {
    const r = latestRemark(t);
    return [t.title, platformOf(t.platform_id)?.name || '', prioOf(t.priority).label, isLate(t) ? `${statusOf(t.status).label} (overdue)` : statusOf(t.status).label,
      person(t.created_by).full_name, person(t.assigned_to).full_name, day(t.created_at), day(t.due_date), t.completed_at ? day(t.completed_at) : '',
      r ? `${person(r.author_id).full_name}: ${r.body || ''}`.slice(0, 2000) : ''];
  });
  const ws = X.utils.aoa_to_sheet([head, ...rows], { cellDates: true, dateNF: 'dd-mmm-yyyy' });
  // date columns: show as dates, and completed with the time
  for (let i = 0; i < rows.length; i++) ['G', 'H', 'I'].forEach((c) => { const cell = ws[c + (i + 2)]; if (cell && cell.t === 'd') cell.z = c === 'I' ? 'dd-mmm-yyyy h:mm AM/PM' : 'dd-mmm-yyyy'; });
  ws['!cols'] = [48, 16, 10, 22, 20, 20, 13, 13, 18, 60].map((w) => ({ wch: w }));
  ws['!autofilter'] = { ref: `A1:J${rows.length + 1}` };
  const sm = exportSummary(ex.tasks);
  const info = X.utils.aoa_to_sheet([
    [`${appName()} · Task report`], [],
    ['List', ex.title], ['Due dates', exportRange(ex.tasks)], ['Team', exportScope()], ['Exported by', state.me.full_name], ['Exported on', fmtDateTime(new Date().toISOString()) + ' IST'], ['Filters', ex.filters.join(', ')], [],
    ['Total tasks', sm.total], ['Completed', sm.done], ['In progress', sm.prog], ['On hold', sm.hold], ['Overdue', sm.over],
  ], { cellDates: true });
  info['!cols'] = [{ wch: 16 }, { wch: 50 }];
  const wb = X.utils.book_new();
  X.utils.book_append_sheet(wb, ws, 'Tasks');
  X.utils.book_append_sheet(wb, info, 'Summary');
  wb.Props = { Title: `${ex.title} - task report`, Author: state.me.full_name, CreatedDate: new Date() };
  saveBlob(new Blob([X.write(wb, { bookType: 'xlsx', type: 'array', compression: true })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), exportName(ex, 'xlsx'));
  toast('Excel file ready', `${rows.length} task${rows.length === 1 ? '' : 's'} exported.`, 'green', icon.download);
}

function exportPdf(ex) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  // The built-in PDF fonts only cover Western characters; swap the few others we use.
  const txt = (v) => String(v ?? '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').replace(/[^\x00-\xFF]/g, '?');
  const W = doc.internal.pageSize.getWidth(), M = 40;
  const ink = [32, 34, 36], muted = [110, 113, 118], line = [225, 227, 229];
  const TONE = { not_started: [[241, 242, 243], [74, 74, 74]], in_progress: [[224, 240, 255], [0, 82, 163]], on_hold: [[255, 241, 204], [122, 79, 1]],
    completed: [[205, 254, 225], [12, 82, 48]], overdue: [[254, 226, 222], [142, 31, 11]] };
  const sm = exportSummary(ex.tasks);
  // header
  doc.setFillColor(26, 26, 26); doc.rect(0, 0, W, 6, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(20); doc.setTextColor(...ink);
  doc.text(txt(`${appName()} · Task report`), M, 46);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...muted);
  doc.text(txt(`${ex.title}  ·  Due ${exportRange(ex.tasks)}  ·  ${exportScope()}`), M, 64);
  doc.text(txt(`Exported by ${state.me.full_name} on ${fmtDateTime(new Date().toISOString())} IST`), M, 78);
  // summary boxes
  const boxes = [['Total', sm.total, ink], ['Completed', sm.done, [12, 82, 48]], ['In progress', sm.prog, [0, 82, 163]], ['Overdue', sm.over, [142, 31, 11]]];
  const gap = 10, bw = (W - 2 * M - gap * 3) / 4, by = 94;
  boxes.forEach(([k, v, c], i) => {
    const x = M + i * (bw + gap);
    doc.setDrawColor(...line); doc.setFillColor(250, 250, 251); doc.roundedRect(x, by, bw, 52, 6, 6, 'FD');
    doc.setFontSize(9); doc.setTextColor(...muted); doc.text(k.toUpperCase(), x + 12, by + 18);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(...c); doc.text(String(v), x + 12, by + 41);
    doc.setFont('helvetica', 'normal');
  });
  const pct = sm.total ? Math.round((sm.done / sm.total) * 100) : 0;
  doc.setDrawColor(...line); doc.setFillColor(236, 237, 238); doc.roundedRect(M, by + 62, W - 2 * M, 5, 2.5, 2.5, 'F');
  if (pct) { doc.setFillColor(4, 123, 93); doc.roundedRect(M, by + 62, (W - 2 * M) * pct / 100, 5, 2.5, 2.5, 'F'); }
  doc.setFontSize(9); doc.setTextColor(...muted); doc.text(`${pct}% completed`, W - M, by + 80, { align: 'right' });
  // table
  const body = ex.tasks.map((t, i) => {
    const late = isLate(t); const pl = platformOf(t.platform_id)?.name;
    const due = t.due_date ? fmtDate(t.due_date) + (t.due_time ? ' ' + fmtTime(t.due_time) : '') : '-';
    return { i: i + 1, task: txt(t.title) + (pl || t.priority === 'high' || t.priority === 'urgent' ? `\n${txt([pl, prioOf(t.priority).label + ' priority'].filter(Boolean).join('  ·  '))}` : ''),
      who: txt(person(t.assigned_to).full_name), due: txt(due), status: txt(late ? `${statusOf(t.status).label} - overdue` : statusOf(t.status).label), key: late ? 'overdue' : t.status };
  });
  doc.autoTable({
    startY: by + 92, margin: { left: M, right: M, bottom: 50 },
    head: [['#', 'Task', 'Assigned to', 'Due', 'Status']],
    body: body.map((r) => [r.i, r.task, r.who, r.due, r.status]),
    theme: 'plain',
    styles: { font: 'helvetica', fontSize: 9.5, textColor: ink, cellPadding: { top: 7, bottom: 7, left: 6, right: 6 }, lineColor: line, lineWidth: { bottom: 0.6 }, valign: 'middle', overflow: 'linebreak' },
    headStyles: { fillColor: [243, 243, 244], textColor: muted, fontStyle: 'bold', fontSize: 8.5, lineWidth: { bottom: 0.8 } },
    columnStyles: { 0: { cellWidth: 24, textColor: muted, halign: 'right' }, 1: { cellWidth: 'auto' }, 2: { cellWidth: 100 }, 3: { cellWidth: 78 }, 4: { cellWidth: 104 } },
    didParseCell: (d) => {
      if (d.section !== 'body') return;
      if (d.column.index === 4) { const [bg, fg] = TONE[body[d.row.index].key] || TONE.not_started; d.cell.styles.fillColor = bg; d.cell.styles.textColor = fg; d.cell.styles.fontStyle = 'bold'; d.cell.styles.fontSize = 8.5; }
      if (d.column.index === 3 && body[d.row.index].key === 'overdue') { d.cell.styles.textColor = [142, 31, 11]; d.cell.styles.fontStyle = 'bold'; }
    },
  });
  // footer on every page
  const pages = doc.internal.getNumberOfPages();
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i);
    const H = doc.internal.pageSize.getHeight();
    doc.setDrawColor(...line); doc.line(M, H - 34, W - M, H - 34);
    doc.setFontSize(8.5); doc.setTextColor(...muted);
    doc.text(txt(`Filters: ${ex.filters.join(', ') || 'none'}`), M, H - 20, { maxWidth: W - 2 * M - 90 });
    doc.text(`Page ${i} of ${pages}`, W - M, H - 20, { align: 'right' });
  }
  doc.setProperties({ title: `${ex.title} - task report`, author: state.me.full_name, creator: appName() });
  saveBlob(doc.output('blob'), exportName(ex, 'pdf'));
  toast('PDF ready', `${body.length} task${body.length === 1 ? '' : 's'} in the report.`, 'green', icon.download);
}

// =====================================================================
//  Calendar
// =====================================================================
// The computer shows a month; the phone has Day, Week, Month and List.
const cal = { month: null, day: null, scope: 'all', view: localStorage.getItem('taskflow-cal-view') || 'week' };
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayOf = (iso) => new Date(iso + 'T00:00:00');
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const mondayOf = (d) => addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate()), -((d.getDay() + 6) % 7));
function calTasks() {
  const mine = (t) => t.assigned_to === state.me.id || isAttendee(t), gave = (t) => t.created_by === state.me.id && !mine(t);
  return state.tasks.filter((t) => t.due_date && !hasSubs(t) && (cal.scope === 'mine' ? mine(t) : cal.scope === 'assigned' ? gave(t) : (isAdmin() || mine(t) || gave(t))));
}
function calState(t) {
  if (t.status === 'completed') return 'done';
  const d = dueInfo(t)?.state;
  return d === 'overdue' ? 'overdue' : d === 'today' ? 'today' : 'upcoming';
}
const CAL_LABEL = { overdue: 'Overdue', today: 'Today', upcoming: 'Upcoming', done: 'Done' };
const CAL_TONE = { overdue: 'red', today: 'yellow', upcoming: 'blue', done: 'green' };
const shortTime = (hm) => fmtTime(hm).replace(':00', '');
function calChip(t, { full = false } = {}) {
  const st = calState(t), a = person(t.assigned_to);
  const drag = !full && canEditTask(t) && t.status !== 'completed';
  const tip = `${t.title}. ${CAL_LABEL[st]}${t.due_time ? ', ' + fmtTime(t.due_time) : ''}, ${a.id === state.me.id ? 'you' : a.full_name}`;
  return `<button type="button" class="cl-chip tone-${CAL_TONE[st]} ${st === 'done' ? 'is-done' : ''} ${full ? 'is-full' : ''}" data-cal-task="${esc(t.id)}" ${drag ? 'draggable="true"' : ''} title="${esc(tip)}">
    ${st === 'done' ? icon.check(full ? 15 : 13) : ''}<span>${esc(t.title)}</span>${full ? `${t.due_time ? `<small>${esc(shortTime(t.due_time))}</small>` : ''}${avatar(isMeeting(t) ? person(t.created_by) : a, 'sm')}` : ''}</button>`;
}
const byDueTime = (a, b) => (a.status === 'completed') - (b.status === 'completed') || (a.due_time || '99').localeCompare(b.due_time || '99') || a.title.localeCompare(b.title);
const calLegend = (list) => `<div class="legend">${Object.entries(CAL_LABEL).map(([k, l]) => `<span class="tone-${CAL_TONE[k]}"><i></i>${l}${list ? ` <b>${list.filter((t) => calState(t) === k).length}</b>` : ''}</span>`).join('')}</div>`;

function renderCalendar() {
  const phone = isPhone(), today = new Date(), todayIso = localToday();
  cal.month ||= new Date(today.getFullYear(), today.getMonth(), 1);
  cal.day ||= todayIso;
  if (cal.scope === 'assigned' && !isManager()) cal.scope = 'all';
  const tasks = calTasks(), byDay = {};
  tasks.forEach((t) => (byDay[t.due_date] ||= []).push(t));
  Object.values(byDay).forEach((l) => l.sort(byDueTime));
  const scopes = [['mine', 'My tasks'], ...(isManager() ? [['assigned', 'Assigned by me']] : []), ['all', isAdmin() ? 'Everyone' : 'All']];
  const from = mondayOf(cal.month), to = addDays(mondayOf(new Date(cal.month.getFullYear(), cal.month.getMonth() + 1, 0)), 6);
  let body;
  if (phone) body = calPhone(tasks, byDay, scopes);
  else {
    const days = []; for (let d = new Date(from); d <= to; d = addDays(d, 1)) days.push(d);
    const inRange = tasks.filter((t) => t.due_date >= isoOf(from) && t.due_date <= isoOf(to)), MAX = 3;
    body = `<div class="bar"><div class="segmented" id="cal-scope">${scopes.map(([k, l]) => `<button type="button" class="${cal.scope === k ? 'active' : ''}" data-scope="${k}">${l}</button>`).join('')}</div></div>
      <div class="bar"><button type="button" class="btn sq-btn" data-cal-mv="-1" aria-label="Previous month">${icon.chevL(17)}</button><button type="button" class="btn" data-cal-today>Today</button><button type="button" class="btn sq-btn" data-cal-mv="1" aria-label="Next month">${icon.chevR(17)}</button>
        <h2 class="cl-title">${esc(monthName(cal.month))}</h2><span class="grow"></span>${calLegend(inRange)}</div>
      <div class="cl-grid" role="grid" aria-label="${esc(monthName(cal.month))}">
        ${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w) => `<div class="cl-wd" role="columnheader">${w}</div>`).join('')}
        ${days.map((d) => { const iso = isoOf(d), list = byDay[iso] || [];
          return `<div class="cl-day ${d.getMonth() !== cal.month.getMonth() || d.getDay() % 6 === 0 ? 'out' : ''} ${iso === todayIso ? 'today' : ''} ${iso < todayIso ? 'past' : ''}" data-day="${iso}" role="gridcell">
            <div class="cl-num"><b>${d.getDate()}</b>${d.getDate() === 1 ? `<span>${d.toLocaleDateString('en-IN', { month: 'short' })}</span>` : ''}
              <button type="button" class="icon-btn" data-cal-add="${iso}" aria-label="New task on ${esc(fmtDate(iso))}" title="New task on this day">${icon.plus(14)}</button></div>
            ${list.slice(0, MAX).map((t) => calChip(t)).join('')}${list.length > MAX ? `<button type="button" class="cl-more" data-cal-more="${iso}">+${list.length - MAX} more</button>` : ''}
          </div>`; }).join('')}</div>`;
  }
  $('#view').innerHTML = pageHTML({ ic: icon.cal, tone: 'yellow', title: 'Calendar', sub: 'Tasks on their due dates. Drag a task to another day to move its due date.', primary: newTaskBtn() }, body, 'cal-page');
  bindCalendar(phone, byDay);
}

// ---------- the phone's four views ----------
function calPhone(tasks, byDay, scopes) {
  const todayIso = localToday(), mon = mondayOf(dayOf(cal.day)), week = Array.from({ length: 7 }, (_, i) => isoOf(addDays(mon, i)));
  const wd = (iso) => dayOf(iso).toLocaleDateString('en-IN', { weekday: 'short' });
  const step = (label, unit) => `<div class="cp-step"><button type="button" class="icon-btn" data-cal-mv="-1" aria-label="Previous ${unit}">${icon.chevL(19)}</button><b>${esc(label)}</b><button type="button" class="icon-btn" data-cal-mv="1" aria-label="Next ${unit}">${icon.chevR(19)}</button></div>`;
  const views = `<div class="segmented is-even" role="group" aria-label="Calendar view">${['day', 'week', 'month', 'list'].map((v) => `<button type="button" class="${cal.view === v ? 'active' : ''}" data-cal-view="${v}">${v[0].toUpperCase() + v.slice(1)}</button>`).join('')}</div>`;
  const who = `<div class="opts">${scopes.map(([k, l]) => `<button type="button" class="opt ${cal.scope === k ? 'on' : ''}" data-scope="${k}">${l}</button>`).join('')}</div>`;
  const addTo = (iso) => `<button type="button" class="cp-none" data-cal-add="${iso}">Nothing due</button>`;
  if (cal.view === 'week') {
    const a = dayOf(week[0]), b = dayOf(week[6]), m = (d) => d.toLocaleDateString('en-IN', { month: 'long' });
    return views + step(`${a.getDate()}${m(a) === m(b) ? '' : ' ' + m(a)} to ${b.getDate()} ${m(b)}`, 'week') + `<div class="cp-week">${week.map((iso) => { const l = byDay[iso] || [];
      return `<section><div class="cp-date ${iso === todayIso ? 'now' : ''}"><span>${wd(iso)}</span><b>${dayOf(iso).getDate()}</b></div><div>${l.length ? l.map((t) => calChip(t, { full: true })).join('') : addTo(iso)}</div></section>`; }).join('')}</div>` + who;
  }
  if (cal.view === 'month') {
    const start = mondayOf(cal.month), last = new Date(cal.month.getFullYear(), cal.month.getMonth() + 1, 0), n = Math.ceil(daysBetween(isoOf(start), isoOf(last)) / 7) * 7;
    const sel = byDay[cal.day] || [];
    return views + step(monthName(cal.month), 'month') + `<div class="cp-month">${['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((w) => `<span>${w}</span>`).join('')}${Array.from({ length: n }, (_, i) => isoOf(addDays(start, i))).map((iso) => { const l = byDay[iso] || [];
      return `<button type="button" data-cal-pick="${iso}" class="${iso === cal.day ? 'on' : ''} ${iso === todayIso ? 'now' : ''} ${iso.slice(0, 7) === isoOf(cal.month).slice(0, 7) ? '' : 'out'}" aria-label="${esc(fmtDate(iso))}, ${nTasks(l.length)}">${dayOf(iso).getDate()}<i>${l.slice(0, 3).map((t) => `<u class="tone-${CAL_TONE[calState(t)]}"></u>`).join('')}</i></button>`; }).join('')}</div>${calLegend()}
      <section class="cp-sel"><h2>${cal.day === todayIso ? 'Today, ' : ''}${esc(dayOf(cal.day).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }))}</h2>${sel.length ? sel.map((t) => calChip(t, { full: true })).join('') : addTo(cal.day)}</section>` + who;
  }
  if (cal.view === 'list') {
    const open = tasks.filter((t) => t.status !== 'completed').sort((a, b) => a.due_date.localeCompare(b.due_date) || byDueTime(a, b)), sun = isoOf(addDays(mondayOf(new Date()), 6)), tom = isoOf(addDays(dayOf(todayIso), 1));
    const G = [['Overdue', (t) => calState(t) === 'overdue'], ['Today', (t) => t.due_date === todayIso && calState(t) !== 'overdue'], ['Tomorrow', (t) => t.due_date === tom], ['Later this week', (t) => t.due_date > tom && t.due_date <= sun], ['Next week and after', (t) => t.due_date > sun && t.due_date > tom]];
    const html = G.map(([label, f]) => { const l = open.filter(f); return l.length ? `<section class="cp-list ${label === 'Overdue' ? 'late' : ''}"><h2>${label}</h2><div class="ncard">${l.map((t) => `<button type="button" data-cal-task="${esc(t.id)}"><i class="tone-${CAL_TONE[calState(t)]}"></i><span>${esc(t.title)}</span><small>${esc(t.due_time && (label === 'Today' || label === 'Tomorrow') ? shortTime(t.due_time) : wd(t.due_date) + ' ' + fmtDate(t.due_date).replace(new RegExp(` ${dayOf(todayIso).toLocaleDateString('en-IN', { month: 'short' })}$`), ''))}</small></button>`).join('')}</div></section>` : ''; }).join('');
    return views + who + (html || `<div class="empty"><div class="art">${icon.cal(26)}</div><h3>Nothing due</h3><p>Tasks with a due date show up here.</p></div>`);
  }
  // Day: timed tasks on an hour line, the rest under "Any time".
  const list = byDay[cal.day] || [], timed = list.filter((t) => t.due_time), any = list.filter((t) => !t.due_time);
  const hrs = timed.map((t) => +t.due_time.slice(0, 2)), h0 = Math.min(9, ...hrs), h1 = Math.max(18, ...hrs.map((h) => h + 1)), HR = 54;
  const lanes = []; // tasks close together sit side by side
  const placed = timed.map((t) => { const top = (+t.due_time.slice(0, 2) + +t.due_time.slice(3, 5) / 60 - h0) * HR + 9; let k = lanes.findIndex((end) => end <= top); if (k < 0) k = lanes.push(0) - 1; lanes[k] = top + HR - 4; return { t, top, k }; });
  return views + `<div class="cp-strip">${week.map((iso) => `<button type="button" data-cal-pick="${iso}" class="${iso === cal.day ? 'on' : iso === todayIso ? 'now' : ''}"><span>${wd(iso)}</span><b>${dayOf(iso).getDate()}</b></button>`).join('')}</div>`
    + step(dayOf(cal.day).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }), 'day')
    + `<div class="cp-any"><b>Any time</b>${any.length ? '' : '<span>Nothing else due</span>'}</div>${any.length ? `<div class="cp-anyl">${any.map((t) => calChip(t, { full: true })).join('')}</div>` : ''}
      <div class="cp-hours" style="height:${(h1 - h0) * HR + 20}px">${Array.from({ length: h1 - h0 + 1 }, (_, i) => `<div style="top:${i * HR}px"><span>${shortTime(`${h0 + i}:00`)}</span></div>`).join('')}
        ${placed.map(({ t, top, k }) => { const st = calState(t), w = 100 / lanes.length; return `<button type="button" class="cp-ev tone-${CAL_TONE[st]}" data-cal-task="${esc(t.id)}" style="top:${top}px;height:${HR - 4}px;left:calc(54px + (100% - 54px) * ${k * w / 100});width:calc((100% - 54px) * ${w / 100} - 3px)"><b>${esc(t.title)}</b><span>${isMeeting(t) ? `Meeting, ${shortTime(t.due_time)}, ${attendeesOf(t).length + 1} people` : `${st === 'done' ? 'Done, was due' : 'Due'} at ${shortTime(t.due_time)}`}</span></button>`; }).join('')}</div>` + who;
}

function bindCalendar(phone, byDay) {
  const v = $('.cal-page');
  const setDay = (iso) => { cal.day = iso; const d = dayOf(iso); cal.month = new Date(d.getFullYear(), d.getMonth(), 1); renderCalendar(); };
  v.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; const s = b.dataset;
    if (s.calTask) openTask(byId(state.tasks, s.calTask));
    else if (s.scope) { cal.scope = s.scope; renderCalendar(); }
    else if (s.calView) { cal.view = s.calView; localStorage.setItem('taskflow-cal-view', cal.view); renderCalendar(); }
    else if (s.calPick) setDay(s.calPick);
    else if (s.calAdd) openTaskEditor(null, { due_date: s.calAdd });
    else if ('calToday' in s) setDay(localToday());
    else if (s.calMv) {
      const n = +s.calMv;
      if (!phone || cal.view === 'month') { cal.month = new Date(cal.month.getFullYear(), cal.month.getMonth() + n, 1); if (phone) cal.day = isoOf(cal.month).slice(0, 7) === localToday().slice(0, 7) ? localToday() : isoOf(cal.month); renderCalendar(); }
      else setDay(isoOf(addDays(dayOf(cal.day), n * (cal.view === 'week' ? 7 : 1))));
    } else if (s.calMore) openMenu(b, byDay[s.calMore].map((t) => ({ label: t.title, hint: `${CAL_LABEL[calState(t)]}${t.due_time ? ', ' + fmtTime(t.due_time) : ''}, ${person(t.assigned_to).full_name}`,
      ic: calState(t) === 'done' ? icon.check : icon.circle, tone: CAL_TONE[calState(t)], onClick: () => openTask(byId(state.tasks, t.id)) })),
      { title: dayOf(s.calMore).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }) });
  });
  if (phone) return;
  // drag a task to another day
  let dragId = null;
  v.addEventListener('dragstart', (e) => {
    const c = e.target.closest?.('[data-cal-task]'); if (!c) return;
    dragId = c.dataset.calTask; c.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', dragId); } catch {}
  });
  v.addEventListener('dragend', () => { dragId = null; $$('.dragging, .drop', v).forEach((x) => x.classList.remove('dragging', 'drop')); });
  $$('.cl-day', v).forEach((cell) => {
    cell.addEventListener('dragover', (e) => { if (!dragId) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; cell.classList.add('drop'); });
    cell.addEventListener('dragleave', (e) => { if (!cell.contains(e.relatedTarget)) cell.classList.remove('drop'); });
    cell.addEventListener('drop', (e) => {
      e.preventDefault(); cell.classList.remove('drop');
      const id = dragId || e.dataTransfer.getData('text/plain'); dragId = null;
      moveTaskTo(id, cell.dataset.day);
    });
  });
}

async function moveTaskTo(id, iso) {
  const t = byId(state.tasks, id);
  if (!t || t.due_date === iso) return;
  if (!canEditTask(t)) { toast('Only the person who created this task can change its date', '', 'gray', icon.lock); return; }
  const held = fixedDays(t);
  if (held && t.status !== 'completed' && !held.includes(isoDow(iso))) {
    toast(`"${t.title}" repeats on ${dayNames(held)}`, 'Change its repeat days to move it to another weekday.', 'blue', icon.repeat, canEditRepeat(t) ? { action: 'Change days', onAction: () => openRepeatEditor(t) } : {});
    return;
  }
  const prev = t.due_date;
  const show = () => { if (location.hash === '#/calendar') renderCalendar(); updateCounts(); };
  const move = async (day) => {
    const saved = saveTask(id, { due_date: day }); show();
    const now = await saved;
    if (now) await syncReminders(now, state.me.id, reminderSelection(id, state.me.id)).catch(() => {});
  };
  try {
    await move(iso);
    const undo = () => move(prev).catch((e) => { fail(e); show(); });
    toast('Due date moved', `"${t.title}" is now due ${fmtDate(iso)}.`, 'blue', icon.cal, { action: 'Undo', onAction: undo });
  } catch (e) { fail(e); show(); }
}

// =====================================================================
//  Repeating: every repeating task in one list, with the days it comes up
// =====================================================================
function nextRepeat(iso, repeat, days) {
  if (repeat === 'weekdays') return nextOnDays(isoOf(addDays(dayOf(iso), 1)), [1, 2, 3, 4, 5]);
  if (repeat === 'weekly') return days?.length ? nextOnDays(isoOf(addDays(dayOf(iso), 1)), days) : isoOf(addDays(dayOf(iso), 7));
  if (repeat === 'monthly') { const d = dayOf(iso), last = new Date(d.getFullYear(), d.getMonth() + 2, 0).getDate(); return isoOf(new Date(d.getFullYear(), d.getMonth() + 1, Math.min(d.getDate(), last))); }
  return isoOf(addDays(dayOf(iso), 1));
}
const isRepeating = (t) => !!REPEATS[t.repeat] && t.status !== 'completed';
const repeatingTasks = () => state.tasks.filter((t) => isRepeating(t) && (t.created_by === state.me.id || t.assigned_to === state.me.id || isAttendee(t)))
  .sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || (a.due_time || '99').localeCompare(b.due_time || '99') || a.title.localeCompare(b.title));

function renderRepeating() {
  const list = repeatingTasks();
  $('#view').innerHTML = pageHTML({ ic: icon.repeat, tone: 'blue', title: 'Repeating', sub: 'Tasks and meetings that repeat. Each one joins your task list on its day. If it repeats more than once a week, a missed day clears itself.', primary: newTaskBtn() }, list.length ? repeatTable(list) : noRepeats(), 'rp-page');
  bindRepeatTable();
}
const noRepeats = () => `<div class="empty"><div class="art">${icon.repeat(30)}</div><h3>Nothing repeats yet</h3><p>Pick a repeat when you create a task, and it will be listed here.</p></div>`;
// The Repeating page and the Repeating tab of the task pages show the same table.
function repeatTable(list) {
  const today = localToday(), when = (t) => !t.due_date ? 'No date' : t.due_date === today ? 'Today' : fmtDay(t.due_date);
  return `<div class="tb-wrap"><table class="tb is-click rp-list"><thead><tr><th>Task</th><th>Repeats</th><th>Next on</th><th>Time</th><th>For</th><th></th></tr></thead><tbody>
      ${list.map((t) => { const late = dueInfo(t)?.state === 'overdue', ppl = isMeeting(t) ? attendeesOf(t) : [person(t.assigned_to)];
        return `<tr data-id="${esc(t.id)}">
        <td><button type="button" class="rp-name" data-open="${esc(t.id)}">${esc(t.title)}</button>${isMeeting(t) ? `<span class="pill tone-purple">${icon.people(12)}Meeting</span>` : ''}</td>
        <td>${esc(repeatLong(t))}</td>
        <td>${esc(when(t))}${late ? '<small class="bad">Overdue</small>' : ''}</td>
        <td>${t.due_time ? esc(fmtTime(t.due_time)) : 'Any time'}</td>
        <td><span class="lv-person">${isMeeting(t) ? avatarStack(ppl, 3) : avatar(ppl[0], 'sm')}<span>${isMeeting(t) ? esc(namesLine(ppl) || 'No one tagged') : ppl[0].id === state.me.id ? 'You' : esc(ppl[0].full_name)}</span></span></td>
        <td class="act">${canEditRepeat(t) ? `<button type="button" class="btn" data-repeat-edit="${esc(t.id)}" aria-label="Change days for ${esc(t.title)}">${icon.pencil(15)}Change days</button>` : ''}</td></tr>`; }).join('')}</tbody></table></div>`;
}
function bindRepeatTable() {
  $$('.rp-list tbody tr').forEach((row) => row.addEventListener('click', (e) => {
    const t = byId(state.tasks, row.dataset.id); if (!t) return;
    if (e.target.closest('[data-repeat-edit]')) openRepeatEditor(t); else openTask(t);
  }));
}

// Change when a repeating task comes up from now on. Finished ones keep their dates.
function openRepeatEditor(t) {
  const today = localToday(), series = t.repeat_parent || t.id;
  const doneToday = state.tasks.some((x) => x.id !== t.id && (x.id === series || x.repeat_parent === series) && x.status === 'completed' && (x.due_date === today || (x.completed_at && localDay(x.completed_at) === today)));
  const soonest = doneToday ? isoOf(addDays(dayOf(today), 1)) : today;
  const from = t.due_date && t.due_date > isoOf(addDays(dayOf(today), 7)) ? t.due_date : soonest;   // one that starts later still starts later
  const days = new Set(repeatDays(t) || [isoDow(t.due_date)]);
  openSheet(`${sheetHead('Change repeat')}
    <form id="repeat-form" novalidate><div class="sheet-body">
      <div class="error on-top" id="rp-error" role="alert"></div>
      <p class="rp-for">${esc(t.title)}</p>
      <div class="field"><label for="rp-every">Repeat</label><select class="select" id="rp-every">${Object.entries(REPEATS).map(([k, v]) => `<option value="${k}" ${t.repeat === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <div class="day-chips" id="rp-days" role="group" aria-label="Repeat every week on">${WEEKDAYS.map(([n, l]) => `<button type="button" class="day-chip" data-day="${n}">${l}</button>`).join('')}</div></div>
      <div class="row">
        <div class="field"><label>Next on</label><input type="hidden" id="rp-due" value="${esc(t.due_date || '')}"></div>
        <div class="field"><label>Time</label><input type="hidden" id="rp-time" value="${esc((t.due_time || '').slice(0, 5))}"><div data-timepick></div></div>
      </div>
      <p class="rp-next" id="rp-next" aria-live="polite"></p>
    </div>
    <div class="sheet-foot"><button type="button" class="btn danger-ghost" id="rp-stop">Stop repeating</button><span class="grow"></span>
      <button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn primary">Save changes</button></div></form>`, (ov) => {
    ov.firstElementChild.classList.add('sheet-mid');
    const every = $('#rp-every', ov), due = $('#rp-due', ov), time = $('#rp-time', ov);
    mountDateInput(due); mountTimePicker($('[data-timepick]', ov), time);
    const picked = () => every.value === 'weekly' ? [...days].sort((a, b) => a - b) : null;
    const held = () => fixedDays({ repeat: every.value, repeat_days: picked() });
    const draw = () => {
      $('#rp-days', ov).hidden = every.value !== 'weekly';
      $$('.day-chip', ov).forEach((b) => { const on = days.has(+b.dataset.day); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
      const dates = [due.value || from]; while (dates.length < 4) dates.push(nextRepeat(dates[dates.length - 1], every.value, picked()));
      $('#rp-next', ov).innerHTML = `<b>Comes up on</b> ${dates.map((d) => esc(fmtDay(d))).join(' · ')}`;
    };
    // New days: the next one is the first of them from today. One that is due or late stays if its day is still picked.
    const redate = () => {
      const h = held();
      if (h && !(t.due_date && t.due_date <= today && h.includes(isoDow(t.due_date)))) due.value = nextOnDays(from, h);
      else due.value = t.due_date || from;
      draw();
    };
    every.addEventListener('change', redate);
    $$('.day-chip', ov).forEach((b) => b.addEventListener('click', () => {
      const n = +b.dataset.day;
      if (days.has(n) && days.size === 1) return;   // keep at least one day
      if (days.has(n)) days.delete(n); else days.add(n);
      redate();
    }));
    due.addEventListener('change', () => { const h = held(); if (due.value && h) due.value = nextOnDays(due.value, h); draw(); });
    draw();
    const save = async (patch, done) => {
      closeSheet();
      const saved = saveTask(t.id, patch);
      route();
      try {
        const now = await saved;
        const mine = reminderSelection(t.id, state.me.id);   // "1 hour before" moves along
        if (state.remindersReady && mine.offsets.size && now?.due_date) await syncReminders(now, state.me.id, mine);
        done();
      } catch (ex) { fail(ex); route(); }
    };
    $('#repeat-form', ov).addEventListener('submit', (e) => {
      e.preventDefault();
      const patch = { repeat: every.value, due_date: due.value || from };
      if ((time.value || '') !== (t.due_time || '').slice(0, 5)) patch.due_time = time.value || null;
      if (picked() || repeatDaysReady()) patch.repeat_days = picked();
      save(patch, () => toast('Repeat changed', `"${t.title}" is next due ${fmtDay(patch.due_date)}.`, 'green', icon.repeat));
    });
    $('#rp-stop', ov).addEventListener('click', () => {
      const old = { repeat: t.repeat, ...('repeat_days' in t ? { repeat_days: t.repeat_days } : {}) };
      const patch = { repeat: null, ...('repeat_days' in t ? { repeat_days: null } : {}), ...(t.due_moved ? { due_date: t.due_date } : {}) };
      save(patch, () => toast('Repeat stopped', `"${t.title}" stays as a one-time task${t.due_date ? `, due ${fmtDay(t.due_date)}` : ''}.`, 'gray', icon.repeat, {
        action: 'Undo', onAction: () => { const back = saveTask(t.id, old); route(); back.catch((ex) => { fail(ex); route(); }); } }));
    });
  });
}

// =====================================================================
//  Reminders
// =====================================================================
const REMIND_OFFSETS = [[0, 'At due time'], [5, '5 min before'], [15, '15 min before'], [60, '1 hour before'], [1440, '1 day before']];
const myReminders = (taskId, userId = state.me.id) => state.reminders.filter((r) => r.task_id === taskId && r.user_id === userId);
const nextReminder = (t) => myReminders(t.id).filter((r) => !r.sent_at && new Date(r.remind_at) > new Date()).sort((a, b) => a.remind_at.localeCompare(b.remind_at))[0];

// Current selection for a person on a task: offsets + custom times.
function reminderSelection(taskId, userId) {
  const rs = taskId ? myReminders(taskId, userId) : [];
  return { offsets: new Set(rs.filter((r) => r.offset_minutes != null).map((r) => r.offset_minutes)), customs: rs.filter((r) => r.offset_minutes == null).map((r) => r.remind_at) };
}
// Make the stored reminders for (task, person) match the selection.
async function syncReminders(task, userId, sel) {
  const due = dueMoment(task.due_date, task.due_time);
  const want = [];
  if (due) sel.offsets.forEach((m) => want.push({ offset_minutes: m, remind_at: new Date(due - m * 60e3).toISOString() }));
  sel.customs.forEach((iso) => want.push({ offset_minutes: null, remind_at: new Date(iso).toISOString() }));
  const have = myReminders(task.id, userId);
  const same = (r, w) => (w.offset_minutes == null ? r.offset_minutes == null && Math.abs(new Date(r.remind_at) - new Date(w.remind_at)) < 60e3 : r.offset_minutes === w.offset_minutes);
  for (const r of have) {
    const w = want.find((x) => same(r, x));
    if (!w) { await store.deleteReminder(r.id); state.reminders = state.reminders.filter((x) => x.id !== r.id); }
    else if (Math.abs(new Date(r.remind_at) - new Date(w.remind_at)) >= 60e3) Object.assign(r, await store.updateReminder(r.id, { remind_at: w.remind_at }));
  }
  for (const w of want) {
    if (have.some((r) => same(r, w))) continue;
    if (new Date(w.remind_at) < Date.now() - 60e3) continue;   // already in the past
    state.reminders.push(await store.addReminder({ task_id: task.id, user_id: userId, ...w }));
  }
}
const askDesktopAlerts = () => { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); };

// The reminders field. getDue() gives { date, time } from the form or task;
// opts.assignee (id) shows "Also remind ..." for the task's creator.
function mountReminders(box, { task, getDue, live = false, assigneeId = null, needDue = null, chosen = null }) {
  const sel = chosen?.sel || reminderSelection(task?.id, state.me.id);
  const aId0 = task ? task.assigned_to : null;
  let alsoAssignee = chosen ? chosen.alsoAssignee : !!(task && aId0 !== state.me.id && myReminders(task.id, aId0).some((r) => r.created_by === state.me.id));
  let adding = false;
  const draw = () => {
    if (!state.remindersReady) { box.innerHTML = ''; return; }
    const { date, time } = getDue();
    const due = dueMoment(date, time);
    const aId = typeof assigneeId === 'function' ? assigneeId() : assigneeId;
    box.innerHTML = `<div class="field rem-field"><label>${icon.bell(14)} Remind me</label>
      <div class="rem-chips">
        ${REMIND_OFFSETS.map(([m, l]) => {
          const at = due ? new Date(due - m * 60e3) : null;
          const past = at && at < Date.now();
          return `<button type="button" class="rem-chip ${sel.offsets.has(m) ? 'on' : ''} ${past && !sel.offsets.has(m) ? 'past' : ''}" data-off="${m}" title="${at ? esc((past ? 'Already passed: ' : '') + fmtDateTime(at.toISOString())) : 'Counts back from the due time'}">${esc(l)}</button>`;
        }).join('')}
        ${sel.customs.map((iso, i) => `<span class="rem-chip on custom">${icon.bell(12)} ${esc(fmtDateTime(iso))}<button type="button" data-rm-custom="${i}" aria-label="Remove">${icon.x(12)}</button></span>`).join('')}
        ${adding ? `<span class="rem-add"><input type="datetime-local" class="input" id="rem-dt"><button type="button" class="btn sm primary" id="rem-dt-ok">Add</button></span>`
          : `<button type="button" class="rem-chip ghost" id="rem-custom">${icon.plus(12)} Pick date & time</button>`}
      </div>
      ${!due ? '<span class="small muted">Pick a reminder and then set the time it counts back from.</span>' : !time ? '<span class="small muted">No time set, so reminders count back from 9:00 AM on the due date.</span>' : ''}
      ${aId && aId !== state.me.id ? `<label class="check-row"><input type="checkbox" id="rem-assignee" ${alsoAssignee ? 'checked' : ''}> Also remind ${esc(person(aId).full_name)}</label>` : ''}
    </div>`;
    $$('[data-off]', box).forEach((b) => b.addEventListener('click', async () => {
      const m = Number(b.dataset.off);
      // No due time yet: ask for one (the form fills in today and focuses Time).
      if (!dueMoment(getDue().date, getDue().time)) {
        if (needDue) { needDue(); } else return toast('This task has no due date', 'Ask the person who assigned it, or pick a custom date and time.', 'orange', icon.bell);
      }
      const d2 = getDue(); const due2 = dueMoment(d2.date, d2.time);
      if (due2 && !sel.offsets.has(m) && new Date(due2 - m * 60e3) < Date.now()) return toast('That time has already passed', `Pick a shorter reminder, or move the due time later.`, 'orange', icon.bell);
      sel.offsets.has(m) ? sel.offsets.delete(m) : sel.offsets.add(m);
      askDesktopAlerts(); draw(); if (live) await save();
    }));
    $$('[data-rm-custom]', box).forEach((b) => b.addEventListener('click', async () => { sel.customs.splice(Number(b.dataset.rmCustom), 1); draw(); if (live) await save(); }));
    $('#rem-custom', box)?.addEventListener('click', () => { adding = true; draw(); const i = $('#rem-dt', box); if (due) i.value = new Date(due - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 16); i.focus(); });
    $('#rem-dt-ok', box)?.addEventListener('click', async () => {
      const v = $('#rem-dt', box).value; if (!v) return;
      const d = new Date(v);
      if (d < Date.now()) return toast('Pick a time in the future', '', 'orange', icon.bell);
      sel.customs.push(d.toISOString()); adding = false; askDesktopAlerts(); draw(); if (live) await save();
    });
    $('#rem-assignee', box)?.addEventListener('change', (e) => { alsoAssignee = e.target.checked; });
  };
  const save = async (savedTask = task) => {
    if (!state.remindersReady || !savedTask) return;
    try {
      await syncReminders(savedTask, state.me.id, sel);
      const aId = savedTask.assigned_to;
      if (aId !== state.me.id && savedTask.created_by === state.me.id) {
        await syncReminders(savedTask, aId, alsoAssignee ? sel : { offsets: new Set(), customs: [] });
      }
      if (live) toast('Reminders saved', '', 'green', icon.bell);
    } catch (ex) { fail(ex); }
  };
  draw();
  return { redraw: draw, save, chosen: () => ({ sel, alsoAssignee }) };
}

// Read a typed time: "2", "230", "2:30", "230p", "2:30 pm", "14:30", "1430", "9a", "noon".
// A bare 1–6 (no AM/PM) means afternoon, since that's when work tasks fall.
function parseTimeText(s) {
  s = String(s || '').trim().toLowerCase().replace(/[\s.]/g, '');
  if (!s) return null;
  if (s === 'noon') return { h: 12, m: 0 };
  if (s === 'midnight') return { h: 0, m: 0 };
  const mt = /^(\d{1,2})(?::?(\d{2}))?(a|am|p|pm)?$/.exec(s);
  if (!mt) return null;
  let h = +mt[1]; const m = mt[2] ? +mt[2] : 0, ap = mt[3];
  if (m > 59) return null;
  if (ap) { if (h < 1 || h > 12) return null; h = h % 12 + (ap[0] === 'p' ? 12 : 0); }
  else if (h > 23) return null;
  else if (mt[1].length === 1 && h >= 1 && h <= 6) h += 12;
  return { h, m };
}

// Time picker: type a time into the field, or pick from a 15-minute list.
// Writes "HH:MM" (24h) into the hidden input and fires "change".
function mountTimePicker(box, input) {
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = (t) => `${pad(t.h)}:${pad(t.m)}`;
  const parse = () => { const m = /^(\d\d):(\d\d)$/.exec(input.value || ''); return m ? { h: +m[1], m: +m[2] } : null; };
  const set = (t) => { input.value = t ? hhmm(t) : ''; input.dispatchEvent(new Event('change')); };
  const STEPS = Array.from({ length: 96 }, (_, i) => ({ h: (i / 4) | 0, m: (i % 4) * 15 }));
  let open = false, active = null; // active = highlighted time in the list

  box.innerHTML = `<div class="tp">
    <div class="tp-btn">${icon.clock(16)}<input class="tp-in" type="text" inputmode="text" autocomplete="off" spellcheck="false" placeholder="Add a time" aria-label="Time" role="combobox" aria-expanded="false" aria-autocomplete="list"><button type="button" class="tp-x" data-tp-clear aria-label="Clear time" title="Clear time">${icon.x(13)}</button></div>
  </div>`;
  const wrap = $('.tp', box), btn = $('.tp-btn', box), tin = $('.tp-in', box), clr = $('[data-tp-clear]', box);
  const showValue = () => { const v = parse(); tin.value = v ? fmtTime(hhmm(v)) : ''; btn.classList.toggle('set', !!v); clr.hidden = !v; };

  const rows = () => {
    const list = STEPS.slice(), a = active;
    if (a && a.m % 15) list.splice(list.findIndex((t) => t.h * 60 + t.m > a.h * 60 + a.m), 0, a);
    return list;
  };
  const drawList = (scroll) => {
    const pop = $('.tp-pop', wrap); if (!pop) return;
    const cur = parse(), a = active;
    $('.tp-list', pop).innerHTML = rows().map((t) => {
      const on = cur && cur.h === t.h && cur.m === t.m, act = a && a.h === t.h && a.m === t.m;
      return `<div class="tp-row ${on ? 'on' : ''} ${act ? 'act' : ''}" role="option" aria-selected="${on}" data-t="${hhmm(t)}"><span>${esc(fmtTime(hhmm(t)))}</span>${on ? icon.check(14) : ''}</div>`;
    }).join('');
    if (scroll) {
      const el = $('.tp-row.act', pop) || $('.tp-row.on', pop);
      const list = $('.tp-list', pop);
      if (el) list.scrollTop = el.offsetTop - list.clientHeight / 2 + el.offsetHeight / 2;
    }
  };
  const near = () => { const d = new Date(); let mins = Math.ceil((d.getHours() * 60 + d.getMinutes()) / 15) * 15 % 1440; return { h: (mins / 60) | 0, m: mins % 60 }; };
  const openPop = () => {
    if (open) return; open = true;
    active = parse() || near();
    tin.setAttribute('aria-expanded', 'true');
    wrap.insertAdjacentHTML('beforeend', `<div class="tp-pop anim" role="listbox" aria-label="Pick a time">
      <div class="tp-quick"><button type="button" data-in="30">In 30 min</button><button type="button" data-in="60">In 1 hour</button><button type="button" data-q="18:00">End of day</button></div>
      <div class="tp-hint">Or type any time, like 9a, 230p or 14:30</div>
      <div class="tp-list"></div>
    </div>`);
    const pop = $('.tp-pop', wrap);
    pop.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the field
    pop.addEventListener('click', (e) => {
      const q = e.target.closest('[data-in],[data-q],[data-t]'); if (!q) return;
      let t;
      if (q.dataset.in) {
        const d = new Date(Date.now() + Number(q.dataset.in) * 60e3);
        let m = Math.ceil(d.getMinutes() / 5) * 5, h = d.getHours(); if (m === 60) { m = 0; h = (h + 1) % 24; }
        t = { h, m };
      } else { const [h, m] = (q.dataset.q || q.dataset.t).split(':').map(Number); t = { h, m }; }
      set(t); closePop(); showValue();
    });
    drawList(true);
    requestAnimationFrame(() => pop.isConnected && pop.scrollIntoView({ block: 'nearest' }));
  };
  const closePop = () => { open = false; active = null; tin.setAttribute('aria-expanded', 'false'); $('.tp-pop', wrap)?.remove(); };
  const commitTyped = () => {
    const txt = tin.value.trim();
    if (!txt) { if (parse()) set(null); }
    else { const t = parseTimeText(txt); if (t) set(t); }
    showValue();
  };

  let selOnUp = false;
  tin.addEventListener('focus', () => { openPop(); tin.select(); selOnUp = true; });
  tin.addEventListener('mouseup', (e) => { if (selOnUp) { e.preventDefault(); selOnUp = false; } });
  tin.addEventListener('click', () => openPop());
  tin.addEventListener('input', () => {
    selOnUp = false; openPop();
    const t = parseTimeText(tin.value);
    if (t) { active = t; drawList(true); }
  });
  tin.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const typed = parseTimeText(tin.value);
      if (typed || !tin.value.trim()) commitTyped(); else if (active) { set(active); showValue(); }
      closePop();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); openPop();
      const list = rows(); let i = active ? list.findIndex((t) => t.h === active.h && t.m === active.m) : -1;
      i = Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      active = list[i]; tin.value = fmtTime(hhmm(active)); drawList(true);
    } else if (e.key === 'Tab') { commitTyped(); closePop(); }
  });
  tin.addEventListener('blur', () => { if (open) { commitTyped(); closePop(); } });
  clr.addEventListener('mousedown', (e) => e.preventDefault());
  clr.addEventListener('click', () => { set(null); closePop(); showValue(); });
  btn.addEventListener('mousedown', (e) => { if (e.target === btn || e.target.closest('svg') && !e.target.closest('.tp-x')) { e.preventDefault(); tin.focus(); } });
  input.addEventListener('change', () => { if (document.activeElement !== tin) showValue(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open && box.isConnected) { e.stopImmediatePropagation(); e.preventDefault(); closePop(); showValue(); tin.select(); }
  }, true);
  showValue();
}

let reminderTimer = null;
function startReminderLoop() {
  clearInterval(reminderTimer);
  let day = localToday();
  const tick = () => {
    if (!state.me) return;
    store.fireMyReminders().catch(() => {});
    if (day !== localToday()) { day = localToday(); scheduleRefresh(); }   // left open overnight
  };
  tick();
  reminderTimer = setInterval(tick, 30e3);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.me) store.fireMyReminders().catch(() => {}); });

// "Add to To-do": a to-do that only carries the title and links back to the task.
const todoFor = (taskId) => state.todos.find((x) => x.task_id === taskId && !x.done);
function todoButton(t) {
  if (state.personalError || t.status === 'completed') return '';
  const td = todoFor(t.id);
  return `<span data-todo-row>${td ? `<a class="btn" href="#/todo" data-go-todo>${icon.checkmark(16)}On your To-do</a>` : `<button type="button" class="btn" data-add-todo>${icon.list(16)}Add to To-do</button>`}</span>`;
}
function bindTodoButton(t, ov) {
  $('[data-go-todo]', ov)?.addEventListener('click', () => closeSheet());
  $('[data-add-todo]', ov)?.addEventListener('click', async () => {
    const draw = () => { updateCounts(); if (!$('[data-todo-row]', ov)) return; $('[data-todo-row]', ov).outerHTML = todoButton(t); bindTodoButton(t, ov); };
    const open = state.todos.filter((x) => !x.done && !x.pending);
    const top = open.length ? Math.min(...open.map((x) => x.position)) - 1 : Date.now() / 1000;
    const { saved } = createTodo(t.title.slice(0, 300), top, t.id);
    draw();
    try {
      await saved;
      toast('Added to your To-do', t.title, 'green', icon.list);
    } catch (ex) { fail(ex); draw(); }
  });
}

function genPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const a = new Uint32Array(10); crypto.getRandomValues(a);
  return [...a].map((n) => chars[n % chars.length]).join('') + '!';
}

async function activateAccount(email, password, fullName) {
  const r = await store.activateMember(email, password, fullName);
  try { await navigator.clipboard.writeText(`${appName()}: ${location.origin + location.pathname}\nEmail: ${email}\nTemporary password: ${password}\nPlease change your password after signing in (click your name, bottom left).`); } catch {}
  toast('Account activated', r.needsConfirmation
    ? 'Login details copied. They must click the confirmation email first.'
    : 'Login details copied to your clipboard. Share them privately.', 'green', icon.check);
  await loadAll();
}

function openActivate(inv) {
  const pw = genPassword();
  openSheet(`${sheetHead('Activate account')}
    <form id="act-form" novalidate><div class="sheet-body">
      <div class="notice">${icon.info(18)}<div>This creates the login for <b>${esc(inv.full_name || inv.email)}</b> (${esc(inv.email)}) right now. Share the password with them privately; they can change it after signing in.</div></div>
      <div class="field"><label>Temporary password <span class="muted" style="font-weight:400">(type your own, or press Generate)</span></label>
        <div class="pw-set">${pwInput('act-pw', pw, true)}<button type="button" class="btn" id="act-gen">Generate</button></div>
        <span class="small muted">They'll be asked to choose their own password after their first sign-in.</span></div>
      <div class="error" id="act-error"></div>
    </div><div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Activate account</button></div></form>`, (ov) => {
    bindPwInput(ov);
    $('#act-gen', ov).addEventListener('click', () => { const i = $('#act-pw', ov); i.value = genPassword(); i.type = 'text'; });
    $('#act-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('button[type=submit]', ov); btn.disabled = true;
      try {
        const pass = $('#act-pw', ov).value;
        if (pass.length < 8) throw new Error('Use at least 8 characters.');
        await activateAccount(inv.email, pass, inv.full_name);
        closeSheet(); route();
      } catch (ex) { $('#act-error', ov).textContent = friendlyAuthError(ex); btn.disabled = false; }
    });
  });
}

function friendlyAuthError(ex) {
  const m = ex?.message || String(ex);
  if (/Database error saving new user/i.test(m)) return 'This email has not been invited, or the invitation was already used.';
  if (/rate limit/i.test(m)) return 'Supabase email limit reached. Run supabase/migrations/011_admin_create_login.sql in Supabase once, then Activate works without sending any email.';
  return m;
}

function managerOptions(selected, excludeId = null) {
  const leads = state.profiles.filter((m) => m.active && ['manager', 'admin'].includes(m.role) && m.id !== excludeId);
  return `<option value="">Nobody</option>` + leads.map((m) => `<option value="${esc(m.id)}" ${m.id === selected ? 'selected' : ''}>${esc(m.full_name)}${m.id === state.me.id ? ' (me)' : ''} · ${esc(roleLabel(m.role))}</option>`).join('');
}
const reportsTo = (p) => p.manager_id ? person(p.manager_id) : null;

function teamOptions(deptId, selected) {
  return `<option value="">No team</option>` + state.teams.filter((t) => !deptId || t.department_id === deptId)
    .map((t) => `<option value="${esc(t.id)}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
}
function deptOptions(selected) {
  return `<option value="">No department</option>` + state.departments.map((d) => `<option value="${esc(d.id)}" ${d.id === selected ? 'selected' : ''}>${esc(d.name)}</option>`).join('');
}

function openInvite(presetDept = '', presetTeam = '') {
  if (typeof presetDept !== 'string') presetDept = '';
  const admin = isAdmin();
  const dept = admin ? (presetDept || state.departments[0]?.id || '') : state.me.department_id;
  openSheet(`${sheetHead('Add a person')}
    <form id="inv-form" novalidate><div class="sheet-body">
      <div class="error on-top" id="i-error" role="alert"></div>
      <div class="notice">${icon.info(18)}<div>They will activate their own account with this email and choose a password. Nobody else can sign up.</div></div>
      <div class="row">
        <div class="field"><label>Full name</label><input class="input" id="i-name" placeholder="Full name"></div>
        <div class="field"><label>Email</label><input class="input" id="i-email" type="email" placeholder="name@company.com"></div>
      </div>
      <div class="field"><label>Job title</label><input class="input" id="i-title" placeholder="e.g. Support Specialist"></div>
      <div class="row">
        <div class="field"><label>Role</label><select class="select" id="i-role" ${admin ? '' : 'disabled'}>
          <option value="member">Team member</option>${admin ? '<option value="manager">Manager</option><option value="admin">Admin</option>' : ''}</select></div>
        <div class="field"><label>Department</label><select class="select" id="i-dept" ${admin ? '' : 'disabled'}>${deptOptions(dept)}</select></div>
      </div>
      <div class="row">
        <div class="field"><label>Team</label><select class="select" id="i-team">${teamOptions(dept, presetTeam)}</select></div>
        <div class="field"><label>Reports to</label><select class="select" id="i-mgr">${managerOptions(state.me.id)}</select></div>
      </div>
      <label class="check-row"><input type="checkbox" id="i-now" checked> <span><b>Activate account now</b><br><span class="small muted">Create their login immediately with a temporary password (copied for you to share).</span></span></label>
      <div class="field" id="i-pw-wrap"><label>Temporary password</label><input class="input" id="i-pw" autocomplete="off"></div>
      
    </div><div class="sheet-foot"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Add person</button></div></form>`, (ov) => {
    $('#i-dept', ov).addEventListener('change', (e) => { $('#i-team', ov).innerHTML = teamOptions(e.target.value); });
    $('#i-pw', ov).value = genPassword();
    $('#i-now', ov).addEventListener('change', (e) => { $('#i-pw-wrap', ov).classList.toggle('hidden', !e.target.checked); });
    $('#inv-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = $('#i-email', ov).value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return formError(ov, '#i-error', 'Enter a valid email.', '#i-email');
      if ($('#i-now', ov).checked && $('#i-pw', ov).value.length < 8) return formError(ov, '#i-error', 'Use a temporary password of at least 8 characters.', '#i-pw');
      try {
        await store.createInvitation({
          email, full_name: $('#i-name', ov).value.trim(), title: $('#i-title', ov).value.trim(),
          role: $('#i-role', ov).value, department_id: $('#i-dept', ov).value || null, team_id: $('#i-team', ov).value || null,
          manager_id: $('#i-mgr', ov).value || null,
        });
        if ($('#i-now', ov).checked) {
          const pass = $('#i-pw', ov).value;
          if (pass.length < 8) throw new Error('Use a temporary password of at least 8 characters.');
          try { await activateAccount(email, pass, $('#i-name', ov).value.trim()); }
          catch (ex2) { closeSheet(); route(); return toast('Added, but not activated yet', friendlyAuthError(ex2), 'orange'); }
        } else toast('Person added', `${email} can now activate their account.`, 'green', icon.check);
        closeSheet();
        route();
      } catch (ex) { $('#i-error', ov).textContent = friendlyAuthError(ex); }
    });
  });
}

function openPersonEditor(p) {
  openSheet(`${sheetHead(p.full_name)}
    <form id="p-form"><div class="sheet-body">
      <div class="row">
        <div class="field"><label>Full name</label><input class="input" id="p-name" value="${esc(p.full_name)}"></div>
        <div class="field"><label>Job title</label><input class="input" id="p-title" value="${esc(p.title)}"></div>
      </div>
      <div class="row">
        <div class="field"><label>Role</label><select class="select" id="p-role" ${p.id === state.me.id ? 'disabled' : ''}>${['member', 'manager', 'admin'].map((r) => `<option value="${r}" ${r === p.role ? 'selected' : ''} style="text-transform:capitalize">${roleLabel(r)}</option>`).join('')}</select></div>
        <div class="field"><label>Department</label><select class="select" id="p-dept">${deptOptions(p.department_id)}</select></div>
      </div>
      <div class="row">
        <div class="field"><label>Team</label><select class="select" id="p-team">${teamOptions(p.department_id, p.team_id)}</select></div>
        <div class="field"><label>Reports to</label><select class="select" id="p-mgr">${managerOptions(p.manager_id, p.id)}</select></div>
      </div>
      ${p.id === state.me.id ? '<div class="small muted">You can change your own department, team and manager here. Your role stays Admin so you cannot lock yourself out; admins already have every manager permission.</div>' : ''}
      <div class="pw-box">
        <div><b>Set a temporary password</b><div class="small muted">Nobody (including admins) can see an existing password. Type one or generate one; ${p.id === state.me.id ? 'this changes your own password.' : `${esc(p.full_name)} will be asked to choose their own after signing in with it.`}</div></div>
        <div class="pw-set">${pwInput('p-newpw', '')}<button type="button" class="btn sm" id="p-gen" title="Generate a random password">Generate</button><button type="button" class="btn sm primary" id="p-reset">Set password</button></div>
        <div class="error" id="p-pw-err"></div>
        <div class="pw-result hidden" id="p-pw-result"></div>
      </div>
      <div class="small muted">${esc(p.email)}</div>
    </div><div class="sheet-foot">
      ${p.id !== state.me.id ? `<button type="button" class="btn ${p.active ? 'danger' : ''} left" id="p-active">${p.active ? 'Deactivate' : 'Reactivate'}</button>` : ''}
      ${p.id !== state.me.id && isAdmin() ? `<button type="button" class="btn danger" id="p-delete">${icon.trash(16)} Delete user</button>` : ''}
      <button type="button" class="btn" id="p-kpi">View KPIs</button>
      <button class="btn primary" type="submit">Save</button></div></form>`, (ov) => {
    $('#p-dept', ov).addEventListener('change', (e) => { $('#p-team', ov).innerHTML = teamOptions(e.target.value); });
    bindPwInput(ov);
    $('#p-gen', ov).addEventListener('click', () => { const i = $('#p-newpw', ov); i.value = genPassword(); i.type = 'text'; i.focus(); });
    $('#p-reset', ov).addEventListener('click', async (e) => {
      const b = e.currentTarget;
      const pw = $('#p-newpw', ov).value;
      $('#p-pw-err', ov).textContent = '';
      if (pw.length < 8) { $('#p-pw-err', ov).textContent = 'Use at least 8 characters.'; $('#p-newpw', ov).focus(); return; }
      if (!await confirmDialog({ title: `Set a new password for ${p.id === state.me.id ? 'yourself' : p.full_name}?`, body: 'Their current password stops working straight away.', confirm: 'Set password', tone: 'blue' })) return;
      b.disabled = true;
      try {
        await store.adminResetPassword(p.id, pw);
        const box = $('#p-pw-result', ov);
        box.classList.remove('hidden');
        box.innerHTML = `<div class="small muted">Password set for ${esc(p.full_name)}. Share it privately:</div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><code class="pw-code">${esc(pw)}</code><button type="button" class="btn sm primary" id="p-pw-copy">Copy login details</button></div>`;
        $('#p-pw-copy', ov).addEventListener('click', async () => {
          const text = `${appName()}: ${location.origin + location.pathname}\nEmail: ${p.email}\nTemporary password: ${pw}\nPlease change it after signing in (click your name, bottom left).`;
          try { await navigator.clipboard.writeText(text); toast('Copied', 'Share it with them privately.', 'green', icon.check); } catch { prompt('Copy this', text); }
        });
        b.textContent = 'Password set'; setTimeout(() => { b.disabled = false; b.textContent = 'Set password'; }, 2500);
      } catch (ex) { b.disabled = false; fail(new Error(/admin_reset_password|function/i.test(ex.message) && !/Only an admin/.test(ex.message) ? 'Run supabase/migrations/004_people_admin.sql in Supabase first.' : ex.message)); }
    });
    $('#p-kpi', ov).addEventListener('click', () => { closeSheet(); location.hash = '#/kpi/' + encodeURIComponent(p.id); });
    $('#p-delete', ov)?.addEventListener('click', () => { closeSheet(true); openDeleteUser(p); });
    $('#p-active', ov)?.addEventListener('click', async () => {
      try { await store.updateProfile(p.id, { active: !p.active }); await loadAll(); closeSheet(); route(); } catch (ex) { fail(ex); }
    });
    $('#p-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      const patch = { full_name: $('#p-name', ov).value.trim(), title: $('#p-title', ov).value.trim(),
        department_id: $('#p-dept', ov).value || null, team_id: $('#p-team', ov).value || null, manager_id: $('#p-mgr', ov).value || null };
      if (p.id !== state.me.id) patch.role = $('#p-role', ov).value;
      try { await store.updateProfile(p.id, patch); await loadAll(); closeSheet(); route(); toast('Saved', '', 'green', icon.check); } catch (ex) { fail(ex); }
    });
  });
}

// Admin-only: delete someone for good. Their login is removed, their open
// tasks go to someone else (or are deleted), and finished work stays in the
// history under "Name (deleted)".
function openDeleteUser(p) {
  const open = state.tasks.filter((t) => t.assigned_to === p.id && t.status !== 'completed');
  const done = state.tasks.filter((t) => t.assigned_to === p.id && t.status === 'completed').length;
  const given = state.tasks.filter((t) => t.created_by === p.id && t.assigned_to !== p.id).length;
  const heirs = state.profiles.filter((x) => x.active && !x.deleted_at && x.id !== p.id).sort((a, b) => a.full_name.localeCompare(b.full_name));
  const def = (p.manager_id && heirs.some((h) => h.id === p.manager_id)) ? p.manager_id : state.me.id;
  const confirmWord = (p.full_name || p.email).trim();
  openSheet(`${sheetHead('Delete ' + p.full_name)}
    <form id="del-form"><div class="sheet-body">
      <div class="notice danger-notice">${icon.alert(18)}<div><b>This cannot be undone.</b> ${esc(p.full_name)} will be signed out and can never log in again with ${esc(p.email)}. Their private to-dos and notes are deleted. Completed tasks, remarks and history stay, labelled "${esc(p.full_name)} (deleted)".</div></div>
      <p class="small muted" style="margin:0">They have ${plural(open.length, 'open task')} and ${done} completed, and have given ${plural(given, 'task')} to others.</p>
      ${open.length ? `<div class="field"><label for="del-heir">Their ${open.length} open task${open.length === 1 ? '' : 's'}</label>
        <select class="select" id="del-heir">
          ${heirs.map((h) => `<option value="${esc(h.id)}" ${h.id === def ? 'selected' : ''}>Give to ${esc(h.full_name)}${h.id === state.me.id ? ' (me)' : ''}${h.title ? ', ' + esc(h.title) : ''}</option>`).join('')}
          <option value="">Delete their open tasks too</option>
        </select></div>` : ''}
      <div class="field"><label for="del-confirm">Type <b>${esc(confirmWord)}</b> to confirm</label>
        <input class="input" id="del-confirm" autocomplete="off" spellcheck="false" placeholder="${esc(confirmWord)}"></div>
      <div class="error" id="del-error"></div>
    </div><div class="sheet-foot">
      <button type="button" class="btn" data-close>Cancel</button>
      <button type="submit" class="btn danger solid" id="del-go" disabled>${icon.trash(16)} Delete user</button>
    </div></form>`, (ov) => {
    const go = $('#del-go', ov); const inp = $('#del-confirm', ov);
    const norm = (x) => x.trim().toLowerCase().replace(/\s+/g, ' ');
    inp.addEventListener('input', () => { go.disabled = norm(inp.value) !== norm(confirmWord); });
    inp.focus();
    $('#del-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      const heir = $('#del-heir', ov)?.value || null;
      go.disabled = true; go.textContent = 'Deleting…';
      try {
        const n = await store.adminDeleteUser(p.id, heir);
        await loadAll(); closeSheet(); route();
        toast('User deleted', n ? (heir ? `${n} open task${n === 1 ? '' : 's'} moved to ${person(heir).full_name}.` : `${n} open task${n === 1 ? '' : 's'} deleted.`) : `${p.full_name} can no longer sign in.`, 'gray', icon.trash);
      } catch (ex) { $('#del-error', ov).textContent = ex.message; go.disabled = false; go.innerHTML = `${icon.trash(16)} Delete user`; }
    });
  });
}

function openProfileSheet() {
  const me = state.me;
  openSheet(`${sheetHead('Your profile')}
    <form id="me-form"><div class="sheet-body">
      <div style="display:flex;gap:14px;align-items:center">${avatar(me, 'lg')}<div><b style="font-size:18px">${esc(me.full_name)}</b><div class="muted small">${esc(me.email)}</div>
        <div class="small muted">${esc(orgLine(me, roleLabel(me.role)))}</div></div></div>
      <div class="row">
        <div class="field"><label>Full name</label><input class="input" id="me-name" value="${esc(me.full_name)}"></div>
        <div class="field"><label>Job title</label><input class="input" id="me-title" value="${esc(me.title)}"></div>
      </div>
      <div class="pw-box"><div><b>Password</b><div class="small muted">Change it any time.</div></div><button type="button" class="btn sm" id="me-chpw">${icon.lock(14)} Change password</button></div>
      ${store.mode === 'demo' ? `<button type="button" class="btn sm" id="reset-demo" style="justify-self:start">Reset demo data</button>` : ''}
    </div><div class="sheet-foot">
      <button type="button" class="btn danger left" id="sign-out">${icon.out(16)} Sign out</button>
      <button class="btn primary" type="submit">Save</button></div></form>`, (ov) => {
    $('#sign-out', ov).addEventListener('click', signOut);
    $('#me-chpw', ov).addEventListener('click', () => { closeSheet(true); setTimeout(() => openChangePassword(false), 50); });
    $('#reset-demo', ov)?.addEventListener('click', async () => { store.resetDemo(); await signOut(); toast('Demo data reset'); });
    $('#me-form', ov).addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await store.updateProfile(me.id, { full_name: $('#me-name', ov).value.trim() || me.full_name, title: $('#me-title', ov).value.trim() });
        await loadAll(); closeSheet(); renderShell(); route(); toast('Profile saved', '', 'green', icon.check);
      } catch (ex) { fail(ex); }
    });
  });
}

async function signOut() {
  closeSheet(true);
  unsubscribe?.(); unsubscribe = null;
  await store.signOut();
  state.me = null;
  history.replaceState(null, '', location.pathname);
  renderAuth();
}

// =====================================================================
//  Start
// =====================================================================
(async function start() {
  try {
    store = await createDataStore();
    // Branding is readable before sign-in, so the login page shows it too.
    store.getBranding?.().then((v) => { if (v && !state.settings) setBranding(v); }).catch(() => {});
  } catch (e) {
    app().innerHTML = `<div class="auth"><div class="auth-card"><h1>Could not start</h1><p class="lead">${esc(e.message)}</p></div></div>`;
    return;
  }
  store.onAuthChange((event) => {
    if (event === 'PASSWORD_RECOVERY') renderSetPassword();
    if (event === 'SIGNED_OUT' && state.me) { state.me = null; renderAuth(); }
  });
  await boot();
})();

// A plain, card-sized drag picture. The browser's default one includes the card's
// hover lift, shadow and hidden tooltips, which made the cursor vanish on some PCs.
function setCardDragImage(e, el) {
  try {
    const r = el.getBoundingClientRect();
    const ghost = el.cloneNode(true);
    ghost.classList.add('drag-ghost');
    ghost.style.width = r.width + 'px';
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, Math.round(e.clientX - r.left), Math.round(e.clientY - r.top));
    setTimeout(() => ghost.remove(), 0);
  } catch {}
}
