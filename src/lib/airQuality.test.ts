import { describe, expect, it } from "vitest";
import { airForDate, airImpact, airOutlook, applyAirToDays, aqiCategory, buildAirNow, buildAirQualityUrl, mergeAirIntoForecast } from "./airQuality";
import { scoreForecast } from "./scoringEngine";
import type { OpenMeteoResponse, ScoredDay } from "./types";

const date = "2026-11-15";
const time = Array.from({ length: 48 }, (_, i) => `${i < 24 ? date : "2026-11-16"}T${`${i % 24}`.padStart(2, "0")}:00`);

function air(aqi: (index: number) => number, current: Record<string, number | string> = {}): OpenMeteoResponse {
  return {
    latitude: 35.83,
    longitude: 50.99,
    current: { time: `${date}T09:00`, ...current },
    hourly: { time, us_aqi: time.map((_, i) => aqi(i)), pm2_5: time.map((_, i) => aqi(i) / 3) }
  };
}

function day(score: number, activity: ScoredDay["activity"] = "hiking"): ScoredDay {
  return { date, activity, score, label: "Excellent", positiveFactors: [], warnings: [], severeRisks: [], risks: [], bestWindow: null, avoidWindow: null, gear: ["Water"], summary: "Looks excellent.", details: "" };
}

describe("air quality request", () => {
  it("asks for three variables in the light request and local time", () => {
    const url = new URL(buildAirQualityUrl(35.8327, 50.9915));
    expect(url.host).toBe("air-quality-api.open-meteo.com");
    expect(url.searchParams.get("hourly")).toBe("us_aqi,pm2_5,dust");
    expect(url.searchParams.get("timezone")).toBe("auto");
    expect(url.searchParams.get("forecast_days")).toBe("5");
  });
  it("adds the pollutant breakdown for City mode", () => {
    const url = new URL(buildAirQualityUrl(35.8327, 50.9915, true));
    expect(url.searchParams.get("current")).toContain("us_aqi_pm2_5");
    expect(url.searchParams.get("hourly")).toContain("nitrogen_dioxide");
  });
});

describe("AQI bands", () => {
  it("follows the U.S. EPA categories", () => {
    expect(aqiCategory(50).level).toBe("good");
    expect(aqiCategory(51).level).toBe("moderate");
    expect(aqiCategory(101).level).toBe("sensitive");
    expect(aqiCategory(151).level).toBe("unhealthy");
    expect(aqiCategory(201).level).toBe("very-unhealthy");
    expect(aqiCategory(301).level).toBe("hazardous");
  });
});

describe("air in the day score", () => {
  it("leaves a hiking score alone when air is moderate", () => {
    const [result] = applyAirToDays([day(90)], air(() => 80), "hiking");
    expect(result.score).toBe(90);
    expect(result.air?.aqi).toBe(80);
    expect(result.risks).toHaveLength(0);
  });

  it("warns with a small penalty for hiking at AQI 101–150", () => {
    const [result] = applyAirToDays([day(90)], air(() => 130), "hiking");
    expect(result.score).toBe(84);
    expect(result.label).toBe("Good");
    expect(result.summary).toContain("weather alone would be excellent");
    expect(result.risks[0]).toMatchObject({ id: "air-quality", level: "warning" });
    expect(result.gear).toContain("N95/FFP2 mask");
  });

  it("never lets a hiking day read Good when air is unhealthy", () => {
    const [result] = applyAirToDays([day(100)], air(() => 170), "hiking");
    expect(result.score).toBeLessThan(70);
    expect(result.risks[0].level).toBe("severe");
    expect(result.summary).toContain("unhealthy");
  });

  it("is stricter in City mode than in outdoor modes", () => {
    const [city] = applyAirToDays([day(95, "city")], air(() => 130), "city");
    const [hike] = applyAirToDays([day(95)], air(() => 130), "hiking");
    expect(city.score).toBeLessThan(hike.score);
    expect(airImpact(170, "city")!.cap).toBeLessThan(airImpact(170, "hiking")!.cap);
  });

  it("says the reading is for the valley when a high point is set", () => {
    const [result] = applyAirToDays([day(90)], air(() => 170), "hiking", { highPoint: 3200 });
    expect(result.risks[0].detail).toContain("valley");
  });

  it("marks days beyond the air forecast as having no data and keeps their score", () => {
    const later = { ...day(88), date: "2026-11-25" };
    const [result] = applyAirToDays([later], air(() => 250), "hiking");
    expect(result.air).toBeNull();
    expect(result.score).toBe(88);
  });

  it("for today, ignores polluted hours that already passed", () => {
    const morningSmog = air((i) => (i < 12 ? 220 : 60));
    expect(airForDate(morningSmog, date)!.aqi).toBeGreaterThan(100);
    expect(airForDate(morningSmog, date, `${date}T13:10`)!.aqi).toBe(60);
  });
});

