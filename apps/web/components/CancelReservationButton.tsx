"use client";

import { useRef, useState } from "react";
import { isReservationCancellation, type StudentReservation } from "@unitrack/contracts";

type Props = {
  reservation: StudentReservation;
  onCancelled: (id: string) => void;
};

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function CancelReservationButton({ reservation, onCancelled }: Props) {
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    if (submitting.current || succeeded || reservation.status !== "confirmed" || reservation.canCancel === false) return;
    const name = reservation.itemName ?? `Equipment ${reservation.item_id}`;
    const start = dateTime.format(new Date(reservation.start_at));
    const end = dateTime.format(new Date(reservation.end_at));
    if (!window.confirm(`Cancel your reservation for ${name} from ${start} to ${end}?`)) return;

    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const result = await fetch(`/api/reservations/${encodeURIComponent(reservation.id)}/cancel`, { method: "POST" });
      const data = await result.json().catch(() => null);
      if (!result.ok || !isReservationCancellation(data) || data.id !== reservation.id) {
        throw new Error(typeof data?.error === "string" ? data.error : "Cancellation could not be verified. Try again.");
      }
      setSucceeded(true);
      onCancelled(data.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Cancellation could not be verified. Try again.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  if (succeeded) return <p className="mt-3 text-sm text-emerald-800" role="status">Reservation cancelled.</p>;
  if (reservation.status !== "confirmed" || reservation.canCancel === false) return null;
  return (
    <div className="mt-3 space-y-2">
      <button type="button" className="action-secondary text-sm" onClick={cancel} disabled={pending}>
        {pending ? "Cancelling…" : "Cancel Reservation"}
      </button>
      {error && <p className="text-sm text-red-800" role="alert">{error}</p>}
    </div>
  );
}
