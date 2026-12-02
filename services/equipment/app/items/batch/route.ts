import { NextResponse } from "next/server";
import { requireRole } from "../../../lib/auth/authorization";
import { BORROWING_HISTORY_ROLES, PROFILE_ROLES } from "@unitrack/contracts";
import { getHistoryLabels, getItemsByIds, ITEM_ID } from "../../../lib/item-lookups";
import { lookupError } from "../../../lib/http";
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const historyLabels = params.get("include") === "history-labels";
    const user = await requireRole(request, historyLabels ? BORROWING_HISTORY_ROLES : PROFILE_ROLES);
    const raw = params.get("ids") ?? "";
    const ids = raw ? raw.split(",") : [];
    if (ids.length > 100 || ids.some(id => !ITEM_ID.test(id))) return NextResponse.json({ error: "Invalid item IDs. Maximum batch size is 100." }, { status: 400 });
    const uniqueIds = [...new Set(ids)];
    if (historyLabels) {
      return NextResponse.json(await getHistoryLabels(uniqueIds, user.lab_id), { headers: { "Cache-Control": "private, no-store" } });
    }
    return NextResponse.json(await getItemsByIds(uniqueIds, user.lab_id));
  } catch (error) { return lookupError(error); }
}
