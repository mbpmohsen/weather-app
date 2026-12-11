import { describe, expect, it } from "vitest";
import { codeSeverity, dayRanges, hoursForDay, rangeScale } from "./dayView";
import type { OpenMeteoResponse } from "./types";

const forecast: OpenMeteoResponse = {
  latitude: 35.7,
  longitude: 51.4,
  hourly: {
    time: ["2026-11-20T08:00", "2026-11-20T09:00", "2026-11-20T10:00", "2026-11-20T11:00", "2026-11-21T09:00"],
    temperature_2m: [4, 6, 9, 11, 2],
    weather_code: [1, 61, 3, 0, 71],
    is_day: [1, 1, 1, 1, 1],
    precipitation_probability: [5, 70, 20, 0, 40],
    precipitation: [0, 1.2, 0, 0, 0.4]
  }
};

describe("dayView", () => {
  it("builds hourly cells for one day and marks the best window", () => {
    const cells = hoursForDay(forecast, "2026-11-20", { start: "10:00", end: "12:00", reason: "", score: 0 }, { start: "09:00", end: "10:00", reason: "", score: 0 }, null);
    expect(cells.map((cell) => cell.time)).toEqual(["08:00", "09:00", "10:00", "11:00"]);
    expect(cells.filter((cell) => cell.inBestWindow).map((cell) => cell.time)).toEqual(["10:00", "11:00"]);
    expect(cells.find((cell) => cell.inAvoidWindow)?.time).toBe("09:00");
  });

  it("drops past hours of today and marks the current hour", () => {
    const cells = hoursForDay(forecast, "2026-11-20", null, null, "2026-11-20T10:20");
    expect(cells[0]).toMatchObject({ time: "10:00", isNow: true });
    expect(cells).toHaveLength(2);
  });

  it("derives day ranges from hourly data when daily is missing", () => {
    const [day] = dayRanges(forecast, ["2026-11-20"]);
    expect(day).toEqual({ date: "2026-11-20", min: 4, max: 11, code: 61, rainChance: 70 });
  });

  it("prefers daily values when they exist", () => {
    const withDaily = { ...forecast, daily: { time: ["2026-11-20"], temperature_2m_max: [12], temperature_2m_min: [3], weather_code: [2], precipitation_probability_max: [10] } };
    expect(dayRanges(withDaily, ["2026-11-20"])[0]).toEqual({ date: "2026-11-20", min: 3, max: 12, code: 2, rainChance: 10 });
  });

  it("ranks storms above rain above clear", () => {
    expect(codeSeverity(95)).toBeGreaterThan(codeSeverity(63));
    expect(codeSeverity(63)).toBeGreaterThan(codeSeverity(3));
  });

  it("uses one scale for the whole week", () => {
    expect(rangeScale(dayRanges(forecast, ["2026-11-20", "2026-11-21"]))).toEqual({ low: 2, high: 11 });
    expect(rangeScale([])).toBeNull();
  });
});
