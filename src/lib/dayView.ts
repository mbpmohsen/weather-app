import type { OpenMeteoResponse, TimeWindow } from "./types";

/** Presentation helpers for the week list and the hourly strip. Pure, no network. */

export interface HourCell {
  /** local "HH:MM" */
  time: string;
  temperature: number | null;
  code: number | null;
  isDay: boolean;
  probability: number | null;
  precipitation: number | null;
  inBestWindow: boolean;
  inAvoidWindow: boolean;
  isNow: boolean;
}

export interface DayRange {
  date: string;
  min: number | null;
  max: number | null;
  /** Most significant weather code during daylight (what the day "looks like"). */
  code: number | null;
  rainChance: number | null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function series(forecast: OpenMeteoResponse, scope: "hourly" | "daily", key: string): Array<number | string | null> {
  return (forecast[scope]?.[key] as Array<number | string | null> | undefined) ?? [];
}

function inWindow(time: string, window: TimeWindow | null): boolean {
  if (!window) return false;
  // "24:00" or an end that wraps is treated as end of day.
  const end = window.end <= window.start ? "24:00" : window.end;
  return time >= window.start && time < end;
}

/** Codes ranked by how much they matter to someone outdoors (storm > snow > rain > fog > cloud > clear). */
export function codeSeverity(code: number | null): number {
  if (code === null) return -1;
  if (code >= 95) return 9;
  if (code >= 71 && code <= 86 && code !== 80 && code !== 81 && code !== 82) return 8;
  if (code >= 80 && code <= 82) return 7;
  if (code >= 61 && code <= 67) return 7;
  if (code >= 51 && code <= 57) return 6;
  if (code === 45 || code === 48) return 5;
  return code; // 0..3
}

export function hoursForDay(
  forecast: OpenMeteoResponse,
  date: string,
  best: TimeWindow | null,
  avoid: TimeWindow | null,
  now: string | null
): HourCell[] {
  const times = series(forecast, "hourly", "time") as string[];
  const temps = series(forecast, "hourly", "temperature_2m");
  const codes = series(forecast, "hourly", "weather_code");
  const day = series(forecast, "hourly", "is_day");
  const prob = series(forecast, "hourly", "precipitation_probability");
  const precip = series(forecast, "hourly", "precipitation");
  const nowHour = now ? now.slice(0, 13) : null;
  const cells: HourCell[] = [];
  times.forEach((stamp, index) => {
    if (typeof stamp !== "string" || !stamp.startsWith(date)) return;
    // Today: start from the current hour, the past is noise.
    if (nowHour && stamp.slice(0, 10) === nowHour.slice(0, 10) && stamp.slice(0, 13) < nowHour) return;
    const time = stamp.slice(11, 16);
    const isDayValue = num(day[index]);
    cells.push({
      time,
      temperature: num(temps[index]),
      code: num(codes[index]),
      isDay: isDayValue === null ? time >= "06:00" && time < "19:00" : isDayValue === 1,
      probability: num(prob[index]),
      precipitation: num(precip[index]),
      inBestWindow: inWindow(time, best),
      inAvoidWindow: inWindow(time, avoid),
      isNow: nowHour !== null && stamp.slice(0, 13) === nowHour
    });
  });
  return cells;
}

export function dayRanges(forecast: OpenMeteoResponse, dates: string[]): DayRange[] {
  const dailyTimes = series(forecast, "daily", "time") as string[];
  const dMax = series(forecast, "daily", "temperature_2m_max");
  const dMin = series(forecast, "daily", "temperature_2m_min");
  const dCode = series(forecast, "daily", "weather_code");
  const dProb = series(forecast, "daily", "precipitation_probability_max");
  const hTimes = series(forecast, "hourly", "time") as string[];
  const hTemp = series(forecast, "hourly", "temperature_2m");
  const hCode = series(forecast, "hourly", "weather_code");
  const hProb = series(forecast, "hourly", "precipitation_probability");
  const hDay = series(forecast, "hourly", "is_day");

  return dates.map((date) => {
    const d = dailyTimes.indexOf(date);
    let min = d >= 0 ? num(dMin[d]) : null;
    let max = d >= 0 ? num(dMax[d]) : null;
    let code = d >= 0 ? num(dCode[d]) : null;
    let rainChance = d >= 0 ? num(dProb[d]) : null;

    if (min === null || max === null || code === null || rainChance === null) {
      let hMin: number | null = null;
      let hMax: number | null = null;
      let hWorst: number | null = null;
      let hRain: number | null = null;
      hTimes.forEach((stamp, index) => {
        if (typeof stamp !== "string" || !stamp.startsWith(date)) return;
        const t = num(hTemp[index]);
        if (t !== null) {
          hMin = hMin === null ? t : Math.min(hMin, t);
          hMax = hMax === null ? t : Math.max(hMax, t);
        }
        const daylight = num(hDay[index]);
        const hour = stamp.slice(11, 13);
        const isDaylight = daylight === null ? hour >= "07" && hour < "19" : daylight === 1;
        const c = num(hCode[index]);
        if (isDaylight && c !== null && codeSeverity(c) > codeSeverity(hWorst)) hWorst = c;
        const p = num(hProb[index]);
        if (p !== null) hRain = hRain === null ? p : Math.max(hRain, p);
      });
      min ??= hMin;
      max ??= hMax;
      code ??= hWorst;
      rainChance ??= hRain;
    }
    return { date, min, max, code, rainChance };
  });
}

/** Shared scale for the range bars, so bars are comparable across the week. */
export function rangeScale(ranges: DayRange[]): { low: number; high: number } | null {
  const values = ranges.flatMap((range) => [range.min, range.max]).filter((value): value is number => value !== null);
  if (!values.length) return null;
  const low = Math.floor(Math.min(...values));
  const high = Math.ceil(Math.max(...values));
  return { low, high: high === low ? low + 1 : high };
}
