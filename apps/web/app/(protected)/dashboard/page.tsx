import Link from "next/link";
import { Fragment, Suspense } from "react";
import { requirePageProfile } from "@/lib/auth/authorization";
import { Icon } from "@/components/icon";
import { PageHeading } from "@/components/page-heading";
import { PageStatus } from "@/components/page-status";
import { workspaceLinks } from "@/components/workspace-links";
import MyReservations from "./my-reservations";
import ReturnProblems from "./return-problems";
import LabAssistantDashboard from "./lab-assistant-dashboard";

export const instant = false;

async function DashboardContent() {
  const profile = await requirePageProfile();
  const links = workspaceLinks(profile.role).filter((link) =>
    link.href !== "/dashboard" && (profile.role !== "lab_assistant" || link.href !== "/scan"));

  return (
    <>
      <PageHeading title={`Welcome, ${profile.full_name}`} section="Dashboard" context={`Laboratory ${profile.lab_id}`} />
      {profile.role === "lab_assistant" && <LabAssistantDashboard key={profile.id + ":" + profile.lab_id} />}
      <ul className="dashboard-links" aria-label="Workspace tasks">
        {links.map(({ href, icon, label, description }) => (
          <li key={href}>
            <Link className="panel dashboard-link" href={href}>
              <Icon name={icon} />
              <div><strong>{label}</strong><span>{description}</span></div>
              <Icon name="arrow" />
            </Link>
          </li>
        ))}
      </ul>
      {profile.role === "student" && (
        <Fragment key={profile.id + ":" + profile.lab_id}>
          <MyReservations />
          <ReturnProblems />
        </Fragment>
      )}
    </>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<PageStatus>Loading your workspace…</PageStatus>}>
      <DashboardContent />
    </Suspense>
  );
}
