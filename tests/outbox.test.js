// The offline outbox (UPGRADE-PLAN.md § 3.1) — the contract that makes a replay safe:
//   • it only queues when the failure is a lost connection, never a database refusal;
//   • it only queues an idempotent ON CONFLICT upsert, never an UPDATE/DELETE;
//   • a replayed write is the same payload, and it leaves the queue only once it succeeds;
//   • the context bar shows a chip while something is waiting.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { ROOT } = require("./helpers");

const SRC = fs.readFileSync(path.join(ROOT, "assets/js/outbox.js"), "utf8");

/** A minimal browser-ish sandbox: localStorage, a window with events, a fake supabaseClient. */
function boot({ online = true, response = null } = {}) {
  const store = new Map();
  const listeners = {};
  const calls = [];
  const win = {
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    dispatchEvent: (ev) => { (listeners[ev.type] || []).forEach(fn => fn(ev)); },
  };
  const ctx = {
    window: win,
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    navigator: { onLine: online },
    CustomEvent: function (type, opts) { this.type = type; this.detail = opts && opts.detail; },
    UI: { ok: () => {}, bad: () => {}, toast: () => {} },
    console,
    setTimeout,
    document: undefined,
    supabaseClient: {
      from: (table) => ({
        upsert: async (payload, opts) => {
          calls.push({ table, payload, opts });
          return typeof response === "function" ? response(table, payload) : (response || { error: null });
        },
      }),
    },
  };
  ctx.window.document = undefined;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { ctx, Outbox: ctx.window.Outbox, calls, store, win };
}

test("the outbox is only loaded where it is used, and the reporting page queues on a network failure", () => {
  const reporting = fs.readFileSync(path.join(ROOT, "pages/reporting.html"), "utf8");
  assert.ok(/outbox\.js\?v=/.test(reporting), "reporting.html must load the outbox");
  assert.ok(/Outbox\.enqueue\(\{ table: "daily_reports", op: "upsert"/.test(reporting),
    "the daily report save must queue the same ON CONFLICT upsert");
  assert.ok(/onConflict: "campaign_id,team_no,campaign_day,is_catchup"/.test(reporting),
    "the queued write must carry the conflict target, or a replay would insert duplicates");
  assert.ok(/saved on this device/.test(reporting), "the user must be told the figures are kept, not lost");
});

test("a network failure is queued and a database refusal is not", () => {
  const { Outbox } = boot();
  assert.equal(Outbox.isNetworkError({ message: "Failed to fetch" }), true);
  assert.equal(Outbox.isNetworkError({ message: "TypeError: Load failed" }), true);
  assert.equal(Outbox.isNetworkError({ message: "new row violates row-level security policy" }), false);
  assert.equal(Outbox.isNetworkError({ message: "Missed Children Report: PENDING" }), false);
  assert.equal(Outbox.isNetworkError({ message: "duplicate key value violates unique constraint" }), false);
});

test("only an idempotent upsert can be queued", () => {
  const { Outbox } = boot();
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "campaign_id,team_no,campaign_day,is_catchup", payload: [{ team_no: 1 }] });
  assert.equal(Outbox.size(), 1);
  assert.throws(() => Outbox.enqueue({ table: "daily_reports", op: "update", payload: { team_no: 1 } }),
    /only queues idempotent upserts/i);
  // and the entry survives, so a refused enqueue cannot silently drop the first one
  assert.equal(Outbox.size(), 1);
});

test("flush replays the exact payload and empties the queue once it succeeds", async () => {
  const { Outbox, calls } = boot();
  const rows = [{ campaign_id: "c1", team_no: 2, campaign_day: 1, is_catchup: false, total_children: 120 }];
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "campaign_id,team_no,campaign_day,is_catchup", payload: rows, what: "Daily report" });
  const r = await Outbox.flush({ quiet: true });
  assert.equal(r.sent, 1);
  assert.equal(r.kept, 0);
  assert.equal(Outbox.size(), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].table, "daily_reports");
  assert.equal(JSON.stringify(calls[0].payload), JSON.stringify(rows),
    "the replayed write must be the write that failed");
  assert.equal(calls[0].opts.onConflict, "campaign_id,team_no,campaign_day,is_catchup");
});

test("a still-offline flush keeps the queue and does not call the database", async () => {
  const { Outbox, calls } = boot({ online: false });
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "x,y", payload: [{ a: 1 }] });
  const r = await Outbox.flush({ quiet: true });
  assert.equal(r.sent, 0);
  assert.equal(Outbox.size(), 1, "the queue must survive a flush while offline");
  assert.equal(calls.length, 0, "nothing may be sent while the browser says it is offline");
});

test("a write refused by the database is dropped after three tries instead of wedging the queue", async () => {
  const { Outbox } = boot({ response: { error: { message: "new row violates row-level security policy" } } });
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "x,y", payload: [{ a: 1 }], what: "Daily report" });
  await Outbox.flush({ quiet: true });
  assert.equal(Outbox.size(), 1, "first refusal: still queued, it may have been a blip");
  await Outbox.flush({ quiet: true });
  assert.equal(Outbox.size(), 1, "second refusal: still queued");
  const r = await Outbox.flush({ quiet: true });
  assert.equal(r.failed.length, 1);
  assert.equal(Outbox.size(), 0, "third refusal: dropped so one bad row cannot block every later save");
});

test("a network error in the middle of a flush stops the run and keeps the rest", async () => {
  // first entry succeeds, second hits a network error: the run stops so the remaining entries
  // stay queued in order rather than being tried and re-tried against a dead connection.
  let n = 0;
  const { Outbox, calls } = boot({ response: () => (++n === 1 ? { error: null } : { error: { message: "Failed to fetch" } }) });
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "x,y", payload: [{ a: 1 }] });
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "x,y", payload: [{ a: 2 }] });
  Outbox.enqueue({ table: "daily_reports", op: "upsert", onConflict: "x,y", payload: [{ a: 3 }] });
  const r = await Outbox.flush({ quiet: true });
  assert.equal(r.sent, 1);
  assert.equal(Outbox.size(), 2, "the two unsent entries must still be queued");
  assert.equal(calls.length, 2, "the third entry must not be attempted after a network failure");
});

test("the context bar mounts an outbox chip that only shows while something is waiting", () => {
  const ctx = fs.readFileSync(path.join(ROOT, "assets/js/context.js"), "utf8");
  assert.ok(/id="pdcOutbox"[^>]*hidden/.test(ctx), "the chip must start hidden");
  const ob = fs.readFileSync(path.join(ROOT, "assets/js/outbox.js"), "utf8");
  assert.ok(/getElementById\("pdcOutbox"\)/.test(ob), "the outbox must paint that chip");
  assert.ok(/waiting to send/.test(ob), "the chip must say how many changes are waiting");
});

test("the outbox module is a plain script with no dependencies (the repo ships zero npm deps)", () => {
  assert.ok(!/\bimport\s|\brequire\(/.test(SRC), "outbox.js must not use import/require");
  assert.ok(/window\.Outbox\s*=/.test(SRC), "it must expose window.Outbox");
  // it must parse as a classic script
  new vm.Script(SRC, { filename: "outbox.js" });
});
