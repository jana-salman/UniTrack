// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import LabAssistantDashboard from "@/app/(protected)/dashboard/lab-assistant-dashboard";
import type { DashboardData } from "@/lib/lab-dashboard";

const item = { id: "camera", name: "Camera", assetCode: "CAM-1", status: "Borrowed" };
const pickup = {
  id: "reservation-1", item: { ...item, id: "light", name: "Light" }, borrower: "Maya Haddad",
  startAt: "2026-12-02T08:00:00Z", endAt: "2026-12-02T13:00:00Z", status: "confirmed", canOpenHandover: true,
} as const;
const due = { id: "loan-1", item, borrower: "Maya Haddad", dueAt: "2026-12-02T10:00:00Z", overdue: false };
const late = { ...due, id: "loan-2", item: { ...item, id: "mic", name: "Microphone" }, overdue: true };
const inspection = { ...item, id: "tripod", name: "Tripod", status: "Inspection Required", returnRecordId: "loan-3" };
const empty: DashboardData = { pickups: [], expectedReturns: [], overdue: [], inspections: [], borrowed: [], search: null };
const data: DashboardData = { ...empty, pickups: [pickup], expectedReturns: [due], overdue: [late], inspections: [inspection], borrowed: [due, late] };

let host: HTMLDivElement;
let root: Root;
const section = (title: string) => host.querySelector(`section[aria-label="${title}"]`);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("renders the custody sections and links to the existing scan, handover and return pages", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(data)));
  await act(async () => root.render(<LabAssistantDashboard />));
  expect(section("Today's pickups")?.textContent).toContain("Light");
  expect(section("Today's expected returns")?.textContent).toContain("Camera");
  expect(section("Overdue items")?.textContent).toContain("Microphone");
  expect(section("Awaiting inspection")?.textContent).toContain("Inspection Required");
  expect(section("Awaiting inspection")?.querySelector('a[href="/return/loan-3"]')).not.toBeNull();
  expect(section("Currently borrowed equipment")?.textContent).toContain("Maya Haddad");
  expect(section("Currently borrowed equipment")?.querySelector("time")?.dateTime).toBe(due.dueAt);
  expect(host.querySelector('a[href="/handover/reservation-1"]')?.textContent).toBe("Open handover");
  expect(host.querySelector('a[href="/return/loan-1"]')?.textContent).toBe("Open return");
  expect(host.querySelector('a[href="/scan"]')?.textContent?.trim()).toBe("Scan QR code");
});

it("submits a search and displays the reservation, equipment and student groups", async () => {
  const fetchDashboard = vi.fn(async (url: string) => Response.json(url.includes("?q=")
    ? { ...data, search: { reservations: [pickup], items: [item], students: ["Maya Haddad"] } } : data));
  vi.stubGlobal("fetch", fetchDashboard);
  await act(async () => root.render(<LabAssistantDashboard />));
  const input = host.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "Maya Haddad");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(fetchDashboard).toHaveBeenCalledWith("/api/lab-dashboard?q=Maya+Haddad", expect.any(Object));
  expect(section("Matching reservations")?.textContent).toContain("reservation-1");
  expect(section("Matching equipment")?.textContent).toContain("Camera");
  expect(section("Matching students")?.textContent).toContain("Maya Haddad");
});

it("shows loading, a recoverable request error and the empty sections after retry", async () => {
  let resolveRequest!: (response: Response) => void;
  const fetchDashboard = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { resolveRequest = resolve; }))
    .mockImplementation(async () => Response.json(empty));
  vi.stubGlobal("fetch", fetchDashboard);
  await act(async () => root.render(<LabAssistantDashboard />));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading lab dashboard");
  await act(async () => resolveRequest(new Response(null, { status: 503 })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("temporarily unavailable");
  await act(async () => [...host.querySelectorAll("button")].find(button => button.textContent === "Refresh")!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain("No pickups scheduled for today.");
  expect(host.textContent).toContain("No items awaiting inspection.");
});
