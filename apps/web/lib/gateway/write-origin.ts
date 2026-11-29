import "server-only";

function normalizeOrigin(value: string | null): string | null {
  // An Origin header contains a scheme and authority only.
  if (value === null || !/^https?:\/\/(?:[a-z0-9.-]+|\[[a-f0-9:.]+\])(?::[0-9]+)?$/i.test(value)) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function isTrustedWriteOrigin(request: Request): boolean {
  const source = normalizeOrigin(request.headers.get("origin"));
  if (source === null) return false;

  const configured = process.env.PUBLIC_WEB_ORIGIN;
  // Standalone Next.js can use the internal listener in request.url behind a port-forward.
  const target = configured === undefined ? new URL(request.url).origin : normalizeOrigin(configured);
  return source === target;
}
