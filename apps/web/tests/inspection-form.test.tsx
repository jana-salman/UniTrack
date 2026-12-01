// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import InspectionForm from "@/app/(protected)/inspection/[loanId]/inspection-form";

it("displays return evidence and requires confirmation before applying an inspection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const fetch = vi.fn().mockResolvedValue(Response.json({
    item: { id: "kit", name: "Camera kit", status: "inspection_required" },
    conditions: [{ id: "record", kitComponentId: null, conditionStatus: "damaged", notes: "Cracked casing" }],
  }));
  vi.stubGlobal("fetch", fetch);
  try {
    await act(async () => root.render(<InspectionForm loanId="loan" />));
    expect(host.textContent).toContain("Camera kit");
    expect(host.textContent).toContain("Cracked casing");
    expect(host.textContent).toContain("Inspection Required");
    const form = host.querySelector("form")!;
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(fetch).toHaveBeenCalledTimes(1);
    const select = host.querySelector("select")!;
    await act(async () => {
      select.value = "repair";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
    fetch.mockResolvedValueOnce(Response.json({ status: "under_maintenance" }));
    await act(async () => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(fetch).toHaveBeenLastCalledWith("/api/inspections/loan", expect.objectContaining({ method: "POST" }));
    expect(host.textContent).toContain("Under Repair");
    expect(host.textContent).toContain("Inspection decision recorded.");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
