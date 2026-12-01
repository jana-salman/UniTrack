import "server-only";
import { randomUUID } from "node:crypto";
import { loanReturnLockKey, overdueLeaseKey } from "@unitrack/contracts";
import { getDatabasePool } from "../db";
import { markEquipmentOverdue } from "../equipment-http";

const BATCH_SIZE = 100;
const POLL_INTERVAL_MS = 60_000;
const eligible = "returned_at is null and return_operation is null and due_date < clock_timestamp()";

interface Candidate {
  id: string;
  item_id: string;
  lab_id: number;
}

async function reconcileLoan(id: string): Promise<void> {
  const client = await getDatabasePool().connect();
  let discard = false;
  try {
    await client.query("BEGIN");
    const custody = await client.query<{ locked: boolean }>(
      "select pg_try_advisory_xact_lock_shared(hashtextextended($1, 0)) as locked", [loanReturnLockKey(id)]);
    if (!custody.rows[0]?.locked) return;

    // Reread under the same lock used by return confirmation. A durable return
    // plan owns the status until the existing retry/compensation flow finishes.
    const { rows: [loan] } = await client.query<Candidate>(
      `select id, item_id, lab_id from public.loans where id = $1 and ${eligible}`, [id]);
    if (!loan) return;

    const lease = randomUUID();
    await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [overdueLeaseKey(lease)]);
    await markEquipmentOverdue(loan.id, loan.item_id, loan.lab_id, lease);
  } finally {
    // The Loans transaction only owns locks. The Equipment service owns writes.
    try { await client.query("ROLLBACK"); }
    catch { discard = true; }
    client.release(discard);
  }
}

export async function reconcileOverdueLoans(): Promise<void> {
  let after: string | null = null;
  let failed = false;
  for (;;) {
    const { rows }: { rows: { id: string }[] } = await getDatabasePool().query<{ id: string }>(
      `select id from public.loans where ${eligible} and ($1::uuid is null or id > $1)
       order by id limit $2`, [after, BATCH_SIZE]);
    for (const { id } of rows) {
      try { await reconcileLoan(id); }
      catch { failed = true; }
    }
    if (rows.length < BATCH_SIZE) break;
    after = rows[rows.length - 1].id;
  }
  if (failed) throw new Error("One or more overdue loans could not be reconciled.");
}

declare global {
  var unitrackOverdueWorkerStarted: boolean | undefined;
}

export function startOverdueReconciliation(): void {
  if (globalThis.unitrackOverdueWorkerStarted) return;
  globalThis.unitrackOverdueWorkerStarted = true;
  async function run() {
    try { await reconcileOverdueLoans(); }
    catch { process.emitWarning("Loans overdue reconciliation failed and will retry.", { code: "UNITRACK_OVERDUE_SWEEP" }); }
    finally { setTimeout(run, POLL_INTERVAL_MS).unref(); }
  }
  void run();
}
