import { isProfileId, reservationReleaseLeaseKey } from "@unitrack/contracts";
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
  if (!body || ![body.itemId, body.reservationId, body.borrowerId, body.lease].every(isProfileId)
    || !Number.isSafeInteger(body.labId) || body.labId <= 0) {
    return Response.json({ error: "Invalid reservation release." }, { status: 400 });
  }

  try {
    const client = await getDatabasePool().connect();
    try {
      const result = await updateEquipmentStatus(client, body.itemId, "available", body.borrowerId, body.labId,
        "Reservation cancelled before pickup.", {
          expectedStatus: "reserved", idempotencyKey: "reservation-release:" + body.reservationId,
        }, async db => {
          // The item lock is owned by Loans. Lock and verify its live lease before
          // any mutation so a timed-out request cannot apply after a newer decision.
          const key = reservationReleaseLeaseKey(body.lease);
          await db.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [key + ":equipment"]);
          const lease = await db.query("select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as expired", [key]);
          if (lease.rows[0]?.expired !== false) throw new Error("Reservation release lease expired.");
        });
      return Response.json(result);
    } finally {
      client.release();
    }
  } catch (error) {
    if (error instanceof EquipmentStatusConflictError ||
      (error instanceof Error && error.message === "Equipment item not found or access denied")) {
      return Response.json({ changed: false });
    }
    return Response.json({ error: "Equipment is unavailable." }, { status: 503 });
  }
}
