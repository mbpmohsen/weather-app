import { scoreLabel } from "./scoringEngine";
import type { ActivityMode, OpenMeteoResponse, RiskCard, RiskLevel, ScoredDay } from "./types";

export const AIR_QUALITY_ENDPOINT = "https://air-quality-api.open-meteo.com/v1/air-quality";

/** The CAMS global forecast reaches 5 days; later days have no air data. */
export const AIR_FORECAST_DAYS = 5;

const LIGHT = ["us_aqi", "pm2_5", "dust"];
const POLLUTANTS = ["pm2_5", "pm10", "nitrogen_dioxide", "ozone", "sulphur_dioxide", "carbon_monoxide"] as const;
const FULL = [
  ...LIGHT,
  "pm10",
  "nitrogen_dioxide",
  "ozone",
  "sulphur_dioxide",
  "carbon_monoxide",
  "aerosol_optical_depth"
];
const FULL_CURRENT = [...FULL, ...POLLUTANTS.map((key) => `us_aqi_${key}`)];

/**
 * `full` adds the per-pollutant breakdown used by City mode. Other modes request three
 * variables only, so the extra call stays small on a slow connection.
 */
export function buildAirQualityUrl(latitude: number, longitude: number, full = false): string {
  const params = new URLSearchParams({
    latitude: `${Math.round(latitude * 1e4) / 1e4}`,
    longitude: `${Math.round(longitude * 1e4) / 1e4}`,
    timezone: "auto", // the API defaults to GMT
    forecast_days: `${AIR_FORECAST_DAYS}`,
    hourly: (full ? FULL : LIGHT).join(","),
    current: (full ? FULL_CURRENT : LIGHT).join(",")
  });
  return `${AIR_QUALITY_ENDPOINT}?${params.toString()}`;
}

export async function fetchAirQuality(url: string, signal?: AbortSignal): Promise<OpenMeteoResponse> {
  const response = await fetch(url, { signal });
  const data = (await response.json()) as OpenMeteoResponse;
  if (!response.ok || data.error) throw new Error(data.reason || "Air quality request failed");
  return data;
}

export type AqiLevel = "good" | "moderate" | "sensitive" | "unhealthy" | "very-unhealthy" | "hazardous";

export interface AqiCategory {
  level: AqiLevel;
  label: string;
  short: string;
  advice: string;
}

