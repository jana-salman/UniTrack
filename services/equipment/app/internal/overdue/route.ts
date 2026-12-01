import { isProfileId, loanReturnLockKey, overdueLeaseKey } from "@unitrack/contracts";
import { verifyInternalToken } from "@unitrack/internal-auth";
import { getDatabasePool } from "../../../lib/db";
import { EquipmentStatusConflictError, updateEquipmentStatus } from "../../../lib/equipment-status-transaction";

export async function PATCH(request: Request): Promise<Response> {
  const secret = process.env.INTERNAL_JWT_SECRET;
  if (!secret?.trim()) return Response.json({ error: "Equipment is unavailable." }, { status: 503 });
  try {
    const token = /^Bearer ([^\s]+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
    const identity = await verifyInternalToken(token, secret);
    if (identity.kind !== "service" || identity.sub !== "loans") {
      return Response.json({ error: "Permission denied." }, { status: 403 });
    }
  } catch {
    return Response.json({ error: "Authentication required." }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  if (!body || !isProfileId(body.loanId) || !isProfileId(body.itemId) || !isProfileId(body.lease)
    || !Number.isSafeInteger(body.labId) || body.labId <= 0) {
    return Response.json({ error: "Invalid overdue transition." }, { status: 400 });
  }

  try {
    const client = await getDatabasePool().connect();
    try {
      const result = await updateEquipmentStatus(client, body.itemId, "overdue", null, body.labId,
        "Active loan passed its due time.", { expectedStatus: ["checked_out"] }, async db => {
          // Acquire the shared custody lock before verifying the request lease. Even if
          // the caller times out after this check, a return must wait for our commit.
          const custody = await db.query("select pg_try_advisory_xact_lock_shared(hashtextextended($1, 0)) as locked", [loanReturnLockKey(body.loanId)]);
          if (!custody.rows[0]?.locked) throw new EquipmentStatusConflictError();
          const lease = await db.query("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as expired", [overdueLeaseKey(body.lease)]);
          if (lease.rows[0]?.expired !== false) throw new EquipmentStatusConflictError();
        });
      return Response.json(result);
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof EquipmentStatusConflictError) return Response.json({ changed: false });
    if (error instanceof Error && error.message === "Equipment item not found or access denied") {
      return Response.json({ changed: false });
    }
    return Response.json({ error: "Equipment is unavailable." }, { status: 503 });
  }
}