describe("air now", () => {
  it("reports the level, the trend and the cleanest window", () => {
    const now = buildAirNow(
      air((i) => (i >= 14 && i <= 17 ? 60 : 160), { us_aqi: 160, pm2_5: 70, us_aqi_pm2_5: 160, us_aqi_ozone: 40, ozone: 50 }),
      `${date}T09:00`
    )!;
    expect(now.category.level).toBe("unhealthy");
    expect(now.cleanest).toMatchObject({ start: "14:00", end: "17:00", aqi: 60 });
    expect(now.headline).toContain("Cleanest air 14:00–17:00");
    expect(now.mainPollutant).toBe("PM2.5");
    expect(now.hours).toHaveLength(24);
  });

  it("detects rising particles", () => {
    const now = buildAirNow(air((i) => 60 + i * 12, { us_aqi: 90, pm2_5: 30 }), `${date}T09:00`)!;
    expect(now.trend).toBe("rising");
  });
});

describe("weather link", () => {
  const forecast = (wind: number, rain: number): OpenMeteoResponse => ({
    latitude: 0,
    longitude: 0,
    hourly: { time, wind_speed_10m: time.map(() => wind), precipitation: time.map(() => rain) }
  });
  it("explains build-up and clearing", () => {
    expect(airOutlook(forecast(4, 0), `${date}T09:00`)).toContain("build up");
    expect(airOutlook(forecast(4, 0.5), `${date}T09:00`)).toContain("Rain");
    expect(airOutlook(forecast(25, 0), `${date}T09:00`)).toContain("wind");
  });
  it("aligns air series to the weather timeline for charts", () => {
    const merged = mergeAirIntoForecast({ latitude: 0, longitude: 0, hourly: { time: [time[1], "2026-12-01T00:00"] } }, air((i) => i));
    expect(merged.hourly!.us_aqi).toEqual([1, null]);
  });
});

describe("City mode scoring", () => {
  it("does not punish evening hours or call the day over after dark", () => {
    const hourly = {
      time: time.slice(0, 24),
      temperature_2m: time.slice(0, 24).map(() => 16),
      apparent_temperature: time.slice(0, 24).map(() => 16),
      precipitation: time.slice(0, 24).map(() => 0),
      precipitation_probability: time.slice(0, 24).map(() => 5),
      weather_code: time.slice(0, 24).map(() => 1),
      wind_gusts_10m: time.slice(0, 24).map(() => 12),
      is_day: time.slice(0, 24).map((_, h) => (h >= 6 && h < 17 ? 1 : 0))
    };
    const forecast: OpenMeteoResponse = { latitude: 0, longitude: 0, hourly, daily: { time: [date] } };
    const [city] = scoreForecast(forecast, "city", undefined, `${date}T18:30`);
    const [hike] = scoreForecast(forecast, "hiking", undefined, `${date}T18:30`);
    expect(hike.summary).toContain("Daylight is over");
    expect(city.summary).not.toContain("Daylight is over");
    expect(city.score).toBeGreaterThanOrEqual(80);
  });
});
