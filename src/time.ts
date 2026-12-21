const dayFormat = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "full" });

export function localToday(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  return ["year", "month", "day"].map(type => parts.find(part => part.type === type)!.value).join("-");
}

export function isWithinOneDayOfLocalToday(isoDate: string, timeZone: string, now = new Date()): boolean {
  // Compare calendar dates at UTC midnight, independent of changes in local UTC offset.
  return Math.abs(Date.parse(isoDate) - Date.parse(localToday(timeZone, now))) <= 86400000;
}

export function formatLocalDay(isoDate: string): string {
  return dayFormat.format(new Date(isoDate + "T12:00:00Z"));
}

export function formatLocalDateTime(iso: string, timeZone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "short", day: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(date);
}
