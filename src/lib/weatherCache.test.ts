import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ForecastRequest, OpenMeteoResponse } from "./types";
import { getCompatibleForecast, isForecastFresh, makeForecastCacheKey, setCachedForecast } from "./weatherCache";

const request: ForecastRequest = {
  latitude: 35.7,
  longitude: 51.4,
  activity: "hiking",
  forecastDays: 7,
  variables: { current: [], hourly: ["temperature_2m"], daily: [] }
};
const forecast: OpenMeteoResponse = { latitude: 35.7, longitude: 51.4, timezone: "UTC", hourly: { time: ["2026-12-11T00:00"], temperature_2m: [12] } };

describe("compatible forecast cache", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) } });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-11T00:00:00Z"));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reuses a saved sixteen-day request for seven days even after the freshness window expires", () => {
    const key = makeForecastCacheKey({ ...request, forecastDays: 16 });
    setCachedForecast(key, forecast);
    vi.advanceTimersByTime(60 * 60 * 1000);

    const cached = getCompatibleForecast(request);
    expect(cached).toEqual({ key, data: forecast, savedAt: Date.parse("2026-12-11T00:00:00Z") });
    expect(cached && isForecastFresh(cached)).toBe(false);
  });

  it("prefers the freshest compatible result and excludes other locations, elevations, variables and shorter ranges", () => {
    const savedKey = makeForecastCacheKey({ ...request, forecastDays: 16 });
    setCachedForecast(savedKey, forecast);
    vi.advanceTimersByTime(1000);
    setCachedForecast(makeForecastCacheKey(request), forecast);

    expect(getCompatibleForecast(request)?.key).toBe(makeForecastCacheKey(request));
    expect(getCompatibleForecast({ ...request, forecastDays: 16 })?.key).toBe(savedKey);
    expect(getCompatibleForecast({ ...request, latitude: 36 })).toBeNull();
    expect(getCompatibleForecast({ ...request, elevation: 1200 })).toBeNull();
    expect(getCompatibleForecast({ ...request, activity: "city" })).toBeNull();
    expect(getCompatibleForecast({ ...request, variables: { ...request.variables, hourly: ["wind_speed_10m"] } })).toBeNull();
  });

  it("prefers full coverage over a newer partial copy and skips expired forecasts", () => {
    const key = makeForecastCacheKey({ ...request, forecastDays: 16 });
    const dates = Array.from({ length: 16 }, (_, i) => new Date(Date.UTC(2026, 11, 10 + i)).toISOString().slice(0, 10));
    setCachedForecast(key, { ...forecast, daily: { time: dates } });
    vi.advanceTimersByTime(60 * 1000);
    setCachedForecast(makeForecastCacheKey(request), { ...forecast, daily: { time: dates.slice(0, 7) } });
    expect(getCompatibleForecast(request)?.key).toBe(key);
    vi.setSystemTime(new Date("2026-12-27T00:00:00Z"));
    expect(getCompatibleForecast(request)).toBeNull();
  });
});
