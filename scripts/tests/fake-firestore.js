// Firestore en mémoire, limité à ce qu'utilisent send-mails.js et daily-digest.js (tests uniquement).
const SENTINEL = Symbol("fv");

export class Timestamp {
  constructor(ms) { this.ms = ms; }
  static fromMillis(ms) { return new Timestamp(ms); }
  static fromDate(d) { return new Timestamp(d.getTime()); }
  toMillis() { return this.ms; }
}

export const FieldValue = {
  serverTimestamp: () => ({ [SENTINEL]: "ts" }),
  delete: () => ({ [SENTINEL]: "delete" }),
  arrayUnion: (...v) => ({ [SENTINEL]: "union", v })
};

// Copie profonde qui conserve les Timestamp (structuredClone perdrait la classe)
const clone = (o) => {
  if (o instanceof Timestamp) return o;
  if (Array.isArray(o)) return o.map(clone);
  if (o && typeof o === "object") return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, clone(v)]));
  return o;
};

function applyUpdate(data, patch, merge = true) {
  const out = merge ? clone(data || {}) : {};
  for (const [path, val] of Object.entries(patch)) {
    const keys = path.split(".");
    let cur = out;
    for (const k of keys.slice(0, -1)) cur = cur[k] = cur[k] && typeof cur[k] === "object" ? cur[k] : {};
    const last = keys.at(-1);
    const kind = val && typeof val === "object" ? val[SENTINEL] : undefined;
    if (kind === "delete") delete cur[last];
    else if (kind === "ts") cur[last] = new Timestamp(Date.now());
    else if (kind === "union") cur[last] = [...new Set([...(cur[last] || []), ...val.v])];
    else cur[last] = val instanceof Timestamp ? val : (val && typeof val === "object" ? clone(val) : val);
  }
  return out;
}

export function createFakeDb(initial = {}) {
  const store = new Map(); // "col/id" -> data
  for (const [col, docs] of Object.entries(initial)) for (const [id, d] of Object.entries(docs)) store.set(`${col}/${id}`, d);
  const writes = [];
  let failNextUpdateOn = null;

  const docRef = (col, id) => {
    const key = `${col}/${id}`;
    const ref = {
      id, key,
      async get() { const d = store.get(key); return { id, ref, exists: d !== undefined, data: () => (d === undefined ? undefined : clone(d)) }; },
      async update(patch) {
        if (!store.has(key)) throw new Error("NOT_FOUND");
        if (failNextUpdateOn && failNextUpdateOn(key, patch)) { failNextUpdateOn = null; throw new Error("Firestore indisponible (simulé)"); }
        store.set(key, applyUpdate(store.get(key), patch)); writes.push({ key, patch });
      },
      async set(data, opts = {}) { store.set(key, applyUpdate(opts.merge ? store.get(key) : {}, data)); writes.push({ key, data }); }
    };
    return ref;
  };

  const query = (col, filters) => ({
    where: (f, op, v) => query(col, [...filters, [f, op, v]]),
    async get() {
      const docs = [];
      for (const [key, d] of store) {
        if (!key.startsWith(col + "/")) continue;
        const ok = filters.every(([f, op, v]) => {
          const x = d[f];
          if (op === "in") return v.includes(x);
          if (op === "==") return x === v;
          if (op === ">=") return x != null && (x.toMillis ? x.toMillis() : x) >= (v.toMillis ? v.toMillis() : v);
          throw new Error(`opérateur non simulé : ${op}`);
        });
        if (ok) { const id = key.slice(col.length + 1); docs.push({ id, ref: docRef(col, id), data: () => clone(d) }); }
      }
      return { docs, size: docs.length, empty: !docs.length };
    }
  });

  const db = {
    collection: (col) => ({ doc: (id) => docRef(col, id), ...query(col, []) }),
    async runTransaction(fn) {
      const pending = [];
      const tx = {
        get: (ref) => ref.get(),
        update: (ref, patch) => pending.push(() => ref.update(patch)),
        set: (ref, data, opts) => pending.push(() => ref.set(data, opts))
      };
      const r = await fn(tx);
      for (const p of pending) await p();
      return r;
    },
    batch() {
      const ops = [];
      return { update: (ref, patch) => ops.push(() => ref.update(patch)), commit: async () => { for (const o of ops) await o(); } };
    },
    // outils de test
    _store: store,
    _writes: writes,
    _failNextUpdate(pred) { failNextUpdateOn = pred; },
    _doc: (col, id) => clone(store.get(`${col}/${id}`))
  };
  return db;
}