/** U.S. EPA AQI bands, as documented by Open-Meteo. */
export function aqiCategory(aqi: number): AqiCategory {
  if (aqi <= 50) return { level: "good", label: "Good", short: "Good", advice: "Air is clean. No limits on outdoor activity." };
  if (aqi <= 100)
    return { level: "moderate", label: "Moderate", short: "Moderate", advice: "Fine for most people. Unusually sensitive people may notice it." };
  if (aqi <= 150)
    return {
      level: "sensitive",
      label: "Unhealthy for sensitive groups",
      short: "Sensitive",
      advice: "Children, older people and anyone with heart or lung trouble should cut back on hard outdoor effort."
    };
  if (aqi <= 200)
    return { level: "unhealthy", label: "Unhealthy", short: "Unhealthy", advice: "Everyone should cut back on hard outdoor effort. A fitted N95/FFP2 mask helps." };
  if (aqi <= 300)
    return { level: "very-unhealthy", label: "Very unhealthy", short: "Very unhealthy", advice: "Avoid outdoor exercise. Keep windows closed and wear an N95/FFP2 mask outside." };
  return { level: "hazardous", label: "Hazardous", short: "Hazardous", advice: "Stay indoors if you can. Any outdoor effort is a health risk." };
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function series(air: OpenMeteoResponse, key: string): Array<number | null> {
  return (air.hourly?.[key] ?? []).map(num);
}

export interface DayAir {
  /** Typical AQI over waking hours (06–22), from now onward for today. */
  aqi: number;
  peak: number;
  category: AqiCategory;
}

export function airForDate(air: OpenMeteoResponse, date: string, now: string | null = null): DayAir | null {
  const times = (air.hourly?.time ?? []) as string[];
  const aqi = series(air, "us_aqi");
  const nowHour = now && now.slice(0, 10) === date ? `${now.slice(0, 13)}:00` : null;
  const pick = (waking: boolean) =>
    times
      .map((time, index) => {
        if (!time.startsWith(date)) return null;
        if (nowHour && time < nowHour) return null;
        const hour = Number(time.slice(11, 13));
        if (waking && (hour < 6 || hour > 22)) return null;
        return aqi[index];
      })
      .filter((value): value is number => value !== null);
  let values = pick(true);
  if (!values.length) values = pick(false);
  if (!values.length) return null;
  const mean = Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  return { aqi: mean, peak: Math.round(Math.max(...values)), category: aqiCategory(mean) };
}

interface AirImpact {
  level: RiskLevel;
  penalty: number;
  cap: number;
}

/**
 * How much the day's air counts against the score.
 * Outdoor modes: a visible warning with a modest penalty, strong only above AQI 150, because the
 * model's coarse grid reads the valley and a trail can climb above the polluted layer.
 * City mode: air is the main factor, so it bites earlier and harder.
 */
export function airImpact(aqi: number, activity: ActivityMode): AirImpact | null {
  if (activity === "city") {
    if (aqi > 300) return { level: "severe", penalty: 60, cap: 15 };
    if (aqi > 200) return { level: "severe", penalty: 50, cap: 30 };
    if (aqi > 150) return { level: "severe", penalty: 40, cap: 50 };
    if (aqi > 100) return { level: "warning", penalty: 20, cap: 65 };
    if (aqi > 50) return { level: "notice", penalty: 5, cap: 100 };
    return null;
  }
  if (aqi > 300) return { level: "severe", penalty: 45, cap: 25 };
  if (aqi > 200) return { level: "severe", penalty: 30, cap: 45 };
  if (aqi > 150) return { level: "severe", penalty: 15, cap: 69 };
  // A day with an air warning is never "Excellent" (85+).
  if (aqi > 100) return { level: "warning", penalty: 5, cap: 84 };
  return null;
}

const dayName = new Intl.DateTimeFormat("en", { weekday: "long", month: "short", day: "numeric" });

function weekdayText(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return dayName.format(new Date(year, month - 1, day));
}

export interface ApplyAirOptions {
  now?: string | null;
  /** Set when the user gave a high point: the reading is for the valley, not the summit. */
  highPoint?: number | null;
}

/** Adds the air-quality risk, mask advice and score adjustment to already-scored days. */
export function applyAirToDays(days: ScoredDay[], air: OpenMeteoResponse | null, activity: ActivityMode, options: ApplyAirOptions = {}): ScoredDay[] {
  if (!air) return days;
  return days.map((day) => {
    const dayAir = airForDate(air, day.date, options.now ?? null);
    if (!dayAir) return { ...day, air: null };
    const summary = { aqi: dayAir.aqi, peak: dayAir.peak, label: dayAir.category.label };
    const impact = airImpact(dayAir.aqi, activity);
    if (!impact) {
      const positives = dayAir.aqi <= 50 ? [...day.positiveFactors, "Clean air"] : day.positiveFactors;
      return { ...day, air: summary, positiveFactors: positives };
    }
    const valleyNote =
      options.highPoint && activity !== "city" ? " This reading is for the valley; air may be cleaner at your high point." : "";
    const detail = `Air quality is ${dayAir.category.label.toLowerCase()} (AQI ${dayAir.aqi}, peak ${dayAir.peak}). ${dayAir.category.advice}${valleyNote}`;
    const gear = dayAir.aqi > 100 ? ["N95/FFP2 mask"] : [];
    const risk: RiskCard = { id: "air-quality", title: "Air quality", level: impact.level, detail, gear };
    const score = Math.round(Math.max(0, Math.min(day.score - impact.penalty, impact.cap)));
    const label = scoreLabel(score);
    const severe = impact.level === "severe";
    return {
      ...day,
      air: summary,
      score,
      label,
      risks: severe ? [risk, ...day.risks] : [...day.risks, risk],
      severeRisks: severe ? [detail, ...day.severeRisks] : day.severeRisks,
      warnings: severe ? day.warnings : [...day.warnings, detail],
      gear: [...new Set([...gear, ...day.gear])].slice(0, 10),
      // If air changed the verdict, the weather-only sentence would contradict the new label.
      summary:
        label !== day.label
          ? `${weekdayText(day.date)}: the weather alone would be ${day.label.toLowerCase()}, but air quality is ${dayAir.category.label.toLowerCase()} (AQI ${dayAir.aqi}).`
          : severe
            ? `${day.summary} Air quality is ${dayAir.category.label.toLowerCase()}.`
            : day.summary
    };
  });
}

export interface AirHour {
  time: string; // "HH:MM"
  aqi: number | null;
  level: AqiLevel | null;
}

export interface PollutantReading {
  key: string;
  label: string;
  value: number | null;
  unit: string;
  aqi: number | null;
}

export interface AirNow {
  aqi: number;
  category: AqiCategory;
  pm25: number | null;
  /** Direction of hourly PM2.5 over the next 3 hours. The AQI itself is a 24 h average and reacts slowly. */
  trend: "rising" | "falling" | "steady" | null;
  headline: string;
  hours: AirHour[];
  cleanest: { start: string; end: string; aqi: number } | null;
  dust: number | null;
  haze: number | null;
  pollutants: PollutantReading[];
  mainPollutant: string | null;
}

const pollutantLabels: Record<string, string> = {
  pm2_5: "PM2.5",
  pm10: "PM10",
  nitrogen_dioxide: "NO₂",
  ozone: "Ozone",
  sulphur_dioxide: "SO₂",
  carbon_monoxide: "CO"
};

export function buildAirNow(air: OpenMeteoResponse, now: string | null, span = 24): AirNow | null {
  const times = (air.hourly?.time ?? []) as string[];
  const current = air.current ?? {};
  const clock = (typeof current.time === "string" ? current.time : now)?.slice(0, 13);
  if (!clock || !times.length) return null;
  const start = times.findIndex((time) => time >= `${clock}:00`);
  if (start < 0) return null;
  const aqiSeries = series(air, "us_aqi");
  const pmSeries = series(air, "pm2_5");
  const aqi = num(current.us_aqi) ?? aqiSeries[start];
  if (aqi === null) return null;

  const hours: AirHour[] = Array.from({ length: Math.min(span, times.length - start) }, (_, offset) => {
    const value = aqiSeries[start + offset];
    return { time: times[start + offset].slice(11, 16), aqi: value === null ? null : Math.round(value), level: value === null ? null : aqiCategory(value).level };
  });

  const pmNow = num(current.pm2_5) ?? pmSeries[start];
  const pmLater = pmSeries[Math.min(start + 3, pmSeries.length - 1)];
  let trend: AirNow["trend"] = null;
  if (pmNow !== null && pmLater !== null) {
    const change = pmLater - pmNow;
    const threshold = Math.max(3, pmNow * 0.15);
    trend = change > threshold ? "rising" : change < -threshold ? "falling" : "steady";
  }

  // Cleanest 3-hour stretch in waking hours.
  let cleanest: AirNow["cleanest"] = null;
  for (let offset = 0; offset + 3 <= hours.length; offset += 1) {
    const slice = hours.slice(offset, offset + 3);
    const firstHour = Number(slice[0].time.slice(0, 2));
    if (firstHour < 6 || firstHour > 20 || slice.some((hour) => hour.aqi === null)) continue;
    const mean = Math.round(slice.reduce((sum, hour) => sum + (hour.aqi as number), 0) / 3);
    if (!cleanest || mean < cleanest.aqi) {
      const endHour = (Number(slice[2].time.slice(0, 2)) + 1) % 24;
      cleanest = { start: slice[0].time, end: `${`${endHour}`.padStart(2, "0")}:00`, aqi: mean };
    }
  }

  const category = aqiCategory(aqi);
  const trendText = trend === "rising" ? ", getting worse" : trend === "falling" ? ", improving" : "";
  const headline =
    cleanest && aqi - cleanest.aqi >= 15
      ? `${category.label}${trendText}. Cleanest air ${cleanest.start}–${cleanest.end} (AQI ${cleanest.aqi}).`
      : `${category.label}${trendText}.`;

  const units = air.current_units ?? air.hourly_units ?? {};
  const pollutants: PollutantReading[] = POLLUTANTS.map((key) => ({
    key,
    label: pollutantLabels[key],
    value: num(current[key]),
    unit: units[key] ?? "μg/m³",
    aqi: num(current[`us_aqi_${key}`])
  })).filter((item) => item.value !== null);
  const ranked = pollutants.filter((item) => item.aqi !== null).sort((a, b) => (b.aqi as number) - (a.aqi as number));

  return {
    aqi: Math.round(aqi),
    category,
    pm25: pmNow,
    trend,
    headline,
    hours,
    cleanest,
    dust: num(current.dust),
    haze: num(current.aerosol_optical_depth),
    pollutants,
    mainPollutant: ranked[0]?.label ?? null
  };
}

/** Plain-language reason from the weather forecast: still, dry air lets pollution build; wind and rain clear it. */
export function airOutlook(forecast: OpenMeteoResponse, now: string | null, span = 24): string | null {
  const times = (forecast.hourly?.time ?? []) as string[];
  if (!now) return null;
  const start = times.findIndex((time) => time >= `${now.slice(0, 13)}:00`);
  if (start < 0) return null;
  const slice = (key: string) =>
    (forecast.hourly?.[key] ?? [])
      .slice(start, start + span)
      .map(num)
      .filter((value): value is number => value !== null);
  const wind = slice("wind_speed_10m");
  const rain = slice("precipitation");
  if (!wind.length) return null;
  const meanWind = wind.reduce((sum, value) => sum + value, 0) / wind.length;
  const totalRain = rain.reduce((sum, value) => sum + value, 0);
  if (totalRain >= 2) return "Rain in the next day should help wash particles out of the air.";
  if (meanWind >= 18) return "Steady wind in the next day should help disperse pollution.";
  if (meanWind < 8) return "Light wind and no rain in the next day: pollution is likely to build up.";
  return "Moderate wind and no rain: expect little change from the weather.";
}

/** Copies air series onto the weather forecast's hourly timeline so the shared charts can plot them. */
export function mergeAirIntoForecast(forecast: OpenMeteoResponse, air: OpenMeteoResponse | null): OpenMeteoResponse {
  const times = (forecast.hourly?.time ?? []) as string[];
  const airTimes = (air?.hourly?.time ?? []) as string[];
  if (!air || !times.length || !airTimes.length) return forecast;
  const index = new Map(airTimes.map((time, position) => [time, position]));
  const hourly = { ...forecast.hourly };
  ["us_aqi", "pm2_5"].forEach((key) => {
    const values = air.hourly?.[key];
    if (!values) return;
    hourly[key] = times.map((time) => {
      const position = index.get(time);
      return position === undefined ? null : values[position] ?? null;
    });
  });
  return { ...forecast, hourly, hourly_units: { ...forecast.hourly_units, us_aqi: "AQI", pm2_5: "μg/m³" } };
}
