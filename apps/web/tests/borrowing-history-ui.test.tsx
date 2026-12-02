// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BorrowingHistoryEntry } from "@unitrack/contracts";
import BorrowingHistory from "@/app/(protected)/borrowing-history/borrowing-history";

const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const checkedOut = "2027-01-01T11:00:00.000Z";
const due = "2027-01-02T11:00:00.000Z";
const returned = "2027-01-02T12:00:00.000Z";
const history: BorrowingHistoryEntry = {
  id: id(1), item_id: id(11), itemName: "Field kit", assetCode: "KIT-005", borrowerName: "Synthetic Borrower",
  borrowed_at: checkedOut, due_date: due, returned_at: returned, status: "returned_late",
  pickupConditions: [{
    id: id(100), kitComponentId: null, componentName: null, conditionStatus: "good", notes: "Case intact", recordedAt: checkedOut,
  }],
  returnConditions: [{
    id: id(101), kitComponentId: id(110), componentName: "Power lead", conditionStatus: "missing",
    notes: "Lead absent from case", recordedAt: returned,
  }],
};
const active: BorrowingHistoryEntry = {
  ...history, id: id(2), item_id: id(12), itemName: "Tripod", assetCode: "TP-008", borrowerName: "Another Person",
  returned_at: null, status: "active", pickupConditions: [], returnConditions: [],
};
let host: HTMLDivElement;
let root: Root;

function button(label: string) {
  return [...host.querySelectorAll("button")].find(button => button.textContent === label)!;
}
function cards() {
  return [...host.querySelectorAll('ul[aria-label="Borrowing records"] > li')];
}
async function render(entries: BorrowingHistoryEntry[]) {
  const fetch = vi.fn(async () => Response.json(entries));
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<BorrowingHistory />));
  return fetch;
}
async function search(text: string) {
  const input = host.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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

it("displays the equipment, borrower, exact dates and the recorded handover and return details", async () => {
  const fetch = await render([history, active]);
  expect(fetch).toHaveBeenCalledWith("/api/loans/history", expect.objectContaining({ cache: "no-store" }));
  const [completed, current] = cards();
  expect(completed.textContent).toContain("Field kit");
  expect(completed.textContent).toContain("KIT-005");
  expect(completed.textContent).toContain("Synthetic Borrower");
  expect(completed.textContent).toContain("Returned late");
  expect([...completed.querySelectorAll<HTMLTimeElement>("dl time")].map(time => time.dateTime)).toEqual([checkedOut, due, returned]);
  const detail = completed.querySelector("details")!;
  expect(detail.open).toBe(false);
  await act(async () => detail.querySelector("summary")!.click());
  expect(detail.open).toBe(true);
  expect(detail.querySelector('[aria-label="Handover"]')?.textContent).toContain("Case intact");
  const returnCondition = detail.querySelector('[aria-label="Return"]')?.textContent;
  expect(returnCondition).toContain("Power lead");
  expect(returnCondition).toContain("Missing component");
  expect(returnCondition).toContain("Lead absent from case");
  expect(current.textContent).toContain("Not yet returned");
  expect(current.querySelector('[aria-label="Return"]')?.querySelector("time")).toBeNull();
});

it("searches by equipment, asset code and borrower and can combine search and status", async () => {
  await render([history, active, { ...active, id: id(3), itemName: "Oscilloscope", borrowerName: "Other User", status: "overdue" }]);
  for (const query of ["field KIT", " KIT-005 ", "synthetic borrower"]) {
    await search(query);
    expect(cards().map(card => card.querySelector("h2")?.textContent)).toEqual(["Field kit"]);
  }
  const select = host.querySelector("select")!;
  await act(async () => {
    select.value = "overdue";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain("No loans match your search and filters.");
  await search("");
  expect(cards().map(card => card.querySelector("h2")?.textContent)).toEqual(["Oscilloscope"]);
});

it("paginates the ordered results and resets to the first page on search", async () => {
  const entries = Array.from({ length: 17 }, (_, i) => ({
    ...active, id: id(i + 20), itemName: "Tripod " + i, borrowerName: "Borrower " + i,
  }));
  await render(entries);
  expect(cards()).toHaveLength(15);
  expect(cards()[0].textContent).toContain("Tripod 0");
  await act(async () => button("Next").click());
  expect(cards()).toHaveLength(2);
  expect(cards()[0].textContent).toContain("Tripod 15");
  expect(button("Next").disabled).toBe(true);
  await search("Borrower 0");
  expect(cards()).toHaveLength(1);
  expect(cards()[0].textContent).toContain("Tripod 0");
});

it("announces loading, an upstream error and empty history after retry", async () => {
  let complete!: (value: Response) => void;
  const fetch = vi.fn()
    .mockReturnValueOnce(new Promise<Response>(resolve => { complete = resolve; }))
    .mockResolvedValueOnce(Response.json([]));
  vi.stubGlobal("fetch", fetch);
  await act(async () => root.render(<BorrowingHistory />));
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading");
  await act(async () => complete(new Response(null, { status: 503 })));
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("temporarily unavailable");
  await act(async () => button("Retry").click());
  expect(host.querySelector('[role="status"]')?.textContent).toContain("No loans have been recorded");
});

it("uses neutral labels when historical evidence or equipment labels are missing", async () => {
  await render([{
    ...history, status: "returned", itemName: null, assetCode: null, borrowerName: null,
    pickupConditions: [], returnConditions: [],
  }]);
  expect(host.textContent).toContain("Returned on time");
  expect(host.textContent).toContain("Equipment name unavailable");
  expect(host.textContent).toContain(history.item_id);
  expect(host.textContent).toContain("Name unavailable");
  expect(host.textContent).toContain("No handover condition recorded.");
  expect(host.textContent).toContain("No return condition recorded.");
});
