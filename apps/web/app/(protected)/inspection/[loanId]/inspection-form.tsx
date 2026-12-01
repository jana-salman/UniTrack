"use client";

import { useEffect, useState, type FormEvent } from "react";
import { PageStatus } from "@/components/page-status";
import { statusLabel } from "@/lib/handover-view";

type Details = {
  item: { id: string; name: string; status: string };
  components?: { id: string; name: string }[];
  conditions: { id: string; kitComponentId: string | null; conditionStatus: string; notes: string | null }[];
};

export default function InspectionForm({ loanId }: { loanId: string }) {
  const path = "/api/inspections/" + encodeURIComponent(loanId);
  const [details, setDetails] = useState<Details>();
  const [error, setError] = useState("");
  const [outcome, setOutcome] = useState("");
  const [note, setNote] = useState("");
  const [recovered, setRecovered] = useState<string[]>([]);
  const [missingComponentIds, setMissingComponentIds] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    void (async () => {
      try {
        const response = await fetch(path, { signal: abort.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!abort.signal.aborted) setDetails(data);
      } catch {
        if (!abort.signal.aborted) setError("Inspection details are unavailable.");
      }
    })();
    return () => abort.abort();
  }, [path]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ outcome, note, recovered: outcome === "clear" ? recovered : [], missingComponentIds: outcome === "missing" ? missingComponentIds : [] }),
      });
      const result = await response.json();
      if (!response.ok) {
        setError(result.error ?? "The inspection could not be recorded.");
        return;
      }
      setDetails(current => current && { ...current, item: { ...current.item, status: result.status } });
      setSaved(true);
    } catch {
      setError("The inspection result could not be verified. Reload before trying again.");
    } finally {
      setBusy(false);
      setConfirmed(false);
    }
  }

  if (!details) return error ? <p role="alert">{error}</p> : <PageStatus>Loading inspection...</PageStatus>;

  const componentLabel = (id: string) => details.components?.find(component => component.id === id)?.name ?? "Component " + id;

  return <section className="panel space-y-4 p-5">
    <h2>{details.item.name}</h2>
    <p className="break-all">{details.item.id}</p>
    <p>Current status: {statusLabel(details.item.status)}</p>
    <h3>Recorded return and inspection conditions</h3>
    {details.conditions.length ? <ul className="space-y-3">{details.conditions.map(row => <li key={row.id}>
      <p className="break-all">{row.kitComponentId ? componentLabel(row.kitComponentId) : "Equipment"}: {row.conditionStatus}</p>
      {row.notes && <p className="whitespace-pre-wrap">{row.notes}</p>}
    </li>)}</ul> : <p>No return conditions are recorded.</p>}
    {saved && <p role="status">Inspection decision recorded.</p>}
    {error && <p role="alert">{error}</p>}
    {details.item.status === "inspection_required" && details.conditions.length > 0 && !saved &&
      <form onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-4">
          <label className="block">Outcome
            <select className="block w-full" required value={outcome} onChange={event => { setOutcome(event.target.value); setConfirmed(false); }}>
              <option value="">Select an outcome</option>
              <option value="clear">No unresolved problem</option>
              <option value="repair">Needs repair</option>
              <option value="missing">Component still missing</option>
              <option value="lost">Equipment lost</option>
            </select>
          </label>
          {outcome === "clear" && details.conditions.filter(row => row.conditionStatus === "missing" && row.kitComponentId).map(row => {
            const id = row.kitComponentId!;
            return <label key={row.id} className="block break-all"><input type="checkbox" required checked={recovered.includes(id)} onChange={event => {
              setRecovered(event.target.checked ? [...recovered, id] : recovered.filter(value => value !== id));
              setConfirmed(false);
            }} /> Component recovered: {componentLabel(id)}</label>;
          })}
          {outcome === "missing" && details.components?.filter(component => !details.conditions.some(row =>
            row.kitComponentId === component.id && row.conditionStatus === "missing"
          )).map(component => <label key={component.id} className="block">
            <input type="checkbox" checked={missingComponentIds.includes(component.id)} onChange={event => {
              setMissingComponentIds(event.target.checked ? [...missingComponentIds, component.id] : missingComponentIds.filter(id => id !== component.id));
              setConfirmed(false);
            }} /> Newly missing: {component.name}
          </label>)}
          <label className="block">Inspection note
            <textarea className="block w-full" required maxLength={1000} value={note} onChange={event => { setNote(event.target.value); setConfirmed(false); }} />
          </label>
          <label className="block"><input type="checkbox" required checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> Confirm this inspection decision</label>
          <button className="action-primary" type="submit">{busy ? "Recording..." : "Record inspection"}</button>
        </fieldset>
      </form>}
  </section>;
}
