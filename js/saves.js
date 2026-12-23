// Saves that don't make anyone wait. A change shows on screen straight away and
// is sent to the database in the background. If the database refuses it, the
// change is taken back and the caller gets the error.
//
// Changes to the same row are sent one after the other, so a task that was just
// created can be edited, commented on or deleted before its own save is done.

const KEEP_MS = 30e3;
const now = () => performance.now();

// A row's id is chosen here, so it can be used before the database answers.
export const newId = () => crypto.randomUUID ? crypto.randomUUID()
  : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (+c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> +c / 4).toString(16));

export function createSaves(state) {
  let ops = [];                // { table, id, type: 'add' | 'patch' | 'remove', ended }
  const last = new Map();      // row id → its latest save
  const lost = new Set();      // rows that could not be added
  const find = (table, id) => state[table].find((x) => x.id === id);
  // Someone already hears about the row that failed, so what was waiting for it stays quiet.
  const quiet = () => Object.assign(new Error('That item was not saved.'), { quiet: true });

  // Sends one change once everything it depends on (itself and `after`) is through.
  function send(op, run, undo, after) {
    ops = ops.filter((o) => !o.ended || now() - o.ended < KEEP_MS);
    ops.push(op);
    // Always at least one tick later, so the caller has finished changing the screen.
    const waitFor = [op.id, after].filter((id) => id && last.has(id)).map((id) => last.get(id).catch(() => {}));
    const job = (async () => {
      await Promise.all(waitFor);
      try {
        if (lost.has(op.id) || lost.has(after)) throw quiet();
        const row = await run();
        op.ended = now();
        // A newer change to this row is still on its way: its answer will hold both.
        const cur = find(op.table, op.id);
        if (row && cur && last.get(op.id) === job) Object.assign(cur, row);
        return cur || row;
      } catch (e) {
        ops = ops.filter((o) => o !== op);
        undo();
        throw e;
      } finally {
        if (last.get(op.id) === job) last.delete(op.id);
      }
    })();
    last.set(op.id, job);
    return job;
  }

  return {
    // Each returns a promise for the saved row; the screen data is changed before it returns.
    add(table, row, run, { top = false, after = null } = {}) {
      state[table] = top ? [row, ...state[table]] : [...state[table], row];
      return send({ table, id: row.id, type: 'add', row, top }, run, () => {
        lost.add(row.id);
        state[table] = state[table].filter((x) => x.id !== row.id);
      }, after);
    },
    patch(table, id, patch, run) {
      const cur = find(table, id), old = Object.fromEntries(Object.keys(patch).map((k) => [k, cur?.[k]]));
      if (cur) Object.assign(cur, patch);
      return send({ table, id, type: 'patch', patch, old }, run, () => {
        const row = find(table, id);
        Object.keys(old).forEach((k) => {
          // A newer change to the same field stays, and falls back to this older value if it fails too.
          const newer = ops.find((o) => o.id === id && o.type === 'patch' && !o.ended && k in o.patch);
          if (newer) newer.old[k] = old[k]; else if (row) row[k] = old[k];
        });
      });
    },
    remove(table, id, run) {
      const row = find(table, id);
      state[table] = state[table].filter((x) => x.id !== id);
      return send({ table, id, type: 'remove' }, run, () => { if (row && !lost.has(id) && !find(table, id)) state[table] = [row, ...state[table]]; });
    },
    // Resolves when nothing is being saved for this row any more.
    async settled(id) {
      while (last.has(id)) await last.get(id).catch(() => {});
      if (lost.has(id)) throw quiet();
    },
    // A list that was asked for at `since` may miss changes made after that: put them back on top.
    merge(table, list, since) {
      for (const o of ops) {
        if (o.table !== table || (o.ended && o.ended < since)) continue;
        const cur = list.find((x) => x.id === o.id);
        if (o.type === 'remove') list = list.filter((x) => x.id !== o.id);
        else if (o.type === 'patch') { if (cur) Object.assign(cur, o.patch); }
        else if (!cur) { const row = find(table, o.id) || o.row; list = o.top ? [row, ...list] : [...list, row]; }
      }
      return list;
    },
    busy: () => ops.some((o) => !o.ended),
  };
}
