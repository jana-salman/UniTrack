import { AuthorizationError } from "@/lib/auth/errors";
import { callLoans, trustedIdentity } from "@/lib/gateway/loans";
import { isTrustedWriteOrigin } from "@/lib/gateway/write-origin";

type Context = { params: Promise<{ loanId: string }> };

async function forward(request: Request, context: Context) {
  try {
    const identity = await trustedIdentity(request);
    if (identity.role !== "lab_assistant" || (request.method === "POST" && !isTrustedWriteOrigin(request))) {
      return Response.json({ error: "Permission denied." }, { status: 403 });
    }
    const { loanId } = await context.params;
    const path = "/inspections/" + encodeURIComponent(loanId);
    const response = await callLoans(path, identity, request.method === "POST"
      ? { method: "POST", body: await request.json().catch(() => null) } : undefined);
    return new Response(response.body, {
      status: response.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof AuthorizationError) return Response.json({ error: error.message }, { status: error.status });
    return Response.json({ error: "Inspection is temporarily unavailable." }, { status: 503 });
  }
}

export const GET = forward;
export const POST = forward;
