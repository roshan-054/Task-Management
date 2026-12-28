// Demo backend: keeps everything in this browser's localStorage and
// applies the same permission rules as supabase/schema.sql, so you can
// try the whole app without any setup. Open two tabs, sign in as a
// manager in one and a member in the other to see live notifications.
//
// This file is also the reference for the adapter interface: a new
// backend (Firebase, your own API, ...) only needs these methods.

const DB_KEY = 'taskflow-demo-v1';
const SESSION_KEY = 'taskflow-demo-session';
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2));
const now = () => new Date().toISOString();
const daysFromNow = (d) => { const x = new Date(); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();

function seed() {
  const dOps = uid(), dSales = uid();
  const tDel = uid(), tSup = uid(), tField = uid(), tInside = uid();
  const P = (email, full_name, role, department_id, team_id, title) =>
    ({ id: uid(), email, full_name, role, department_id, team_id, title, active: true, created_at: now(), password: 'demo123' });
  const admin = P('admin@demo.app', 'Asha Admin', 'admin', dOps, null, 'Administrator');
  const mOps = P('meera@demo.app', 'Meera Kapoor', 'manager', dOps, tDel, 'Operations Manager');
  const mSales = P('rahul@demo.app', 'Rahul Verma', 'manager', dSales, tField, 'Sales Manager');
  const u1 = P('arjun@demo.app', 'Arjun Mehta', 'member', dOps, tDel, 'Delivery Lead');
  const u2 = P('priya@demo.app', 'Priya Nair', 'member', dOps, tSup, 'Support Specialist');
  const u3 = P('kabir@demo.app', 'Kabir Singh', 'member', dSales, tField, 'Account Executive');
  const u4 = P('sara@demo.app', 'Sara Khan', 'member', dSales, tInside, 'Inside Sales');
  [u1, u2].forEach((u) => { u.manager_id = mOps.id; }); [u3, u4].forEach((u) => { u.manager_id = mSales.id; });

  const T = (title, by, to, status, priority, due, extra = {}) => {
    const created_at = extra.created_at || hoursAgo(24 * 6);
    return {
      id: uid(), title, description: extra.description || '', status, priority, due_date: due,
      links: extra.links || [], created_by: by.id, assigned_to: to.id, created_at, updated_at: created_at,
      completed_at: status === 'completed' ? (extra.completed_at || hoursAgo(30)) : null,
    };
  };
  const tasks = [
    T('Prepare Q4 delivery schedule', mOps, u1, 'in_progress', 'high', daysFromNow(2), {
      description: 'Consolidate all client delivery dates for October to December and flag conflicts.',
      links: [{ label: 'Delivery tracker', url: 'https://example.com/tracker' }] }),
    T('Resolve ticket backlog over 3 days old', mOps, u2, 'not_started', 'urgent', daysFromNow(1), {
      links: [{ label: 'Helpdesk queue', url: 'https://example.com/helpdesk' }] }),
    T('Update vendor contact sheet', mOps, u2, 'completed', 'low', daysFromNow(-3), { completed_at: hoursAgo(24 * 4) }),
    T('Warehouse audit checklist', mOps, u1, 'completed', 'medium', daysFromNow(-1), { completed_at: hoursAgo(20) }),
    T('Client onboarding deck for Zenith', mOps, u3, 'on_hold', 'high', daysFromNow(4), {
      description: 'Waiting on final pricing from finance.',
      links: [{ label: 'Draft deck', url: 'https://example.com/deck' }, { label: 'Pricing doc', url: 'https://example.com/pricing' }] }),
    T('Follow up with 10 warm leads', mSales, u3, 'in_progress', 'medium', daysFromNow(3)),
    T('Monthly pipeline report', mSales, u4, 'completed', 'high', daysFromNow(-5), { completed_at: hoursAgo(24 * 7) }),
    T('Demo call with Orion Labs', mSales, u4, 'not_started', 'medium', daysFromNow(-1)),
    T('Share route plan for field visits', mSales, u1, 'completed', 'medium', daysFromNow(-2), { completed_at: hoursAgo(24 * 1.5) }),
    T('Clean up my inbox rules', u1, u1, 'not_started', 'low', null),
    { ...T('Weekly ops sync', mOps, mOps, 'not_started', 'medium', daysFromNow(1), { description: 'Go through the delivery schedule and open tickets.' }),
      task_type: 'meeting', attendees: [u1.id, u2.id], due_time: '11:00' },
  ];
  tasks.forEach((t) => { t.task_type ||= 'task'; t.attendees ||= []; });
  const platforms = ['Amazon', 'Custom', 'Other'].map((name) => ({ id: uid(), department_id: dOps, name, archived: false, created_at: now() }));
  [[0, 0], [1, 1], [2, 0], [3, 2]].forEach(([ti, pi]) => { tasks[ti].platform_id = platforms[pi].id; });
  return {
    platforms,
    departments: [{ id: dOps, name: 'Operations', created_at: now() }, { id: dSales, name: 'Sales', created_at: now() }],
    teams: [
      { id: tDel, name: 'Delivery', department_id: dOps }, { id: tSup, name: 'Support', department_id: dOps },
      { id: tField, name: 'Field Sales', department_id: dSales }, { id: tInside, name: 'Inside Sales', department_id: dSales },
    ],
    profiles: [admin, mOps, mSales, u1, u2, u3, u4],
    invitations: [],
    tasks,
    notifications: [],
    task_remarks: [
      { id: uid(), task_id: tasks[4].id, author_id: u3.id, kind: 'blocker', reason: 'dependency', tagged: [u2.id, mSales.id],
        body: 'Waiting for final pricing sheet from Priya before I can finish the deck.', created_at: hoursAgo(20), resolved_at: null, resolved_by: null },
      { id: uid(), task_id: tasks[0].id, author_id: u1.id, kind: 'note', reason: null, tagged: [],
        body: 'Draft shared with the team, final version by Wednesday.', created_at: hoursAgo(5), resolved_at: null, resolved_by: null },
    ],
    task_events: tasks.flatMap((t) => [
      { id: uid(), task_id: t.id, changed_by: t.created_by, from_status: null, to_status: 'not_started', created_at: t.created_at },
      ...(t.completed_at ? [{ id: uid(), task_id: t.id, changed_by: t.assigned_to, from_status: 'in_progress', to_status: 'completed', created_at: t.completed_at }] : []),
    ]),
  };
}

export const DEMO_ACCOUNTS = [
  { email: 'admin@demo.app', label: 'Admin' },
  { email: 'meera@demo.app', label: 'Manager · Ops' },
  { email: 'rahul@demo.app', label: 'Manager · Sales' },
  { email: 'arjun@demo.app', label: 'Member · Ops' },
  { email: 'kabir@demo.app', label: 'Member · Sales' },
];

const strip = ({ password, ...p }) => p;
const clone = (x) => JSON.parse(JSON.stringify(x));

export class LocalAdapter {
  constructor() {
    this.mode = 'demo';
    this.demoAccounts = DEMO_ACCOUNTS;
    this.listeners = new Set();
    this.bc = 'BroadcastChannel' in window ? new BroadcastChannel('taskflow-demo') : null;
    const onRemote = (msg) => this.listeners.forEach((fn) => fn(msg));
    if (this.bc) this.bc.onmessage = (e) => onRemote(e.data);
    else window.addEventListener('storage', (e) => e.key === DB_KEY + ':event' && e.newValue && onRemote(JSON.parse(e.newValue)));
  }

  // ---------- storage ----------
  get db() {
    let raw = null;
    try { raw = localStorage.getItem(DB_KEY); } catch {}
    if (!raw) { const s = seed(); this.save(s); return s; }
    const db = JSON.parse(raw);
    db.task_events ||= [];
    db.task_remarks ||= [];
    db.todos ||= [];
    db.todo_lists ||= [];
    db.reminders ||= [];
    db.notes ||= [];
    db.projects ||= [];
    if (!db.platforms) {   // demo data saved before platforms existed
      const ops = db.departments.find((d) => d.name === 'Operations') || db.departments[0];
      db.platforms = ops ? ['Amazon', 'Custom', 'Other'].map((name) => ({ id: uid(), department_id: ops.id, name, archived: false, created_at: now() })) : [];
    }
    return db;
  }
  save(db) { try { localStorage.setItem(DB_KEY, JSON.stringify(db)); } catch {} }
  emit(msg) {
    this.listeners.forEach((fn) => fn(msg));               // this tab
    if (this.bc) this.bc.postMessage(msg);                  // other tabs
    else try { localStorage.setItem(DB_KEY + ':event', JSON.stringify({ ...msg, t: Date.now() })); } catch {}
  }
  resetDemo() { try { localStorage.removeItem(DB_KEY); } catch {} }

  // ---------- auth ----------
  get uid() { try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; } }
  me(db = this.db) {
    const p = db.profiles.find((x) => x.id === this.uid && x.active);
    if (!p) throw new Error('Please sign in again.');
    return p;
  }
  async getSessionUserId() { return this.db.profiles.some((p) => p.id === this.uid && p.active) ? this.uid : null; }
  async signIn(email, password) {
    const p = this.db.profiles.find((x) => x.email === email.trim().toLowerCase());
    if (!p || p.password !== password) throw new Error('Invalid login credentials');
    if (!p.active) throw new Error('This account has been deactivated.');
    sessionStorage.setItem(SESSION_KEY, p.id);
  }
  async activate(email, password, fullName) {
    const db = this.db;
    const e = email.trim().toLowerCase();
    if (db.profiles.some((p) => p.email === e)) throw new Error('An account with this email already exists. Sign in instead.');
    const inv = db.invitations.find((i) => i.email === e);
    if (!inv) throw new Error('This email has not been invited. Ask your admin or manager to add you first.');
    if (password.length < 6) throw new Error('Password should be at least 6 characters.');
    const p = { id: uid(), email: e, full_name: inv.full_name || fullName || e.split('@')[0], title: inv.title || '',
      role: inv.role, department_id: inv.department_id, team_id: inv.team_id, active: true, created_at: now(), password };
    db.profiles.push(p);
    inv.accepted_at = now();
    this.save(db);
    sessionStorage.setItem(SESSION_KEY, p.id);
    this.emit({ kind: 'directory' });
    return { needsConfirmation: false };
  }
  async resetPassword() { throw new Error('Password reset email is not available in demo mode. Demo password is demo123.'); }
  async updatePassword(password) {
    const db = this.db; this.me(db).password = password; this.save(db);
  }
  onAuthChange() {}
  async signOut() { sessionStorage.removeItem(SESSION_KEY); }

  // ---------- directory ----------
  async getProfile(id) { const p = this.db.profiles.find((x) => x.id === id); return p ? strip(p) : null; }
  async listProfiles() { return this.db.profiles.map(strip).sort((a, b) => a.full_name.localeCompare(b.full_name)); }
  async updateProfile(id, patch) {
    const db = this.db; const me = this.me(db);
    const p = db.profiles.find((x) => x.id === id);
    if (!p) throw new Error('Not found');
    if (patch.manager_id && patch.manager_id === id) throw new Error('Someone cannot report to themselves.');
    if (me.role !== 'admin') {
      if (id !== me.id) throw new Error('You can only edit your own profile.');
      for (const k of ['role', 'department_id', 'team_id', 'manager_id', 'active', 'email'])
        if (k in patch && patch[k] !== p[k]) throw new Error('Only an admin can change role, department, team or status.');
    }
    Object.assign(p, patch); this.save(db); this.emit({ kind: 'directory' });
    return strip(p);
  }
  requireAdmin(db) { if (this.me(db).role !== 'admin') throw new Error('Only an admin can do this.'); }
  async listDepartments() { return clone(this.db.departments).sort((a, b) => a.name.localeCompare(b.name)); }
  async createDepartment(name) {
    const db = this.db; this.requireAdmin(db);
    if (db.departments.some((d) => d.name.toLowerCase() === name.toLowerCase())) throw new Error('That department already exists.');
    const d = { id: uid(), name, created_at: now() }; db.departments.push(d); this.save(db); this.emit({ kind: 'directory' }); return d;
  }
  async deleteDepartment(id) {
    const db = this.db; this.requireAdmin(db);
    const teamIds = db.teams.filter((t) => t.department_id === id).map((t) => t.id);
    db.departments = db.departments.filter((d) => d.id !== id);
    db.teams = db.teams.filter((t) => t.department_id !== id);
    db.profiles.forEach((p) => { if (p.department_id === id) p.department_id = null; if (teamIds.includes(p.team_id)) p.team_id = null; });
    this.save(db); this.emit({ kind: 'directory' });
  }
  async listTeams() { return clone(this.db.teams).sort((a, b) => a.name.localeCompare(b.name)); }
  async createTeam(name, department_id) {
    const db = this.db; this.requireAdmin(db);
    const t = { id: uid(), name, department_id }; db.teams.push(t); this.save(db); this.emit({ kind: 'directory' }); return t;
  }
  async renameDepartment(id, name) {
    const db = this.db; this.requireAdmin(db);
    if (db.departments.some((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase())) throw new Error('That department already exists.');
    const d = db.departments.find((x) => x.id === id); if (!d) throw new Error('Not found');
    d.name = name; this.save(db); this.emit({ kind: 'directory' }); return clone(d);
  }
  async renameTeam(id, name) {
    const db = this.db; this.requireAdmin(db);
    const t = db.teams.find((x) => x.id === id); if (!t) throw new Error('Not found');
    if (db.teams.some((x) => x.id !== id && x.department_id === t.department_id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('That team already exists in this department.');
    t.name = name; this.save(db); this.emit({ kind: 'directory' }); return clone(t);
  }
  // ---------- platforms (mirrors migrations/006_platforms.sql) ----------
  canManagePlatforms(me, deptId) { return me.role === 'admin' || (me.role === 'manager' && me.department_id === deptId); }
  async listPlatforms() { return clone(this.db.platforms).sort((a, b) => a.name.localeCompare(b.name)); }
  async createPlatform(department_id, name) {
    const db = this.db; const me = this.me(db);
    if (!this.canManagePlatforms(me, department_id)) throw new Error("Only this department's manager or an admin can add platforms.");
    name = (name || '').trim(); if (!name || name.length > 60) throw new Error('Give the platform a name (up to 60 characters).');
    if (db.platforms.some((p) => p.department_id === department_id && p.name.toLowerCase() === name.toLowerCase())) throw new Error('That platform already exists in this department.');
    const p = { id: uid(), department_id, name, archived: false, created_by: me.id, created_at: now() };
    db.platforms.push(p); this.save(db); this.emit({ kind: 'directory' }); return clone(p);
  }
  async renamePlatform(id, name) {
    const db = this.db; const me = this.me(db);
    const p = db.platforms.find((x) => x.id === id); if (!p) throw new Error('Not found');
    if (!this.canManagePlatforms(me, p.department_id)) throw new Error("Only this department's manager or an admin can rename platforms.");
    name = (name || '').trim(); if (!name || name.length > 60) throw new Error('Give the platform a name (up to 60 characters).');
    if (db.platforms.some((x) => x.id !== id && x.department_id === p.department_id && x.name.toLowerCase() === name.toLowerCase())) throw new Error('That platform already exists in this department.');
    p.name = name; this.save(db); this.emit({ kind: 'directory' }); return clone(p);
  }
  async restorePlatform(id) {
    const db = this.db; const me = this.me(db);
    const p = db.platforms.find((x) => x.id === id); if (!p) throw new Error('Not found');
    if (!this.canManagePlatforms(me, p.department_id)) throw new Error("Only this department's manager or an admin can restore platforms.");
    p.archived = false; this.save(db); this.emit({ kind: 'directory' }); return clone(p);
  }
  async removePlatform(id) {
    const db = this.db; const me = this.me(db);
    const p = db.platforms.find((x) => x.id === id); if (!p) throw new Error('Platform not found.');
    if (!this.canManagePlatforms(me, p.department_id)) throw new Error("Only this department's manager or an admin can remove its platforms.");
    let result;
    if (db.tasks.some((t) => t.platform_id === id)) { p.archived = true; result = 'archived'; }
    else { db.platforms = db.platforms.filter((x) => x.id !== id); result = 'deleted'; }
    this.save(db); this.emit({ kind: 'directory' }); return result;
  }
  checkPlatform(db, platformId, assigneeId, isNewChoice) {
    if (!platformId) return;
    const p = db.platforms.find((x) => x.id === platformId);
    if (!p) throw new Error('That platform no longer exists.');
    if (p.archived && isNewChoice) throw new Error(`The platform "${p.name}" was removed. Choose another one.`);
    const a = db.profiles.find((x) => x.id === assigneeId);
    if (!a || a.department_id !== p.department_id) throw new Error(`The platform "${p.name}" belongs to another department than the assignee.`);
  }
  async deleteTeam(id) {
    const db = this.db; this.requireAdmin(db);
    db.teams = db.teams.filter((t) => t.id !== id);
    db.profiles.forEach((p) => { if (p.team_id === id) p.team_id = null; });
    this.save(db); this.emit({ kind: 'directory' });
  }
  async listInvitations() {
    const db = this.db; const me = this.me(db);
    return clone(db.invitations.filter((i) => me.role === 'admin' || i.invited_by === me.id));
  }
  async createInvitation(inv) {
    const db = this.db; const me = this.me(db);
    const e = inv.email.trim().toLowerCase();
    if (me.role === 'member') throw new Error('Only admins and managers can add people.');
    if (me.role === 'manager' && (inv.role !== 'member' || inv.department_id !== me.department_id))
      throw new Error('Managers can add members to their own department only.');
    if (db.invitations.some((i) => i.email === e) || db.profiles.some((p) => p.email === e)) throw new Error('This email is already added.');
    const row = { ...inv, email: e, invited_by: me.id, created_at: now(), accepted_at: null };
    db.invitations.push(row); this.save(db); return row;
  }
  async activateMember(email, password, fullName) {
    const db = this.db; const me = this.me(db);
    const e = email.trim().toLowerCase();
    const inv = db.invitations.find((i) => i.email === e && !i.accepted_at);
    if (!inv || (me.role !== 'admin' && inv.invited_by !== me.id)) throw new Error('No pending invitation for this email.');
    if (db.profiles.some((p) => p.email === e)) throw new Error('An account with this email already exists.');
    if (password.length < 6) throw new Error('Password should be at least 6 characters.');
    db.profiles.push({ id: uid(), email: e, full_name: inv.full_name || fullName || e.split('@')[0], title: inv.title || '',
      role: inv.role, department_id: inv.department_id, team_id: inv.team_id, manager_id: inv.manager_id || null, active: true, created_at: now(), password, must_change_password: true });
    inv.accepted_at = now();
    this.save(db); this.emit({ kind: 'directory' });
    return { needsConfirmation: false };
  }
  async adminDeleteUser(userId, reassignTo = null) {
    const db = this.db; const me = this.me(db);
    if (me.role !== 'admin') throw new Error('Only an admin can delete users.');
    if (userId === me.id) throw new Error('You cannot delete your own account.');
    const t = db.profiles.find((p) => p.id === userId && !p.deleted_at); if (!t) throw new Error('User not found.');
    if (t.role === 'admin' && !db.profiles.some((p) => p.role === 'admin' && p.active && !p.deleted_at && p.id !== userId)) throw new Error('You cannot delete the last admin.');
    const open = db.tasks.filter((x) => x.assigned_to === userId && x.status !== 'completed');
    if (reassignTo) {
      const heir = db.profiles.find((p) => p.id === reassignTo && p.active && !p.deleted_at);
      if (!heir || heir.id === userId) throw new Error('Choose an active person to take over their open tasks.');
      open.forEach((x) => {
        x.assigned_to = heir.id;
        const pl = db.platforms.find((q) => q.id === x.platform_id);
        if (!pl || pl.department_id !== heir.department_id) x.platform_id = null;
        if (x.created_by !== heir.id) this.notify(db, heir.id, x, 'assigned', `${me.full_name} assigned you "${x.title}"`);
      });
    } else {
      const ids = new Set(open.map((x) => x.id));
      db.tasks = db.tasks.filter((x) => !ids.has(x.id));
    }
    db.todos = db.todos.filter((x) => x.user_id !== userId);
    db.notes = db.notes.filter((x) => x.user_id !== userId);
    db.notifications = db.notifications.filter((x) => x.user_id !== userId);
    db.invitations = db.invitations.filter((i) => i.email.toLowerCase() !== t.email.toLowerCase());
    db.profiles.forEach((p) => { if (p.manager_id === userId) p.manager_id = null; });
    Object.assign(t, { full_name: (t.full_name || t.email.split('@')[0]) + ' (deleted)', email: `deleted+${t.id}@deleted.invalid`, title: '', role: 'member',
      active: false, department_id: null, team_id: null, manager_id: null, deleted_at: now(), password: null });
    this.save(db); this.emit({ kind: 'directory' }); this.emit({ kind: 'task' });
    return open.length;
  }
  async adminResetPassword(userId, password) {
    const db = this.db; this.requireAdmin(db);
    if (password.length < 8) throw new Error('Use at least 8 characters.');
    const p = db.profiles.find((x) => x.id === userId);
    if (!p) throw new Error('Person not found.');
    p.password = password; p.must_change_password = p.id !== this.me(db).id; this.save(db);
  }
  async deleteInvitation(email) {
    const db = this.db; const me = this.me(db);
    db.invitations = db.invitations.filter((i) => !(i.email === email && (me.role === 'admin' || (i.invited_by === me.id && !i.accepted_at))));
    this.save(db);
  }

  // ---------- tasks ----------
  canSee(me, t, db = this.db) {
    return t.assigned_to === me.id || t.created_by === me.id || me.role === 'admin' || (t.attendees || []).includes(me.id)
      || (db.task_remarks || []).some((r) => r.task_id === t.id && r.tagged.includes(me.id))
      || (!!t.project_id && this.canSeeProject(db, me, t.project_id));
  }
  // ---------- projects (mirrors migrations/022_projects.sql) ----------
  canPlanProject(db, me, id) {
    const p = db.projects.find((x) => x.id === id);
    return !!p && (p.lead_id === me.id || p.created_by === me.id || me.role === 'admin');
  }
  canSeeProject(db, me, id) { return this.canPlanProject(db, me, id) || db.tasks.some((t) => t.project_id === id && t.assigned_to === me.id); }
  checkProject(db, p) {
    p.name = String(p.name || '').trim();
    if (!p.name || p.name.length > 120) throw new Error('Give the project a name (up to 120 characters).');
    if (!db.profiles.some((x) => x.id === p.lead_id && x.active)) throw new Error('Choose an active person to lead the project.');
    if (p.start_date && p.end_date && p.start_date > p.end_date) throw new Error('The project cannot end before it starts.');
  }
  // One level of sub-tasks, always inside the same project; no meetings and no repeats.
  checkProjectTask(db, t) {
    if (t.project_id) {
      if (t.task_type === 'meeting') throw new Error('A meeting cannot be part of a project.');
      t.repeat = null;
      if (t.start_date && t.due_date && t.start_date > t.due_date) t.start_date = t.due_date;
    }
    if (t.parent_id) {
      const par = db.tasks.find((x) => x.id === t.parent_id);
      if (!par || !par.project_id || par.project_id !== t.project_id || par.parent_id || par.id === t.id) throw new Error('A sub-task must belong to a task in the same project.');
      if (t.id && db.tasks.some((x) => x.parent_id === t.id)) throw new Error('A task that has sub-tasks cannot become a sub-task.');
    }
  }
  async listProjects() {
    const db = this.db; const me = this.me(db);
    return clone(db.projects.filter((p) => this.canSeeProject(db, me, p.id))).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  async createProject({ tasks = [], ...input }) {
    const db = this.db; const me = this.me(db);
    if (!['admin', 'manager'].includes(me.role)) throw new Error('Only managers and admins can add projects.');
    const p = { id: uid(), name: input.name, lead_id: input.lead_id || me.id, start_date: input.start_date || null, end_date: input.end_date || null,
      finished_at: null, created_by: me.id, created_at: now(), updated_at: now() };
    this.checkProject(db, p); db.projects.push(p);
    let n = 0;   // keeps the order the tasks were typed in
    const add = (x, parent_id) => {
      const t = { id: uid(), title: String(x.title || '').trim(), description: '', status: 'not_started', priority: 'medium', start_date: x.start_date || null, due_date: x.due_date || null, links: [],
        task_type: 'task', attendees: [], project_id: p.id, parent_id, assigned_to: x.assigned_to, created_by: me.id, created_at: new Date(Date.now() + n++).toISOString(), updated_at: now(), completed_at: null };
      if (!t.title) throw new Error('Give every task a title.');
      this.checkProjectTask(db, t); db.tasks.push(t);
      db.task_events.push({ id: uid(), task_id: t.id, changed_by: me.id, from_status: null, to_status: t.status, created_at: now() });
      return t.id;
    };
    tasks.forEach((t) => { const id = add(t, null); (t.subs || []).forEach((s) => add(s, id)); });
    const people = new Set([p.lead_id, ...db.tasks.filter((t) => t.project_id === p.id).map((t) => t.assigned_to)]); people.delete(me.id);
    const notes = [...people].map((u) => this.notify(db, u, { id: null }, 'assigned', `${me.full_name} ${u === p.lead_id ? 'asked you to lead' : 'added you to'} the project "${p.name}"`));
    this.save(db); this.emit({ kind: 'project' });
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return p.id;
  }
  async updateProject(id, patch) {
    const db = this.db; const me = this.me(db);
    const p = db.projects.find((x) => x.id === id);
    if (!p || !this.canPlanProject(db, me, id)) throw new Error('Only the person who leads this project can change it.');
    const { created_by, created_at, ...rest } = patch;
    Object.assign(p, rest, { updated_at: now() }); this.checkProject(db, p);
    this.save(db); this.emit({ kind: 'project' }); return clone(p);
  }
  async deleteProject(id) {
    const db = this.db; const me = this.me(db);
    const p = db.projects.find((x) => x.id === id);
    if (!p || (p.created_by !== me.id && me.role !== 'admin')) throw new Error('Only the person who added this project can delete it.');
    const gone = new Set(db.tasks.filter((t) => t.project_id === id).map((t) => t.id));
    db.projects = db.projects.filter((x) => x.id !== id);
    db.tasks = db.tasks.filter((t) => !gone.has(t.id));
    db.notifications = db.notifications.filter((n) => !gone.has(n.task_id));
    this.save(db); this.emit({ kind: 'project' });
  }
  async teamWorkload() { return null; }   // the app then counts the tasks it already has
  // Mirrors roll_missed_repeats() in migrations/023_missed_repeats.sql.
  rollMissed(db) {
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = iso(new Date());
    let moved = false;
    db.tasks.forEach((t) => {
      const days = t.repeat === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : t.repeat === 'weekdays' ? [1, 2, 3, 4, 5] : t.repeat === 'weekly' ? [...new Set((t.repeat_days || []).map(Number))] : [];
      if (days.length < 2 || t.status === 'completed' || t.repeat_spawned || !t.due_date || t.due_date >= today) return;
      const d = new Date(today + 'T00:00:00');
      while (!days.includes(d.getDay() || 7)) d.setDate(d.getDate() + 1);
      const shift = d - new Date(t.due_date + 'T00:00:00');
      t.due_date = iso(d); moved = true;
      (db.reminders || []).filter((r) => r.task_id === t.id && r.offset_minutes != null).forEach((r) => {
        r.remind_at = new Date(new Date(r.remind_at).getTime() + shift).toISOString();
        r.sent_at = r.remind_at > now() ? null : r.sent_at || now();
      });
    });
    if (moved) this.save(db);
  }
  async listTasks() {
    const db = this.db; const me = this.me(db);
    this.rollMissed(db);
    return clone(db.tasks.filter((t) => this.canSee(me, t, db))).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  notify(db, user_id, task, type, message) {
    db.notifications.unshift({ id: uid(), user_id, task_id: task.id, type, message, read: false, created_at: now() });
    return db.notifications[0];
  }
  // Meetings (mirrors migrations/017_meetings.sql): owned by the creator, attendees are other active people.
  canCreateMeeting(db, me) {
    const s = (db.app_settings || []).find((x) => x.key === 'meetings')?.value || {};
    if (s.enabled === false) return false;
    const who = s.who || 'everyone';
    return who === 'admins' ? me.role === 'admin' : who === 'managers' ? ['admin', 'manager'].includes(me.role) : true;
  }
  cleanAttendees(db, list, owner) {
    return [...new Set(list || [])].filter((id) => id !== owner && db.profiles.some((p) => p.id === id && p.active));
  }
  meetingWhen(t) {
    if (!t.due_date) return '';
    const d = new Date(t.due_date + 'T00:00:00').toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
    if (!t.due_time) return ` on ${d}`;
    const [h, m] = t.due_time.split(':').map(Number);
    return ` on ${d} at ${String(h % 12 || 12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
  async createTask(input) {
    const db = this.db; const me = this.me(db);
    if (input.task_type === 'meeting') {
      if (!this.canCreateMeeting(db, me)) throw new Error('Meetings are turned off for you. Ask an admin to enable them in Settings.');
      input = { ...input, assigned_to: me.id, attendees: this.cleanAttendees(db, input.attendees, me.id) };
    } else input = { ...input, task_type: 'task', attendees: [] };
    if (input.project_id) { if (!this.canPlanProject(db, me, input.project_id)) throw new Error('Only the person who leads this project can add tasks to it.'); }
    else if (input.assigned_to !== me.id && !['admin', 'manager'].includes(me.role)) throw new Error('Members can only create tasks for themselves.');
    this.checkProjectTask(db, input);
    if (!input.title?.trim()) throw new Error('Give the task a title.');
    this.checkPlatform(db, input.platform_id, input.assigned_to, true);
    const t = { id: uid(), description: '', status: 'not_started', priority: 'medium', due_date: null, links: [], ...input,
      created_by: me.id, created_at: now(), updated_at: now(), completed_at: input.status === 'completed' ? now() : null };
    if (['in_progress', 'completed'].includes(t.status)) t.started_at = now();
    db.tasks.push(t);
    db.task_events.push({ id: uid(), task_id: t.id, changed_by: me.id, from_status: null, to_status: t.status, created_at: now() });
    const notes = [];
    if (t.assigned_to !== me.id) notes.push(this.notify(db, t.assigned_to, t, 'assigned', `${me.full_name} assigned you "${t.title}"`));
    if (t.task_type === 'meeting') t.attendees.forEach((u) => notes.push(this.notify(db, u, t, 'meeting', `${me.full_name} added you to the meeting "${t.title}"${this.meetingWhen(t)}`)));
    this.save(db);
    this.emit({ kind: 'task' });
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return clone(t);
  }
  // ---------- admin settings & bulk import (mirrors migrations/016_settings_and_import.sql) ----------
  async listSettings() { return clone(this.db.app_settings || []); }
  async getBranding() { return clone((this.db.app_settings || []).find((s) => s.key === 'branding')?.value || {}); }
  async saveSetting(key, value) {
    const db = this.db; this.requireAdmin(db);
    if (key === 'branding' && String(value?.name || '').length > 40) throw new Error('App name can be at most 40 characters');
    db.app_settings = (db.app_settings || []).filter((s) => s.key !== key);
    const s = { key, value, updated_by: this.me(db).id, updated_at: now() };
    db.app_settings.push(s); this.save(db); this.emit({ kind: 'directory' }); return clone(s);
  }
  canBulkImport(db, me) {
    const s = (db.app_settings || []).find((x) => x.key === 'bulk_import')?.value || {};
    if (s.enabled === false) return false;
    const who = s.who || 'managers';
    return who === 'everyone' || (who === 'admins' ? me.role === 'admin' : ['admin', 'manager'].includes(me.role));
  }
  async importTasks(rows) {
    const db = this.db; const me = this.me(db);
    if (!this.canBulkImport(db, me)) throw new Error('Bulk import is turned off for you. Ask an admin to enable it in Settings.');
    if (!Array.isArray(rows) || !rows.length) throw new Error('Nothing to import.');
    if (rows.length > 500) throw new Error('Import up to 500 rows at a time.');
    const at = (d, h) => new Date(`${d}T${String(h).padStart(2, '0')}:00:00Z`).toISOString();
    const made = []; let plats = 0;
    rows.forEach((r, i) => {
      const title = String(r.title || '').trim().slice(0, 200);
      if (!title) throw new Error(`Row ${i + 1}: the task name is empty.`);
      const to = r.assigned_to || me.id;
      const a = db.profiles.find((p) => p.id === to && p.active);
      if (!a) throw new Error(`Row ${i + 1}: that person is not active.`);
      if (to !== me.id && !['admin', 'manager'].includes(me.role)) throw new Error('Team members can only import tasks for themselves.');
      let platform_id = r.platform_id || null;
      const pname = String(r.platform_name || '').trim().slice(0, 60);
      if (!platform_id && pname && a.department_id) {
        let p = db.platforms.find((x) => x.department_id === a.department_id && x.name.toLowerCase() === pname.toLowerCase());
        if (p?.archived) { if (!this.canManagePlatforms(me, a.department_id)) throw new Error(`Row ${i + 1}: the platform "${pname}" was removed.`); p.archived = false; }
        if (!p) {
          if (!this.canManagePlatforms(me, a.department_id)) throw new Error(`Row ${i + 1}: only the department manager or an admin can add the platform "${pname}".`);
          p = { id: uid(), department_id: a.department_id, name: pname, archived: false, created_by: me.id, created_at: now() };
          db.platforms.push(p); plats++;
        }
        platform_id = p.id;
      }
      this.checkPlatform(db, platform_id, to, true);
      const status = r.status || 'not_started';
      const n = now();
      let done = status === 'completed' ? at(r.due_date || r.start_date || n.slice(0, 10), 12) : null;
      if (done && done > n) done = n;
      let created = r.start_date ? at(r.start_date, 10) : (done || n);
      if (created > n) created = n;
      if (done && created > done) created = done;
      const t = { id: uid(), title, description: String(r.description || '').slice(0, 5000), status, priority: r.priority || 'medium',
        start_date: r.start_date || null, due_date: r.due_date || null, links: [], platform_id, created_by: me.id, assigned_to: to,
        created_at: created, updated_at: n, completed_at: done, imported: true,
        started_at: ['in_progress', 'completed'].includes(status) ? (r.start_date ? at(r.start_date, 10) : created) : null };
      db.tasks.push(t);
      db.task_events.push({ id: uid(), task_id: t.id, changed_by: me.id, from_status: null, to_status: status, created_at: done || created });
      const remark = String(r.remark || '').trim();
      if (remark) db.task_remarks.push({ id: uid(), task_id: t.id, author_id: me.id, body: remark.slice(0, 2000), kind: 'note', reason: null, tagged: [], created_at: n, resolved_at: null, resolved_by: null });
      made.push(t);
    });
    const counts = {};
    made.filter((t) => t.assigned_to !== me.id).forEach((t) => { counts[t.assigned_to] = (counts[t.assigned_to] || 0) + 1; });
    const notes = Object.entries(counts).map(([u, c]) => {
      db.notifications.unshift({ id: uid(), user_id: u, task_id: null, type: 'assigned', message: `${me.full_name} imported ${c} task${c === 1 ? '' : 's'} for you`, read: false, created_at: now() });
      return db.notifications[0];
    });
    this.save(db);
    this.emit({ kind: plats ? 'directory' : 'task' });
    notes.forEach((x) => this.emit({ kind: 'notification', record: x }));
    return { created: made.length, platforms_created: plats, ids: made.map((t) => t.id) };
  }
  async updateTask(id, patch) {
    const db = this.db; const me = this.me(db);
    const t = db.tasks.find((x) => x.id === id);
    const plans = !!t?.project_id && this.canPlanProject(db, me, t.project_id);
    if (!t || !(t.assigned_to === me.id || t.created_by === me.id || me.role === 'admin' || plans)) throw new Error('You can only add remarks to this task.');
    if ('project_id' in patch && (patch.project_id || null) !== (t.project_id || null)
      && (!(plans || (!t.project_id && (t.created_by === me.id || me.role === 'admin'))) || (patch.project_id && !this.canPlanProject(db, me, patch.project_id))))
      throw new Error('Only the person who leads this project can move tasks in or out of it.');
    if ('parent_id' in patch && (patch.parent_id || null) !== (t.parent_id || null) && !plans) throw new Error('Only the person who leads this project can change its plan.');
    if (me.id !== t.created_by && me.role !== 'admin' && !plans) {
      if (t.task_type === 'meeting') throw new Error('Only the person who created this meeting can change it. You can add remarks.');
      for (const k of Object.keys(patch))
        if (k !== 'status' && JSON.stringify(patch[k]) !== JSON.stringify(t[k]))
          throw new Error('This task was assigned to you. You can only update its status.');
    }
    if ('assigned_to' in patch && patch.assigned_to !== t.assigned_to && patch.assigned_to !== me.id && !['admin', 'manager'].includes(me.role) && !plans)
      throw new Error('Only managers can assign tasks to other people.');
    const old = { ...t };
    const { created_by, created_at, ...rest } = patch;
    const nextType = rest.task_type || t.task_type || 'task';
    if (nextType === 'meeting' && t.task_type !== 'meeting' && !this.canCreateMeeting(db, me)) throw new Error('Meetings are turned off for you. Ask an admin to enable them in Settings.');
    if (nextType === 'meeting') { rest.assigned_to = t.created_by; rest.attendees = this.cleanAttendees(db, 'attendees' in rest ? rest.attendees : t.attendees, t.created_by); }
    else if ('task_type' in rest) rest.attendees = [];
    const nextPlat = 'platform_id' in rest ? rest.platform_id : t.platform_id;
    const nextAssignee = 'assigned_to' in rest ? rest.assigned_to : t.assigned_to;
    if ((nextPlat || null) !== (t.platform_id || null) || nextAssignee !== t.assigned_to)
      this.checkPlatform(db, nextPlat, nextAssignee, (nextPlat || null) !== (t.platform_id || null));
    if (t.project_id || rest.project_id) { const next = { ...t, ...rest }; this.checkProjectTask(db, next); Object.assign(rest, { repeat: next.repeat, start_date: next.start_date }); }
    Object.assign(t, rest, { updated_at: now() });
    if (t.status === 'completed' && old.status !== 'completed') t.completed_at = now();
    if (t.status !== 'completed') t.completed_at = null;
    if (!t.started_at && t.status !== old.status && ['in_progress', 'completed'].includes(t.status)) t.started_at = now();
    if (t.status !== old.status) db.task_events.push({ id: uid(), task_id: t.id, changed_by: me.id, from_status: old.status, to_status: t.status, created_at: now() });
    const notes = [];
    if (t.status !== old.status && me.id !== t.created_by) {
      const again = old.status === 'on_hold' ? ' again (resumed from on hold)' : old.status === 'completed' ? ' again (reopened)' : '';
      const msg = { completed: `completed "${t.title}"`, on_hold: `put "${t.title}" on hold`,
        in_progress: `started working on "${t.title}"${again}`, not_started: `moved "${t.title}" back to not started` }[t.status];
      notes.push(this.notify(db, t.created_by, t, t.status, `${me.full_name} ${msg}`));
    }
    if (t.status !== old.status && me.id === t.created_by && t.assigned_to !== t.created_by) {
      const lbl = { completed: 'Completed', on_hold: 'On hold', in_progress: 'In progress', not_started: 'Not started' }[t.status];
      notes.push(this.notify(db, t.assigned_to, t, t.status, `${me.full_name} changed "${t.title}" to ${lbl}`));
    }
    if (t.assigned_to !== old.assigned_to && t.assigned_to !== t.created_by)
      notes.push(this.notify(db, t.assigned_to, t, 'assigned', `${me.full_name} assigned you "${t.title}"`));
    if (t.task_type === 'meeting') {
      const was = old.task_type === 'meeting' ? (old.attendees || []) : [];
      t.attendees.filter((u) => !was.includes(u)).forEach((u) => notes.push(this.notify(db, u, t, 'meeting', `${me.full_name} added you to the meeting "${t.title}"${this.meetingWhen(t)}`)));
      const stay = t.attendees.filter((u) => was.includes(u));
      if (old.task_type === 'meeting' && t.status === 'completed' && old.status !== 'completed')
        t.attendees.forEach((u) => notes.push(this.notify(db, u, t, 'completed', `${me.full_name} marked the meeting "${t.title}" as done`)));
      else if (old.task_type === 'meeting' && (t.due_date !== old.due_date || (t.due_time || null) !== (old.due_time || null)))
        stay.forEach((u) => notes.push(this.notify(db, u, t, 'meeting', `${me.full_name} moved the meeting "${t.title}"${t.due_date ? ' to' + this.meetingWhen(t).slice(3) : ' (no date now)'}`)));
    }
    if (t.repeat && t.status === 'completed' && old.status !== 'completed' && !t.repeat_spawned) this.spawnNext(db, t);
    this.save(db);
    this.emit({ kind: 'task' });
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return clone(t);
  }
  // Mirrors spawn_next_occurrence() in migrations/015_lists_and_repeat.sql.
  spawnNext(db, t) {
    const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const today = iso(new Date());
    const base = t.due_date || today;
    const d = new Date(base + 'T00:00:00');
    do {
      if (t.repeat === 'daily') d.setDate(d.getDate() + 1);
      else if (t.repeat === 'weekdays') d.setDate(d.getDate() + ({ 5: 3, 6: 2 }[d.getDay()] || 1));
      else if (t.repeat === 'weekly' && t.repeat_days && t.repeat_days.length) {
        do d.setDate(d.getDate() + 1); while (!t.repeat_days.map(Number).includes(d.getDay() || 7));
      } else if (t.repeat === 'weekly') d.setDate(d.getDate() + 7);
      else d.setMonth(d.getMonth() + 1);
    } while (iso(d) <= today);
    const n = { ...clone(t), id: uid(), status: 'not_started', due_date: t.due_date ? iso(d) : null, created_at: now(), updated_at: now(),
      completed_at: null, started_at: null, repeat_parent: t.repeat_parent || t.id, repeat_spawned: false };
    db.tasks.unshift(n);
    t.repeat_spawned = true;
    const shift = t.due_date ? (new Date(iso(d) + 'T00:00:00') - new Date(base + 'T00:00:00')) : 0;
    (db.reminders || []).filter((r) => r.task_id === t.id && r.offset_minutes != null).forEach((r) =>
      db.reminders.push({ ...r, id: uid(), task_id: n.id, sent_at: null, remind_at: new Date(new Date(r.remind_at).getTime() + shift).toISOString(), created_at: now() }));
  }
  async deleteTask(id) {
    const db = this.db; const me = this.me(db);
    const t = db.tasks.find((x) => x.id === id);
    if (!t || (t.created_by !== me.id && me.role !== 'admin' && !(t.project_id && this.canPlanProject(db, me, t.project_id)))) throw new Error('Only the person who created this task can delete it.');
    db.tasks = db.tasks.filter((x) => x.id !== id);
    db.tasks.forEach((x) => { if (x.parent_id === id) x.parent_id = null; });
    db.notifications = db.notifications.filter((n) => n.task_id !== id);
    this.save(db); this.emit({ kind: 'task' });
  }

  async listTaskEvents(taskId) {
    const db = this.db; const me = this.me(db);
    const t = db.tasks.find((x) => x.id === taskId);
    if (!t || !this.canSee(me, t)) return [];
    return clone(db.task_events.filter((e) => e.task_id === taskId)).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  // ---------- remarks (mirrors migrations/003_task_remarks.sql) ----------
  async listRemarks() {
    const db = this.db; const me = this.me(db);
    const visible = new Set(db.tasks.filter((t) => this.canSee(me, t, db)).map((t) => t.id));
    return clone(db.task_remarks.filter((r) => visible.has(r.task_id))).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }
  async addRemark(input) {
    const db = this.db; const me = this.me(db);
    const t = db.tasks.find((x) => x.id === input.task_id);
    if (!t || !this.canSee(me, t, db)) throw new Error('Task not found.');
    const body = (input.body || '').trim();
    if (!body) throw new Error('Write a remark first.');
    const kind = input.kind === 'blocker' ? 'blocker' : 'note';
    const tagged = [...new Set(input.tagged || [])].filter((id) => id !== me.id && db.profiles.some((p) => p.id === id && p.active));
    const r = { id: input.id || uid(), task_id: t.id, author_id: me.id, body, kind, reason: kind === 'blocker' ? (input.reason || 'other') : null,
      tagged, created_at: now(), resolved_at: null, resolved_by: null };
    db.task_remarks.push(r);
    const why = { issue: 'an issue', delay: 'a delay', dependency: 'a dependency' }[r.reason] || 'a blocker';
    const notes = tagged.map((u) => this.notify(db, u, t, 'tagged', `${me.full_name} tagged you on "${t.title}"${kind === 'blocker' ? ` (blocked by ${why})` : ''}`));
    [...new Set([t.created_by, t.assigned_to, ...(t.attendees || [])])].filter((u) => u !== me.id && !tagged.includes(u)).forEach((u) =>
      notes.push(this.notify(db, u, t, kind === 'blocker' ? 'blocked' : 'remark',
        kind === 'blocker' ? `${me.full_name} flagged "${t.title}" as blocked by ${why}` : `${me.full_name} added a remark on "${t.title}"`)));
    this.save(db);
    this.emit({ kind: 'task' });
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return clone(r);
  }
  async resolveRemark(id, resolved = true) {
    const db = this.db; const me = this.me(db);
    const r = db.task_remarks.find((x) => x.id === id);
    const t = r && db.tasks.find((x) => x.id === r.task_id);
    if (!r || !t || !this.canSee(me, t, db)) throw new Error('Remark not found.');
    const was = !!r.resolved_at;
    r.resolved_at = resolved ? now() : null; r.resolved_by = resolved ? me.id : null;
    const notes = [];
    if (resolved && !was) [...new Set([r.author_id, t.created_by, t.assigned_to])].filter((u) => u !== me.id)
      .forEach((u) => notes.push(this.notify(db, u, t, 'resolved', `${me.full_name} resolved a blocker on "${t.title}"`)));
    this.save(db); this.emit({ kind: 'task' });
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return clone(r);
  }
  async deleteRemark(id) {
    const db = this.db; const me = this.me(db);
    const r = db.task_remarks.find((x) => x.id === id);
    if (!r || (r.author_id !== me.id && me.role !== 'admin')) throw new Error('Only the author can delete this remark.');
    db.task_remarks = db.task_remarks.filter((x) => x.id !== id);
    this.save(db); this.emit({ kind: 'task' });
  }

  // ---------- notifications ----------
  async listNotifications() {
    const db = this.db; const me = this.me(db);
    return clone(db.notifications.filter((n) => n.user_id === me.id).slice(0, 50));
  }
  async deleteNotifications(ids) {
    const db = this.db; const me = this.me(db);
    db.notifications = db.notifications.filter((n) => !(n.user_id === me.id && ids.includes(n.id))); this.save(db);
  }
  async markNotificationsRead(ids) {
    const db = this.db; const me = this.me(db);
    db.notifications.forEach((n) => { if (n.user_id === me.id && ids.includes(n.id)) n.read = true; });
    this.save(db);
  }

  // ---------- personal to-do & notes (mirrors migrations/007_todos_notes.sql) ----------
  async listTodos() { const me = this.me(this.db); return clone(this.db.todos.filter((t) => t.user_id === me.id)).sort((a, b) => a.position - b.position); }
  async listTodoLists() { const me = this.me(this.db); return clone(this.db.todo_lists.filter((l) => l.user_id === me.id)).sort((a, b) => a.position - b.position); }
  async addTodoList(name) {
    const db = this.db; const me = this.me(db);
    name = (name || '').trim().slice(0, 80); if (!name) throw new Error('Give the list a name.');
    const l = { id: uid(), user_id: me.id, name, position: Date.now() / 1000, created_at: now() };
    db.todo_lists.push(l); this.save(db); return clone(l);
  }
  async updateTodoList(id, patch) {
    const db = this.db; const me = this.me(db);
    const l = db.todo_lists.find((x) => x.id === id && x.user_id === me.id); if (!l) throw new Error('Not found');
    Object.assign(l, patch, { user_id: me.id }); this.save(db); return clone(l);
  }
  async getDefaultListName() { const me = this.me(this.db); return (this.db.todo_default_names || {})[me.id] || ''; }
  async setDefaultListName(name) {
    const db = this.db; const me = this.me(db); name = (name || '').trim().slice(0, 80);
    db.todo_default_names ||= {}; if (name) db.todo_default_names[me.id] = name; else delete db.todo_default_names[me.id];
    this.save(db); return name;
  }
  async deleteTodoList(id) {
    const db = this.db; const me = this.me(db);
    db.todo_lists = db.todo_lists.filter((x) => !(x.id === id && x.user_id === me.id));
    db.todos = db.todos.filter((x) => !(x.list_id === id && x.user_id === me.id)); this.save(db);
  }
  async addTodo(title, position, task_id = null, list_id = null, id = uid()) {
    const db = this.db; const me = this.me(db);
    title = (title || '').trim(); if (!title) throw new Error('Write something first.');
    const t = { id, user_id: me.id, title: title.slice(0, 300), done: false, pending: false, pending_note: '', pending_at: null, task_id, list_id, position: position ?? Date.now() / 1000, created_at: now(), done_at: null };
    db.todos.push(t); this.save(db); return clone(t);
  }
  async updateTodo(id, patch) {
    const db = this.db; const me = this.me(db);
    const t = db.todos.find((x) => x.id === id && x.user_id === me.id); if (!t) throw new Error('Not found');
    const was = t.done;
    Object.assign(t, patch, { user_id: me.id });
    if (t.done && !was) t.done_at = now(); if (!t.done) t.done_at = null;
    this.save(db); return clone(t);
  }
  async deleteTodo(id) { const db = this.db; const me = this.me(db); db.todos = db.todos.filter((x) => !(x.id === id && x.user_id === me.id)); this.save(db); }
  async clearDoneTodos() { const db = this.db; const me = this.me(db); db.todos = db.todos.filter((x) => !(x.user_id === me.id && x.done)); this.save(db); }
  async listNotes() { const me = this.me(this.db); return clone(this.db.notes.filter((n) => n.user_id === me.id)).sort((a, b) => b.updated_at.localeCompare(a.updated_at)); }
  async addNote(n = {}) {
    const db = this.db; const me = this.me(db);
    const note = { id: uid(), user_id: me.id, title: n.title || '', body: n.body || '', pinned: false, created_at: now(), updated_at: now() };
    db.notes.push(note); this.save(db); return clone(note);
  }
  async updateNote(id, patch) {
    const db = this.db; const me = this.me(db);
    const n = db.notes.find((x) => x.id === id && x.user_id === me.id); if (!n) throw new Error('Not found');
    Object.assign(n, patch, { user_id: me.id, updated_at: now() }); this.save(db); return clone(n);
  }
  async deleteNote(id) { const db = this.db; const me = this.me(db); db.notes = db.notes.filter((x) => !(x.id === id && x.user_id === me.id)); this.save(db); }

  // ---------- reminders (mirrors migrations/009_reminders.sql) ----------
  async listReminders() {
    const me = this.me(this.db);
    return clone(this.db.reminders.filter((r) => r.user_id === me.id || r.created_by === me.id)).sort((a, b) => a.remind_at.localeCompare(b.remind_at));
  }
  checkReminder(db, me, r) {
    const t = db.tasks.find((x) => x.id === r.task_id);
    if (!t || !this.canSee(me, t, db)) throw new Error('Task not found.');
    if (r.user_id !== me.id && !(t.created_by === me.id && r.user_id === t.assigned_to) && me.role !== 'admin')
      throw new Error('You can only set reminders for yourself, or for the person you assigned the task to.');
  }
  async addReminder(input) {
    const db = this.db; const me = this.me(db);
    const r = { id: uid(), user_id: me.id, offset_minutes: null, ...input, created_by: me.id, sent_at: null, created_at: now() };
    this.checkReminder(db, me, r);
    db.reminders.push(r); this.save(db); return clone(r);
  }
  async updateReminder(id, patch) {
    const db = this.db; const me = this.me(db);
    const r = db.reminders.find((x) => x.id === id && (x.user_id === me.id || x.created_by === me.id)); if (!r) throw new Error('Not found');
    if (patch.remind_at && patch.remind_at !== r.remind_at) r.sent_at = null;
    Object.assign(r, { remind_at: patch.remind_at ?? r.remind_at, offset_minutes: 'offset_minutes' in patch ? patch.offset_minutes : r.offset_minutes });
    this.save(db); return clone(r);
  }
  async deleteReminder(id) {
    const db = this.db; const me = this.me(db);
    db.reminders = db.reminders.filter((x) => !(x.id === id && (x.user_id === me.id || x.created_by === me.id))); this.save(db);
  }
  async fireMyReminders() {
    const db = this.db; const me = this.me(db);
    const due = db.reminders.filter((r) => r.user_id === me.id && !r.sent_at && r.remind_at <= now());
    const words = { 0: 'is due now', 5: 'is due in 5 minutes', 15: 'is due in 15 minutes', 30: 'is due in 30 minutes', 60: 'is due in 1 hour', 120: 'is due in 2 hours', 1440: 'is due tomorrow at this time' };
    const notes = [];
    due.forEach((r) => {
      r.sent_at = now();
      const t = db.tasks.find((x) => x.id === r.task_id);
      if (!t || t.status === 'completed') return;
      notes.push(this.notify(db, me.id, t, 'reminder', `"${t.title}" ${r.offset_minutes == null ? '· reminder' : words[r.offset_minutes] || 'is coming up'}`));
    });
    if (due.length) this.save(db);
    notes.forEach((n) => this.emit({ kind: 'notification', record: n }));
    return notes.length;
  }

  // ---------- KPI (mirrors kpi_stats() in schema.sql) ----------
  async kpiPlatforms(scope, target = null) { return (await this.kpiStats(scope, target, { byPlatform: true })).flat(); }
  async kpiStats(scope, target = null, opts = {}) {
    const db = this.db; const me = this.me(db);
    // Mirrors can_view_kpi() in migrations/012_kpi_visibility.sql.
    const mayView = (p) => p.id === me.id || me.role === 'admin' || (me.role === 'manager' && p.role === 'member' && (
      p.manager_id === me.id || (!p.manager_id && me.department_id && p.department_id === me.department_id && (!me.team_id || p.team_id === me.team_id))));
    const people = db.profiles.filter((p) => p.active && (
      (scope === 'me' && p.id === me.id) ||
      (scope === 'department' && ['admin', 'manager'].includes(me.role) && mayView(p)) ||
      (scope === 'user' && p.id === target && mayView(p))));
    const today = new Date().toISOString().slice(0, 10);
    const weekStart = (() => { const d = new Date(); const day = (d.getDay() + 6) % 7; d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - day); return d; })();
    return people.map((p) => {
      const ts = db.tasks.filter((t) => t.assigned_to === p.id && !db.tasks.some((x) => x.parent_id === t.id));
      if (opts.byPlatform) {
        const groups = new Map();
        ts.forEach((t) => { const k = t.platform_id || null; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(t); });
        return [...groups.entries()].map(([platform_id, g]) => ({
          user_id: p.id, platform_id, total: g.length,
          completed: g.filter((t) => t.status === 'completed').length,
          open: g.filter((t) => t.status !== 'completed').length,
          overdue_open: g.filter((t) => t.status !== 'completed' && t.due_date && t.due_date < today).length,
          completed_on_time: g.filter((t) => t.status === 'completed' && (!t.due_date || t.completed_at.slice(0, 10) <= t.due_date)).length,
          completed_late: g.filter((t) => t.status === 'completed' && t.due_date && t.completed_at.slice(0, 10) > t.due_date).length,
        }));
      }
      const done = ts.filter((t) => t.status === 'completed');
      const hrs = done.map((t) => (new Date(t.completed_at) - new Date(t.created_at)) / 3600e3);
      const weekly = [];
      for (let w = 7; w >= 0; w--) {
        const from = new Date(weekStart); from.setDate(from.getDate() - 7 * w);
        const to = new Date(from); to.setDate(to.getDate() + 7);
        weekly.push(done.filter((t) => new Date(t.completed_at) >= from && new Date(t.completed_at) < to).length);
      }
      return {
        user_id: p.id, total: ts.length, completed: done.length,
        in_progress: ts.filter((t) => t.status === 'in_progress').length,
        on_hold: ts.filter((t) => t.status === 'on_hold').length,
        not_started: ts.filter((t) => t.status === 'not_started').length,
        overdue_open: ts.filter((t) => t.status !== 'completed' && t.due_date && t.due_date < today).length,
        completed_on_time: done.filter((t) => !t.due_date || t.completed_at.slice(0, 10) <= t.due_date).length,
        completed_late: done.filter((t) => t.due_date && t.completed_at.slice(0, 10) > t.due_date).length,
        avg_completion_hours: hrs.length ? Math.round((hrs.reduce((a, b) => a + b, 0) / hrs.length) * 10) / 10 : null,
        high_priority_completed: done.filter((t) => ['high', 'urgent'].includes(t.priority)).length,
        weekly,
      };
    });
  }

  // ---------- realtime ----------
  subscribe(userId, cb) {
    const fn = (msg) => {
      if (msg.kind === 'notification' && msg.record.user_id !== userId) return;
      cb(msg);
    };
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
}
