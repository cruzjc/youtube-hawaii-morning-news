import type { RunWindow } from "../types";

const DAY_MS = 24 * 60 * 60 * 1000;

function hawaiiDatePart(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Pacific/Honolulu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function hawaiiDateTimeParts(date: Date): { year: number; month: number; day: number; hour: number; minute: number } {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Pacific/Honolulu",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
  const map = Object.fromEntries(
    formatter
      .formatToParts(date)
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );

  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute)
  };
}

export function parseRunTime(runTimeHst: string): { hour: number; minute: number } {
  const [hour, minute] = runTimeHst.split(":").map(Number);
  if (
    Number.isNaN(hour) ||
    Number.isNaN(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    throw new Error(`Invalid Honolulu run time: ${runTimeHst}`);
  }

  return { hour, minute };
}

function buildUtcDateFromHonolulu(parts: { year: number; month: number; day: number; hour: number; minute: number }): Date {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour + 10, parts.minute, 0, 0));
}

export function computeRunWindow(runTimeHst: string, now = new Date()): RunWindow {
  const { hour, minute } = parseRunTime(runTimeHst);
  const local = hawaiiDateTimeParts(now);
  let end = buildUtcDateFromHonolulu({
    year: local.year,
    month: local.month,
    day: local.day,
    hour,
    minute
  });

  if (now.getTime() < end.getTime()) {
    end = new Date(end.getTime() - DAY_MS);
  }

  const start = new Date(end.getTime() - DAY_MS);
  const nextRun = new Date(end.getTime() + DAY_MS);

  return {
    runKey: hawaiiDatePart(end),
    windowStartIso: start.toISOString(),
    windowEndIso: end.toISOString(),
    playlistDateLabel: hawaiiDatePart(end),
    nextRunIso: nextRun.toISOString()
  };
}

export function makeCronExpression(runTimeHst: string): string {
  const { hour, minute } = parseRunTime(runTimeHst);
  return `${minute} ${hour} * * *`;
}

export function formatNextRun(nextRunIso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "Pacific/Honolulu",
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(nextRunIso));
}
