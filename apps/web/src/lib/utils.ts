import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function newId(prefix: string) {
  return `${prefix}_${crypto.randomUUID()}`;
}

/**
 * Normalize ISO timestamps from Python/PostgreSQL (which may omit trailing 'Z'
 * when serialized from naive UTC columns) so browser Date always parses UTC
 * accurately before converting to the user's real local clock timezone.
 */
export function normalizeUtcIso(iso: string): string {
  const trimmed = String(iso || "").trim();
  if (!trimmed) return "";
  // Space separator -> T
  let normalized = /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(/\s+/, "T")
    : trimmed;
  // Append Z if ISO datetime lacks explicit timezone designator (Z or +-HH:MM / +-HHMM)
  if (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(normalized)
  ) {
    normalized += "Z";
  }
  return normalized;
}

export function parseUtcDate(iso: string): Date {
  return new Date(normalizeUtcIso(iso));
}

export function formatLocalDateTime(iso: string): string {
  const date = parseUtcDate(iso);
  if (Number.isNaN(date.getTime())) return String(iso || "Unknown time");
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  }).format(date);
}

export function formatRelative(iso: string) {
  const parsedMs = parseUtcDate(iso).getTime();
  if (Number.isNaN(parsedMs)) return "Unknown time";
  const delta = Date.now() - parsedMs;
  if (delta < 60000) return "Just now";
  const mins = Math.round(delta / 60000);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days}d ago`;
}
