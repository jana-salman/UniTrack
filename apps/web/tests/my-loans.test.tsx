// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudentLoan, StudentReservation } from "@unitrack/contracts";
import MyReservations from "@/app/(protected)/dashboard/my-reservations";
import MyLoans from "@/app/(protected)/my-reservations-and-loans/my-loans";

const item = "22222222-2222-4222-8222-222222222222";
const checkedOut = "2027-01-01T12:00:00.000Z";
const due = "2027-01-02T12:00:00.000Z";
const returned = "2027-01-02T13:00:00.000Z";
const active: StudentLoan = {
  id: "11111111-1111-4111-8111-111111111111", item_id: item, itemName: "Test camera",
  borrowed_at: checkedOut, due_date: due, returned_at: null, status: "active",
};
const past: StudentLoan = {
  ...active, id: "33333333-3333-4333-8333-333333333333", itemName: "Returned meter",
  returned_at: returned, status: "returned_late",
};
const reservation: StudentReservation = {
  id: "44444444-4444-4444-8444-444444444444", item_id: item, itemName: "Reserved tripod",
  start_at: checkedOut, end_at: due, status: "confirmed",
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const times = (element: Element | null) => [...(element?.querySelectorAll("time") ?? [])].map(time => time.dateTime);

it("shows a reservation and a current loan together, plus the past loan's return date", async () => {
  const fetch = vi.fn(async (path: string) => {
    if (path === "/api/reservations") return Response.json([reservation]);
    if (path === "/api/loans/mine") return Response.json([active, past]);
    throw new Error("Unexpected API route");
  });
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<><MyReservations /><MyLoans /></>));

  const reservations = host.querySelector('[aria-labelledby="my-reservations-heading"]');
  const current = host.querySelector('[aria-labelledby="current-loans-heading"]');
  const history = host.querySelector('[aria-labelledby="past-loans-heading"]');
  expect(reservations?.textContent).toContain("Reserved tripod");
  expect(reservations?.textContent).toContain("Confirmed");
  expect(times(reservations)).toEqual([checkedOut, due]);
  expect(current?.textContent).toContain("Test camera");
  expect(current?.textContent).toContain("Active");
  expect(times(current)).toEqual([checkedOut, due]);
  expect(history?.textContent).toContain("Returned meter");
  expect(history?.textContent).toContain("Returned late");
  expect(times(history)).toEqual([checkedOut, due, returned]);
  const formattedDue = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(due));
  expect(current?.textContent).toContain(formattedDue);
  expect(fetch).toHaveBeenCalledWith("/api/loans/mine", expect.objectContaining({ cache: "no-store" }));
});

it("shows an overdue label and keeps the equipment ID if its name is unavailable", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([{ ...active, itemName: null, status: "overdue" }])));
  await act(async () => root.render(<MyLoans />));
  expect(host.textContent).toContain(item);
  expect(host.textContent).toContain("Overdue");
  expect(host.textContent).toContain("You have no past loans.");
});

it("shows both empty states for an empty response", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
  await act(async () => root.render(<MyLoans />));
  expect(host.textContent).toContain("You have no current loans.");
  expect(host.textContent).toContain("You have no past loans.");
});

it("announces loading while the request is pending", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  await act(async () => root.render(<MyLoans />));
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Loading loans...");
});

it.each([
  () => Response.json({ error: "Service unavailable" }, { status: 503 }),
  () => Response.json([{ ...active, due_date: "invalid" }]),
])("shows a visible error on failed or invalid responses", async response => {
  vi.stubGlobal("fetch", vi.fn(async () => response()));
  await act(async () => root.render(<MyLoans />));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Loans are temporarily unavailable.");
});
