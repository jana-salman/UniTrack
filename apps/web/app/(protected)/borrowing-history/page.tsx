import { Suspense } from "react";
import { BORROWING_HISTORY_ROLES } from "@unitrack/contracts";
import { PageHeading } from "@/components/page-heading";
import { PageStatus } from "@/components/page-status";
import { requirePageProfile } from "@/lib/auth/authorization";
import BorrowingHistory from "./borrowing-history";

export const instant = false;

async function LabHistory() {
  const profile = await requirePageProfile(BORROWING_HISTORY_ROLES);
  return (
    <>
      <PageHeading title="Borrowing History" context={`Laboratory ${profile.lab_id}`} />
      <BorrowingHistory key={`${profile.id}:${profile.lab_id}:${profile.role}`} />
    </>
  );
}

export default function BorrowingHistoryPage() {
  return (
    <Suspense fallback={<PageStatus>Loading borrowing history...</PageStatus>}>
      <LabHistory />
    </Suspense>
  );
}
