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

const eligible = {
  id: "11111111-1111-4111-8111-111111111111", item_id: item,
  itemName: "Test camera", start_at: start, end_at: end, status: "confirmed",
};

it("offers cancellation only on eligible rows and does not submit after dismissal", async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  await render(Response.json([eligible, {
    ...eligible, id: "11111111-1111-4111-8111-111111111112", canCancel: false,
  }]));
  expect(host.querySelectorAll("button")).toHaveLength(1);
  await act(async () => host.querySelector("button")!.click());
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Test camera"));
  expect(fetch).toHaveBeenCalledOnce();
});

it("suppresses duplicate submissions, confirms success, and refreshes the list", async () => {
  vi.stubGlobal("confirm", vi.fn(() => true));
  let complete!: (response: Response) => void;
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json([eligible]))
    .mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve; }))
    .mockResolvedValueOnce(Response.json([{ ...eligible, status: "cancelled" }]));
  vi.stubGlobal("fetch", request);
  await act(async () => root.render(<MyReservations />));
  const button = host.querySelector("button")!;
  await act(async () => { button.click(); button.click(); });
  expect(button.disabled).toBe(true);
  expect(button.textContent).toMatch(/Cancelling/);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenNthCalledWith(2, `/api/reservations/${eligible.id}/cancel`, { method: "POST" });
  await act(async () => complete(Response.json({ id: eligible.id, status: "cancelled" })));
  expect(host.querySelector("li span")?.textContent).toBe("Cancelled");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Reservation cancelled.");
  expect(host.querySelector("button")).toBeNull();
  expect(request).toHaveBeenNthCalledWith(3, "/api/reservations", expect.objectContaining({ cache: "no-store" }));
});

it("shows a server refusal and allows another attempt", async () => {
  vi.stubGlobal("confirm", vi.fn(() => true));
  const request = vi.fn().mockResolvedValueOnce(Response.json([eligible]))
    .mockResolvedValueOnce(Response.json({ error: "Pickup has started." }, { status: 409 }));
  vi.stubGlobal("fetch", request);
  await act(async () => root.render(<MyReservations />));
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Pickup has started.");
  expect(host.querySelector("button")?.disabled).toBe(false);
  expect(host.querySelector("li span")?.textContent).toBe("Confirmed");
});
