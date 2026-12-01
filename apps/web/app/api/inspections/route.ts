import { AuthorizationError } from "@/lib/auth/errors";
import { callLoans, trustedIdentity } from "@/lib/gateway/loans";

export async function GET(request: Request) {
  try {
    const identity = await trustedIdentity(request);
    if (identity.role !== "lab_assistant") return Response.json({ error: "Permission denied." }, { status: 403 });
    const response = await callLoans("/inspections", identity);
    return new Response(response.body, {
      status: response.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Pending inspections are temporarily unavailable." }, { status: 503 });
  }
}
