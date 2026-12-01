import "server-only";
import { isOwnLoanRecord, type StudentLoan } from "@unitrack/contracts";
import { AuthorizationError } from "@/lib/auth/errors";
import { equipmentNames } from "./equipment-names";
import { callLoans, trustedIdentity } from "./loans";

export async function forwardOwnLoans(request: Request): Promise<Response> {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  try {
    const identity = await trustedIdentity(request);
    headers.set("X-Request-Id", identity.rid);
    if (identity.role !== "student") return Response.json({ error: "Permission denied." }, { status: 403, headers });

    const response = await callLoans("/loans/mine", identity);
    if (!response.ok) {
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const rows: unknown = await response.json();
    if (!Array.isArray(rows) || !rows.every(isOwnLoanRecord) || rows.some(row => row.borrower_id !== identity.sub || row.lab_id !== identity.lab_id)) {
      return Response.json({ error: "Invalid service response." }, { status: 502, headers });
    }

    const names = await equipmentNames([...new Set(rows.map(row => row.item_id))], identity);
    const loans: StudentLoan[] = rows.map(({ id, item_id, borrowed_at, due_date, returned_at, status }) => ({
      id, item_id, borrowed_at, due_date, returned_at, status, itemName: names.get(item_id) ?? null,
    }));
    return Response.json(loans, { headers });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    return Response.json({ error: "Loans are temporarily unavailable." }, { status: 503, headers });
  }
}
