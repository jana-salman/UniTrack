// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MyReservations from "@/app/(protected)/dashboard/my-reservations";

let host: HTMLDivElement;
let root: Root;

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

const item = "22222222-2222-4222-8222-222222222222";
const start = "2027-01-01T12:00:00.000Z";
const end = "2027-01-02T12:00:00.000Z";

async function render(response: Response) {
  const fetch = vi.fn(async () => response);
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<MyReservations />));
  expect(fetch).toHaveBeenCalledWith("/api/reservations", expect.objectContaining({ cache: "no-store" }));
}

it("shows equipment, date ranges and the recorded status for every reservation", async () => {
  const statuses = ["confirmed", "fulfilled", "cancelled", "pending", "expired"];
  await render(Response.json(statuses.map((status, i) => ({
    id: `11111111-1111-4111-8111-11111111111${i}`, item_id: item,
    itemName: i === 0 ? null : "Test camera", start_at: start, end_at: end, status,
  }))));
  expect(host.querySelector("h2")?.textContent).toBe("My Reservations");
  const rows = [...host.querySelectorAll("li")];
  expect(rows).toHaveLength(5);
  expect(rows[0].textContent).toContain(item);
  expect(rows[1].textContent).toContain("Test camera");
  expect(rows.map(row => row.querySelector("span")?.textContent)).toEqual(["Confirmed", "Fulfilled", "Cancelled", "Pending", "Expired"]);
  for (const row of rows) {
    expect([...row.querySelectorAll("time")].map(time => time.dateTime)).toEqual([start, end]);
  }
});

it("shows an empty state for a successful empty list", async () => {
  await render(Response.json([]));
  expect(host.textContent).toContain("You have no reservations yet.");
});

it("shows an error if the reservation request fails", async () => {
  await render(Response.json({ error: "Service unavailable" }, { status: 503 }));
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Reservations are temporarily unavailable. Please try again later.");
});
