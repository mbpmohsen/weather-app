import type { DateRangeSelection, OpenMeteoResponse } from "./types";

export const dateRangeOptions: Array<{ id: DateRangeSelection["id"]; label: string; forecastDays: number }> = [
  { id: "today", label: "Today", forecastDays: 1 },
  { id: "tomorrow", label: "Tomorrow", forecastDays: 2 },
  { id: "weekend", label: "Weekend", forecastDays: 7 },
  { id: "next7", label: "Next 7 days", forecastDays: 7 },
  { id: "next16", label: "Next 16 days", forecastDays: 16 },
  { id: "custom", label: "Custom", forecastDays: 16 }
];

export function forecastDaysForRange(range: DateRangeSelection): number {
  return dateRangeOptions.find((option) => option.id === range.id)?.forecastDays ?? 7;
}

function ymd(date: Date): string {
  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function forecastLocalDate(forecast: OpenMeteoResponse, now = new Date()): string {
  if (forecast.timezone) {
    try {
      return new Intl.DateTimeFormat("sv-SE", { timeZone: forecast.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    } catch {
      // Older cached forecasts can use a timezone abbreviation instead of an IANA zone.
    }
  }
  const offset = forecast.utc_offset_seconds;
  return typeof offset === "number" ? new Date(now.getTime() + offset * 1000).toISOString().slice(0, 10) : ymd(now);
}

export function forecastDates(forecast: OpenMeteoResponse): string[] {
  const daily = (forecast.daily?.time ?? []) as string[];
  if (daily.length) return daily;
  const hourly = (forecast.hourly?.time ?? []) as string[];
  return [...new Set(hourly.map((time) => time.slice(0, 10)))];
}

export type WeekendPreset = "thu-fri" | "fri-sat" | "sat-sun";

export const weekendPresets: Array<{ id: WeekendPreset; label: string; days: number[] }> = [
  { id: "thu-fri", label: "Thu–Fri", days: [4, 5] },
  { id: "fri-sat", label: "Fri–Sat", days: [5, 6] },
  { id: "sat-sun", label: "Sat–Sun", days: [6, 0] }
];

const thuFriZones = new Set(["Asia/Tehran", "Asia/Kabul"]);
const friSatZones = new Set([
  "Asia/Riyadh", "Asia/Dubai", "Asia/Qatar", "Asia/Bahrain", "Asia/Kuwait", "Asia/Muscat",
  "Asia/Baghdad", "Asia/Amman", "Africa/Cairo", "Asia/Jerusalem", "Asia/Dhaka", "Africa/Algiers", "Africa/Tripoli", "Africa/Khartoum"
]);

/** Weekend days follow local custom: Thu–Fri in Iran, Fri–Sat in much of the Middle East, Sat–Sun elsewhere. */
export function defaultWeekend(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): WeekendPreset {
  if (thuFriZones.has(timeZone)) return "thu-fri";
  if (friSatZones.has(timeZone)) return "fri-sat";
  return "sat-sun";
}

export function filterDatesForRange(
  dates: string[],
  range: DateRangeSelection,
  now: Date | string = new Date(),
  weekend: WeekendPreset = defaultWeekend()
): string[] {
  const today = typeof now === "string" ? now : ymd(now);
  if (range.id === "next7" || range.id === "next16") {
    return dates.filter((date) => date >= today).slice(0, forecastDaysForRange(range));
  }

  if (range.id === "today") {
    return dates.filter((date) => date === today);
  }

  if (range.id === "tomorrow") {
    const next = new Date(`${today}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    const tomorrow = next.toISOString().slice(0, 10);
    return dates.filter((date) => date === tomorrow);
  }

  if (range.id === "custom" && range.startDate && range.endDate) {
    return dates.filter((date) => date >= range.startDate! && date <= range.endDate!);
  }

  if (range.id === "weekend") {
    const weekendDays = weekendPresets.find((preset) => preset.id === weekend)?.days ?? [6, 0];
    return dates.filter((date) => {
      if (date < today) return false;
      const [year, month, day] = date.split("-").map(Number);
      const weekday = new Date(year, month - 1, day).getDay();
      return weekendDays.includes(weekday);
    }).slice(0, 2);
  }

  return dates;
}
