"use client";

import { useEffect, useState } from "react";
import { isStudentLoan, type StudentLoan } from "@unitrack/contracts";
import { PageStatus } from "@/components/page-status";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const statuses = {
  active: { label: "Active", style: "bg-blue-100 text-blue-900" },
  overdue: { label: "Overdue", style: "bg-red-100 text-red-900" },
  returned: { label: "Returned", style: "bg-emerald-100 text-emerald-900" },
  returned_late: { label: "Returned late", style: "bg-amber-100 text-amber-900" },
};

function LoanList({ id, title, empty, loans }: { id: string; title: string; empty: string; loans: StudentLoan[] }) {
  return (
    <section className="panel min-w-0 space-y-4 p-4 sm:p-6" aria-labelledby={id}>
      <h2 id={id} className="text-lg font-semibold text-slate-950">{title}</h2>
      {loans.length === 0 ? <p>{empty}</p> : (
        <ul className="space-y-3">
          {loans.map(loan => {
            const status = statuses[loan.status];
            return (
              <li key={loan.id} className="rounded-lg border border-slate-200 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h3 className={loan.itemName ? "min-w-0 font-semibold wrap-break-word" : "min-w-0 font-semibold break-all"}>
                    {loan.itemName ?? `Equipment ${loan.item_id}`}
                  </h3>
                  <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status.style}`}>{status.label}</span>
                </div>
                <dl className="mt-3 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
                  <div><dt>Checked out</dt><dd><time dateTime={loan.borrowed_at}>{dateTime.format(new Date(loan.borrowed_at))}</time></dd></div>
                  <div><dt>Due</dt><dd><time dateTime={loan.due_date}>{dateTime.format(new Date(loan.due_date))}</time></dd></div>
                  {loan.returned_at && (
                    <div><dt>Returned</dt><dd><time dateTime={loan.returned_at}>{dateTime.format(new Date(loan.returned_at))}</time></dd></div>
                  )}
                </dl>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export default function MyLoans() {
  const [loans, setLoans] = useState<StudentLoan[] | "error" | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/loans/mine", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: unknown = await response.json();
        if (!Array.isArray(data) || !data.every(isStudentLoan)) throw new Error();
        if (!controller.signal.aborted) setLoans(data);
      } catch {
        if (!controller.signal.aborted) setLoans("error");
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-2">
      {loans === null ? <PageStatus>Loading loans...</PageStatus>
        : loans === "error" ? <p className="notice-panel" role="alert">Loans are temporarily unavailable. Please try again later.</p>
        : <>
            <LoanList id="current-loans-heading" title="Current loans" empty="You have no current loans." loans={loans.filter(loan => loan.returned_at === null)} />
            <LoanList id="past-loans-heading" title="Past loans" empty="You have no past loans." loans={loans.filter(loan => loan.returned_at !== null)} />
          </>}
    </div>
  );
}
