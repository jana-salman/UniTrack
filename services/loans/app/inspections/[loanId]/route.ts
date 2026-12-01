import { isProfileId } from "@unitrack/contracts";
import { requireUser } from "../../../lib/authorization";
import { LoansError, loansFailure } from "../../../lib/errors";
import { inspectionEquipmentHttp } from "../../../lib/equipment-http";
import { inspection, resolveInspection } from "../../../lib/returns/resolve-inspection";

type Context = { params: Promise<{ loanId: string }> };

async function authorize(request: Request, context: Context) {
  const actor = await requireUser(request, ["lab_assistant"]);
  const { loanId } = await context.params;
  if (!isProfileId(loanId)) throw new LoansError(400, "invalid_loan", "Invalid loan ID.");
  return { actor, loanId: loanId.toLowerCase() };
}

export async function GET(request: Request, context: Context) {
  try {
    const { actor, loanId } = await authorize(request, context);
    const equipment = inspectionEquipmentHttp(actor);
    const { item, conditions, inspectionConditions } = await inspection(loanId, actor, equipment);
    const components = conditions.length ? await equipment.getComponents(item.id, actor.lab_id) : [];
    return Response.json({ item, conditions: [...conditions, ...inspectionConditions], components }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return loansFailure(error); }
}

export async function POST(request: Request, context: Context) {
  try {
    const { actor, loanId } = await authorize(request, context);
    const body = await request.json().catch(() => null);
    return Response.json(await resolveInspection(loanId, actor, inspectionEquipmentHttp(actor), body));
  } catch (error) { return loansFailure(error); }
}
