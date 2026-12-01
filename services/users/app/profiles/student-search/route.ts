import { requireUser } from "../../../lib/authorization";
import { findStudentsByName } from "../../../lib/profiles";
import { usersFailure } from "../../../lib/errors";

export async function GET(request: Request) {
  try {
    const actor = await requireUser(request, ["lab_assistant"]);
    const query = new URL(request.url).searchParams.get("q")?.trim() ?? "";
    if (!query || query.length > 100) {
      return Response.json({ error: "Enter a search term of up to 100 characters." }, { status: 400 });
    }
    return Response.json(await findStudentsByName(query, actor.lab_id), {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    return usersFailure(error);
  }
}
