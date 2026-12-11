import { describe, expect, it } from "vitest";
import { buildGeocodingUrl, guessLanguage, toPlaces } from "./geocoding";

describe("geocoding", () => {
  it("builds a small search request", () => {
    const url = new URL(buildGeocodingUrl("  Darband "));
    expect(url.host).toBe("geocoding-api.open-meteo.com");
    expect(url.searchParams.get("name")).toBe("Darband");
    expect(url.searchParams.get("count")).toBe("6");
  });

  it("asks for Persian names when the query is Persian", () => {
    expect(guessLanguage("دربند")).toBe("fa");
    expect(guessLanguage("Tochal")).toBe("en");
  });

  it("maps results and drops broken rows", () => {
    const places = toPlaces({
      results: [
        { id: 1, name: "Tehran", latitude: 35.694389, longitude: 51.421509, admin1: "Tehran", country: "Iran", elevation: 1178 },
        { id: 2, name: "", latitude: 1, longitude: 2 },
        { id: 3, name: "Darband", latitude: Number.NaN, longitude: 51 }
      ]
    });
    expect(places).toEqual([{ id: 1, name: "Tehran", lat: 35.69439, lng: 51.42151, elevation: 1178, context: "Iran" }]);
  });

  it("handles an empty answer", () => {
    expect(toPlaces({})).toEqual([]);
    expect(toPlaces(null)).toEqual([]);
  });
});
