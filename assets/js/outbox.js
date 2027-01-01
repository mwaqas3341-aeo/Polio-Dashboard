/* Offline outbox (UPGRADE-PLAN.md § 3.1).

   Until now the app said "Offline — changes may not save" and then lost the work. An AIC in
   the field loses a whole day's figures to one dropped connection.

   Deliberately narrow, because a replay queue that guesses is worse than none:

     - it only engages when a write FAILED and the failure looks like a network failure
       (navigator.onLine === false, or a fetch/TypeError message) — never on a database
       refusal such as an RLS violation or a trigger exception, which replaying would only
       repeat forever;
     - it only queues ops that are safe to replay: an INSERT … ON CONFLICT upsert, which is
       idempotent by construction. Nothing here queues a plain UPDATE or DELETE;
     - the payload is the exact row object the page was already sending, so a replayed write
       is byte-for-byte the write that failed.

   Storage is localStorage (same persistence as the campaign/day choice), so the queue
   survives a closed tab and is cleared as each entry succeeds. */
(function () {
  const KEY = "pdc.outbox.v1";
  const MAX = 200;
  const EVENT = "pdc:outbox";

  const read = () => {
    try { const v = JSON.parse(localStorage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  };
  const write = (list) => {
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* quota or private mode */ }
    emit();
  };
  const emit = () => {
    const n = read().length;
    try {
      window.dispatchEvent(new CustomEvent(EVENT, { detail: { size: n } }));
      const chip = document.getElementById("pdcOutbox");
      if (chip) {
        chip.hidden = n === 0;
        chip.textContent = n === 0 ? "" : `${n} change${n === 1 ? "" : "s"} waiting to send`;
        chip.title = n === 0 ? "" : "Saved on this device. They will be sent when the connection returns.";
      }
    } catch (e) { /* document may not exist (node tests) */ }
  };

  /** Is this failure a lost connection rather than a database decision? Only these are queued. */
  function isNetworkError(err) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
    const msg = String((err && (err.message || err.error_description)) || err || "");
    return /failed to fetch|networkerror|network error|fetch failed|load failed|err_internet_disconnected|err_network|timeout|aborted|offline/i.test(msg);
  }

  /** A short, human label for the chip/title: what is waiting. */
  function describe(entry) {
    const n = Array.isArray(entry.payload) ? entry.payload.length : 1;
    return `${entry.what || entry.table} (${n} row${n === 1 ? "" : "s"})`;
  }

  function enqueue(entry) {
    const list = read();
    const e = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      tries: 0,
      ...entry,
    };
    if (e.op !== "upsert") throw new Error("The outbox only queues idempotent upserts.");
    list.push(e);
    write(list.slice(-MAX));
    return e;
  }

  /** Replay everything, oldest first. Returns {sent, kept, failed}. */
  async function flush({ quiet = false } = {}) {
    if (typeof supabaseClient === "undefined") return { sent: 0, kept: read().length, failed: [] };
    const kept = [];
    const refused = [];           // kept failing for a database reason three times: dropped
    let sent = 0, stopped = false;
    for (const e of read()) {
      if (stopped) { kept.push(e); continue; }
      if (typeof navigator !== "undefined" && navigator.onLine === false) { stopped = true; kept.push(e); continue; }
      let err = null;
      try {
        const res = await supabaseClient.from(e.table).upsert(e.payload, e.onConflict ? { onConflict: e.onConflict } : undefined);
        err = res && res.error;
      } catch (x) { err = x; }
      if (!err) { sent++; continue; }                       // sent: the entry leaves the queue
      if (isNetworkError(err)) { stopped = true; kept.push(e); continue; }  // still offline: stop, keep the rest in order
      e.tries = (e.tries || 0) + 1;
      e.lastError = String(err.message || err);
      if (e.tries >= 3) refused.push(e); else kept.push(e);
    }
    write(kept);
    if (refused.length && !quiet && typeof UI !== "undefined" && UI.bad) {
      UI.bad("Some saved changes could not be sent:\n\n" + refused.map(e => `• ${describe(e)} — ${e.lastError || "refused"}`).join("\n"));
    }
    if (sent && !quiet && typeof UI !== "undefined" && UI.ok) {
      UI.ok(`${sent} saved change${sent === 1 ? "" : "s"} sent.`);
    }
    if (kept.length && typeof navigator !== "undefined" && navigator.onLine === false && !quiet && typeof UI !== "undefined" && UI.toast) {
      UI.toast(`${kept.length} change${kept.length === 1 ? "" : "s"} still waiting to send.`, { type: "warn" });
    }
    return { sent, kept: kept.length, failed: refused };
  }

  window.addEventListener("online", () => { flush().catch(() => {}); });
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { emit(); flush({ quiet: true }).catch(() => {}); });
    else { emit(); flush({ quiet: true }).catch(() => {}); }
  }

  window.Outbox = { KEY, read, enqueue, flush, isNetworkError, describe, size: () => read().length, EVENT };
})();
