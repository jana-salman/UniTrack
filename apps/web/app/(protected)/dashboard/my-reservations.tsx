"use client";

import { useEffect, useState } from "react";
import { isStudentReservation, type StudentReservation } from "@unitrack/contracts";
import { CancelReservationButton } from "@/components/CancelReservationButton";

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const statuses = {
  pending: { label: "Pending", style: "bg-amber-100 text-amber-900" },
  confirmed: { label: "Confirmed", style: "bg-blue-100 text-blue-900" },
  cancelled: { label: "Cancelled", style: "bg-red-100 text-red-900" },
  fulfilled: { label: "Fulfilled", style: "bg-emerald-100 text-emerald-900" },
  expired: { label: "Expired", style: "bg-slate-100 text-slate-800" },
};

export default function MyReservations() {
  const [reservations, setReservations] = useState<StudentReservation[] | "error" | null>(null);
  const [revision, setRevision] = useState(0);

  function onCancelled(id: string) {
    setReservations(rows => Array.isArray(rows)
      ? rows.map(row => row.id === id ? { ...row, status: "cancelled" } : row)
      : rows);
    setRevision(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/reservations", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error();
        const data: unknown = await response.json();
        if (!Array.isArray(data) || !data.every(isStudentReservation)) throw new Error();
        if (!controller.signal.aborted) setReservations(data);
      } catch {
        if (!controller.signal.aborted) setReservations(rows => rows ?? "error");
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  return (
    <section className="mt-6 space-y-4 rounded-xl border border-slate-200 bg-white p-6" aria-labelledby="my-reservations-heading">
      <h2 id="my-reservations-heading" className="text-lg font-semibold text-slate-950">My Reservations</h2>
      {reservations === null ? <p role="status">Loading reservations…</p>
        : reservations === "error" ? <p role="alert">Reservations are temporarily unavailable. Please try again later.</p>
        : reservations.length === 0 ? <p>You have no reservations yet.</p>
        : (
          <ul className="space-y-3">
            {reservations.map(reservation => {
              const status = statuses[reservation.status];
              return (
                <li key={reservation.id} className="rounded-lg border border-slate-200 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h3 className="break-all font-semibold text-slate-950">{reservation.itemName ?? `Equipment ${reservation.item_id}`}</h3>
                    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${status.style}`}>{status.label}</span>
                  </div>
                  <p className="mt-2 text-sm text-slate-700">
                    Starts <time dateTime={reservation.start_at}>{dateTime.format(new Date(reservation.start_at))}</time>
                    {" · Ends "}<time dateTime={reservation.end_at}>{dateTime.format(new Date(reservation.end_at))}</time>
                  </p>
                  <CancelReservationButton reservation={reservation} onCancelled={onCancelled} />
                </li>
              );
            })}
          </ul>
        )}
    </section>
  );
}
