const fullDate = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const shortDate = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", timeZone: "UTC" });

export function formatDisplayDate(value: string, { includeYear = true, timeZone }: {
  includeYear?: boolean;
  timeZone?: string;
} = {}): string {
  const calendar = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(value);
  if (calendar) {
    const date = new Date(`${calendar[1]}-${calendar[2]}-${calendar[3]}T00:00:00Z`);
    if (!Number.isFinite(date.getTime())) return value;
    const label = (includeYear ? fullDate : shortDate).format(date);
    return calendar[4] ? `${label} ${calendar[4]}` : label;
  }

  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: includeYear ? "numeric" : undefined,
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone,
  }).format(date);
}
