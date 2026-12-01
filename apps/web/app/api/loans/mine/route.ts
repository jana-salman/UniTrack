import { forwardOwnLoans } from "@/lib/gateway/own-loans";

export async function GET(request: Request) {
  return forwardOwnLoans(request);
}
