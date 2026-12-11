import type { Coordinates, ForecastRequest, OpenMeteoResponse } from "./types";
import { forecastDates, forecastLocalDate } from "./dateRanges";
import { normalizeSelection } from "./weatherVariableRegistry";

const FORECAST_PREFIX = "trailwise:forecast:";
const RECENT_LOCATIONS_KEY = "trailwise:recent-locations";
const CUSTOM_PRESET_KEY = "trailwise:custom-preset";
const FORECAST_TTL_MS = 30 * 60 * 1000;
const MAX_RECENT_LOCATIONS = 6;

export interface CachedForecast {
  data: OpenMeteoResponse;
  savedAt: number;
  key: string;
}

export interface RecentLocation extends Coordinates {
  label: string;
  savedAt: number;
}

function canUseStorage(): boolean {
  return typeof window !== "undefined" && "localStorage" in window;
}

export function makeForecastCacheKey(request: ForecastRequest): string {
  const variables = normalizeSelection(request.variables);
  return [
    request.latitude.toFixed(4),
    request.longitude.toFixed(4),
    request.activity,
    request.forecastDays,
    request.elevation ?? "",
    variables.current.join("."),
    variables.hourly.join("."),
    variables.daily.join(".")
  ].join("|");
}

export function getCachedForecast(key: string, allowStale = false): CachedForecast | null {
  if (!canUseStorage()) return null;
  try {
    const raw = window.localStorage.getItem(`${FORECAST_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedForecast;
    if (!parsed?.data || !Number.isFinite(parsed.savedAt)) return null;
    return allowStale || isForecastFresh(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function isForecastFresh(forecast: CachedForecast): boolean {
  return Date.now() - forecast.savedAt < FORECAST_TTL_MS;
}

export function getCompatibleForecast(request: ForecastRequest): CachedForecast | null {
  const now = new Date();
  let best: CachedForecast | null = null;
  let bestCoverage = 0;
  for (let forecastDays = request.forecastDays; forecastDays <= 16; forecastDays++) {
    const candidate = getCachedForecast(makeForecastCacheKey({ ...request, forecastDays }), true);
    if (!candidate) continue;
    const today = forecastLocalDate(candidate.data, now);
    const coverage = Math.min(request.forecastDays, forecastDates(candidate.data).filter((date) => date >= today).length);
    if (coverage > bestCoverage || (coverage === bestCoverage && best && candidate.savedAt > best.savedAt)) {
      best = candidate;
      bestCoverage = coverage;
    }
  }
  return best;
}

export function setCachedForecast(key: string, data: OpenMeteoResponse): void {
  if (!canUseStorage()) return;
  const payload: CachedForecast = { key, data, savedAt: Date.now() };
  try {
    window.localStorage.setItem(`${FORECAST_PREFIX}${key}`, JSON.stringify(payload));
  } catch {
    // Storage can be unavailable in private browsing or full quota situations.
  }
}

export function getRecentLocations(): RecentLocation[] {
  if (!canUseStorage()) return [];
  try {
    return JSON.parse(window.localStorage.getItem(RECENT_LOCATIONS_KEY) || "[]") as RecentLocation[];
  } catch {
    return [];
  }
}

export function addRecentLocation(location: Coordinates, name?: string): RecentLocation[] {
  if (!canUseStorage()) return [];
  const previous = getRecentLocations();
  // Keep a place name we already know for this spot when the new entry has none.
  const known = previous.find((recent) => Math.abs(recent.lat - location.lat) <= 0.0001 && Math.abs(recent.lng - location.lng) <= 0.0001);
  const label = name || (known && !/^-?\d/.test(known.label) ? known.label : `${location.lat.toFixed(4)}, ${location.lng.toFixed(4)}`);
  const next: RecentLocation[] = [
    { lat: location.lat, lng: location.lng, label, savedAt: Date.now() },
    ...previous.filter((recent) => Math.abs(recent.lat - location.lat) > 0.0001 || Math.abs(recent.lng - location.lng) > 0.0001)
  ].slice(0, MAX_RECENT_LOCATIONS);
  try {
    window.localStorage.setItem(RECENT_LOCATIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage failures; recent locations are an enhancement.
  }
  return next;
}

export function getCustomPreset(): string[] {
  if (!canUseStorage()) return [];
  try {
    return JSON.parse(window.localStorage.getItem(CUSTOM_PRESET_KEY) || "[]") as string[];
  } catch {
    return [];
  }
}

export function saveCustomPreset(variableIds: string[]): void {
  if (!canUseStorage()) return;
  try {
    window.localStorage.setItem(CUSTOM_PRESET_KEY, JSON.stringify([...new Set(variableIds)].sort()));
  } catch {
    // Ignore storage failures.
  }
}
