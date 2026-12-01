import { Fragment, Suspense } from "react";
import { PageHeading } from "@/components/page-heading";
import { PageStatus } from "@/components/page-status";
import { requirePageProfile } from "@/lib/auth/authorization";
import MyReservations from "../dashboard/my-reservations";
import MyLoans from "./my-loans";

export const instant = false;

async function BorrowingContent() {
  const profile = await requirePageProfile(["student"]);
  return (
    <>
      <PageHeading title="My Reservations and Loans" />
      <Fragment key={profile.id + ":" + profile.lab_id}>
        <MyReservations />
        <MyLoans />
      </Fragment>
    </>
  );
}

export default function BorrowingPage() {
  return (
    <Suspense fallback={<PageStatus>Loading your borrowing history...</PageStatus>}>
      <BorrowingContent />
    </Suspense>
  );
}
