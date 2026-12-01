"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Icon } from "@/components/icon";
import { PageStatus } from "@/components/page-status";
import { LAB_TIME_ZONE, type DashboardData, type DashboardItem, type DashboardLoan, type DashboardReservation } from "@/lib/lab-dashboard";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium", timeStyle: "short", timeZone: LAB_TIME_ZONE,
});

function Timestamp({ value }: { value: string }) {
  return <time dateTime={value}>{dateTime.format(new Date(value))}</time>;
}

function Section<T>({ title, rows, empty, render }: {
  title: string;
  rows: T[];
  empty: string;
  render: (row: T) => ReactNode;
}) {
  return (
    <section aria-label={title} className="panel min-w-0 p-4 sm:p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {rows.length ? <ul className="mt-2 divide-y divide-slate-200">{rows.map(render)}</ul>
        : <p className="mt-2 text-sm text-slate-600">{empty}</p>}
    </section>
  );
}

function ItemLink({ item }: { item: DashboardItem }) {
  return (
    <Link className="break-words font-semibold text-aub-700 underline" href={`/scan?itemId=${encodeURIComponent(item.id)}`}>
      {item.name}<span className="ml-2 break-all text-sm font-normal">{item.assetCode}</span>
    </Link>
  );
}

function ReservationRow(row: DashboardReservation) {
  return (
    <li key={row.id} className="space-y-1 py-3">
      <ItemLink item={row.item} />
      <p className="break-words text-sm">{row.borrower ?? "Borrower name unavailable"}</p>
      <p className="text-sm">Starts <Timestamp value={row.startAt} /> · Ends <Timestamp value={row.endAt} /></p>
      <p className="break-all text-xs text-slate-600">Reservation {row.id}</p>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-slate-100 px-2 py-1 text-xs font-semibold capitalize">{row.status}</span>
        {row.canOpenHandover && <Link className="action-secondary" href={`/handover/${row.id}`}>Open handover</Link>}
      </div>
    </li>
  );
}

function LoanRow(row: DashboardLoan) {
  return (
    <li key={row.id} className="space-y-1 py-3">
      <ItemLink item={row.item} />
      <p className="break-words text-sm">{row.borrower ?? "Borrower name unavailable"}</p>
      <p className="text-sm">Due <Timestamp value={row.dueAt} /></p>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-1 text-xs font-semibold ${row.overdue ? "bg-red-100 text-red-900" : "bg-blue-100 text-blue-900"}`}>
          {row.overdue ? "Overdue" : "Borrowed"}
        </span>
        <Link className="action-secondary" href={`/return/${row.id}`}>Open return</Link>
      </div>
    </li>
  );
}

export default function LabAssistantDashboard() {
  const [term, setTerm] = useState("");
  const [request, setRequest] = useState({ query: "" });
  const [state, setState] = useState<{ request: typeof request; data: DashboardData | null }>();

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams(request.query ? { q: request.query } : undefined);
    const url = request.query ? `/api/lab-dashboard?${params}` : "/api/lab-dashboard";
    async function load() {
      try {
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Dashboard request failed");
        const data: DashboardData = await response.json();
        if (!controller.signal.aborted) setState({ request, data });
      } catch {
        if (!controller.signal.aborted) setState({ request, data: null });
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setRequest({ query: term.trim() });
  }

  const pending = state?.request !== request;
  const data = state?.data;

  return (
    <div className="mt-6 space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link className="action-primary gap-2" href="/scan"><Icon name="scan" /> Scan QR code</Link>
        <button className="action-secondary" type="button" onClick={() => setRequest({ ...request })}>Refresh</button>
        <p className="text-sm text-slate-600">Times shown in Beirut local time.</p>
      </div>
      <form role="search" className="panel p-4 sm:p-5" onSubmit={search}>
        <label className="font-semibold" htmlFor="lab-dashboard-search">Search reservations, equipment or students</label>
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <input className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-2" id="lab-dashboard-search"
            type="search" maxLength={100} value={term} onChange={event => setTerm(event.target.value)}
            placeholder="Reservation ID, equipment name or asset code, student name" />
          <button className="action-primary" type="submit">Search</button>
          {request.query && <button className="action-secondary" type="button" onClick={() => {
            setTerm("");
            setRequest({ query: "" });
          }}>Clear search</button>}
        </div>
      </form>
      {pending && <PageStatus>{request.query ? "Searching the laboratory…" : "Loading lab dashboard…"}</PageStatus>}
      {!pending && !data && <p className="notice-panel" role="alert">The lab dashboard is temporarily unavailable. Use Refresh to try again.</p>}
      {!pending && data?.search && (
        <div className="grid gap-4 lg:grid-cols-3" aria-label="Search results">
          <Section title="Matching reservations" rows={data.search.reservations} empty="No matching reservations." render={ReservationRow} />
          <Section title="Matching equipment" rows={data.search.items} empty="No matching equipment."
            render={item => <li key={item.id} className="py-3"><ItemLink item={item} /><p className="text-sm">{item.status}</p></li>} />
          <Section title="Matching students" rows={data.search.students} empty="No matching students."
            render={(name) => <li key={name} className="break-words py-3">{name}</li>} />
        </div>
      )}
      {data && (
        <div className="grid gap-4 md:grid-cols-2">
          <Section title="Today's pickups" rows={data.pickups} empty="No pickups scheduled for today." render={ReservationRow} />
          <Section title="Today's expected returns" rows={data.expectedReturns} empty="No active loans due today." render={LoanRow} />
          <Section title="Overdue items" rows={data.overdue} empty="No overdue items." render={LoanRow} />
          <Section title="Awaiting inspection" rows={data.inspections} empty="No items awaiting inspection."
            render={item => (
              <li key={item.id} className="space-y-1 py-3">
                <ItemLink item={item} />
                <p className="text-sm font-semibold text-amber-900">{item.status}</p>
                {item.returnRecordId && <Link className="action-secondary" href={`/return/${item.returnRecordId}`}>View latest return record</Link>}
              </li>
            )} />
          <div className="md:col-span-2">
            <Section title="Currently borrowed equipment" rows={data.borrowed} empty="No equipment currently borrowed." render={LoanRow} />
          </div>
        </div>
      )}
    </div>
  );
}
