"use client";

import { useEffect, useState } from "react";
import {
  HANDOVER_CONDITION_LABELS,
  isBorrowingHistoryEntry,
  type BorrowingHistoryEntry,
  type HistoryCondition,
  type StudentLoanStatus,
} from "@unitrack/contracts";
import { PageStatus } from "@/components/page-status";
import { LAB_TIME_ZONE } from "@/lib/lab-dashboard";

const pageSize = 15;
const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: LAB_TIME_ZONE,
});
const statuses = {
  active: { label: "Active", style: "bg-blue-100 text-blue-900" },
  overdue: { label: "Overdue", style: "bg-red-100 text-red-900" },
  returned: { label: "Returned on time", style: "bg-emerald-100 text-emerald-900" },
  returned_late: { label: "Returned late", style: "bg-amber-100 text-amber-900" },
};

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{dateTime.format(new Date(value))}</time>;
}

function ConditionList({ label, entries, empty }: { label: string; entries: HistoryCondition[]; empty: string }) {
  return (
    <section aria-label={label} className="min-w-0">
      <h3 className="font-semibold">{label}</h3>
      {entries.length ? (
        <ul className="mt-1 divide-y divide-slate-200">
          {entries.map(({ id, kitComponentId, componentName, conditionStatus, notes, recordedAt }) => (
            <li key={id} className="py-2 text-sm">
              <p className="font-medium wrap-break-word">{kitComponentId ? componentName ?? "Component label unavailable" : "Main item"}</p>
              {kitComponentId && componentName === null && <p className="text-xs break-all text-slate-600">{kitComponentId}</p>}
              <p>{conditionStatus === "damaged" ? "Damaged" : HANDOVER_CONDITION_LABELS[conditionStatus]}</p>
              {notes && <p className="mt-1 whitespace-pre-wrap wrap-break-word">{notes}</p>}
              <p className="mt-1 text-xs text-slate-600"><Timestamp value={recordedAt} /></p>
            </li>
          ))}
        </ul>
      ) : <p className="mt-1 text-sm text-slate-600">{empty}</p>}
    </section>
  );
}

function HistoryCard({ entry }: { entry: BorrowingHistoryEntry }) {
  const { borrowed_at, due_date, returned_at, assetCode, item_id, itemName, borrowerName } = entry;
  const status = statuses[entry.status];
  return (
    <li className="panel min-w-0 space-y-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold wrap-break-word">{itemName ?? "Equipment name unavailable"}</h2>
          <p className="text-sm break-all text-slate-600">{assetCode ?? item_id}</p>
        </div>
        <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status.style}`}>{status.label}</span>
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0"><dt className="font-medium">Borrower</dt><dd className="wrap-break-word">{borrowerName ?? "Name unavailable"}</dd></div>
        <div><dt className="font-medium">Checked out</dt><dd><Timestamp value={borrowed_at} /></dd></div>
        <div><dt className="font-medium">Due</dt><dd><Timestamp value={due_date} /></dd></div>
        <div><dt className="font-medium">Returned</dt><dd>{returned_at ? <Timestamp value={returned_at} /> : "Not yet returned"}</dd></div>
      </dl>
      <details className="rounded-lg border border-slate-200 px-3">
        <summary className="cursor-pointer py-2 text-sm font-semibold text-aub-700">Handover and return conditions</summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-2">
          <ConditionList label="Handover" entries={entry.pickupConditions} empty="No handover condition recorded." />
          <ConditionList label="Return" entries={entry.returnConditions}
            empty={returned_at ? "No return condition recorded." : "Equipment has not been returned."} />
        </div>
      </details>
    </li>
  );
}

export default function BorrowingHistory() {
  const [entries, setEntries] = useState<BorrowingHistoryEntry[] | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StudentLoanStatus | "all">("all");
  const [page, setPage] = useState(1);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/loans/history", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: unknown = await response.json();
        if (!Array.isArray(data) || !data.every(isBorrowingHistoryEntry)) throw new Error();
        if (!controller.signal.aborted) setEntries(data);
      } catch {
        if (!controller.signal.aborted) setEntries("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  if (entries === null) return <PageStatus>Loading borrowing history...</PageStatus>;
  if (entries === "error") {
    return (
      <div className="space-y-3">
        <p role="alert" className="notice-panel">Borrowing history is temporarily unavailable.</p>
        <button type="button" className="action-secondary" onClick={() => { setEntries(null); setAttempt(attempt + 1); }}>Retry</button>
      </div>
    );
  }
  if (!entries.length) return <PageStatus>No loans have been recorded for this laboratory.</PageStatus>;

  const query = search.trim().toLowerCase();
  const results = entries.filter(entry => (status === "all" || entry.status === status)
    && (!query || [entry.itemName, entry.assetCode, entry.item_id, entry.borrowerName].some(value => value?.toLowerCase().includes(query))));
  const lastPage = Math.ceil(results.length / pageSize);
  const pageResults = results.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="min-w-0 space-y-4">
      <div className="panel grid gap-3 p-4 sm:grid-cols-[2fr_1fr]">
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Search by equipment, identifier or borrower
          <input type="search" className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2"
            value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Loan status
          <select className="min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2"
            value={status} onChange={event => { setStatus(event.target.value as StudentLoanStatus | "all"); setPage(1); }}>
            <option value="all">All statuses</option>
            {Object.entries(statuses).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
          </select>
        </label>
      </div>
      {results.length === 0 ? <PageStatus>No loans match your search and filters.</PageStatus> : (
        <>
          <ul aria-label="Borrowing records" className="space-y-3">
            {pageResults.map(entry => <HistoryCard key={entry.id} entry={entry} />)}
          </ul>
          {lastPage > 1 && (
            <nav aria-label="Borrowing history pages" className="flex flex-wrap items-center justify-center gap-3">
              <button type="button" className="action-secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
              <span role="status">Page {page} of {lastPage}</span>
              <button type="button" className="action-secondary" disabled={page === lastPage} onClick={() => setPage(page + 1)}>Next</button>
            </nav>
          )}
        </>
      )}
    </div>
  );
}
