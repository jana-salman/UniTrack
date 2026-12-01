export function isPastDue(dueTime: number, observedTime: number): boolean {
  return observedTime > dueTime;
}
