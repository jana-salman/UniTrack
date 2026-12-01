import { Suspense } from "react";
import Link from "next/link";
import { isProfileId } from "@unitrack/contracts";
import { PageHeading } from "@/components/page-heading";
import { PageStatus } from "@/components/page-status";
import { requirePageProfile } from "@/lib/auth/authorization";
import { callLoans } from "@/lib/gateway/loans";
import { randomUUID } from "node:crypto";

export const instant = false;

async function PendingInspections() {
  const profile = await requirePageProfile(["lab_assistant"]);
  let rows: { loanId: string; name: string }[];
  try {
    const response = await callLoans("/inspections", {
      kind: "user", sub: profile.id, role: profile.role, lab_id: profile.lab_id, rid: randomUUID(),
    });
    if (!response.ok) throw new Error();
    const data: unknown = await response.json();
    if (!Array.isArray(data) || !data.every(row => row && isProfileId(row.loanId) && typeof row.name === "string")) throw new Error();
    rows = data;
  } catch {
    return <p role="alert">Pending inspections are temporarily unavailable.</p>;
  }

  return rows.length ? <ul className="space-y-3">
    {rows.map(row => <li key={row.loanId} className="panel space-y-2 p-4">
      <h2>{row.name}</h2>
      <Link className="action-primary" href={"/inspection/" + encodeURIComponent(row.loanId)}>Resolve inspection</Link>
    </li>)}
  </ul> : <PageStatus>No pending inspections in your laboratory.</PageStatus>;
}

export default function InspectionsPage() {
  return <>
    <PageHeading title="Pending inspections" section="Equipment" />
    <Suspense fallback={<PageStatus>Loading inspections...</PageStatus>}>
      <PendingInspections />
    </Suspense>
  </>;
}
