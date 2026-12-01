import { PageHeading } from "@/components/page-heading";
import { requirePageProfile } from "@/lib/auth/authorization";
import InspectionForm from "./inspection-form";

export const instant = false;

export default async function InspectionPage({ params }: { params: Promise<{ loanId: string }> }) {
  await requirePageProfile(["lab_assistant"]);
  const { loanId } = await params;
  return <>
    <PageHeading title="Resolve inspection" section="Equipment" parent={{ href: "/return/" + encodeURIComponent(loanId), label: "Return details" }} />
    <InspectionForm key={loanId} loanId={loanId} />
  </>;
}
