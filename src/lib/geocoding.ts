import type { Coordinates } from "./types";

/**
 * Place search through the Open-Meteo Geocoding API.
 * A search answer is ~1–3 KB, against ~300–600 KB of map tiles, so this is the
 * cheap way to pick a place on a weak connection.
 */
export interface Place extends Coordinates {
  id: number;
  name: string;
  /** "Tehran Province, Iran" */
  context: string;
  elevation?: number;
}

interface GeocodingResult {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  elevation?: number;
  country?: string;
  admin1?: string;
  admin2?: string;
}

const CACHE_PREFIX = "trailwise:geo:";
const CACHE_MAX_AGE = 30 * 24 * 60 * 60 * 1000;

export function buildGeocodingUrl(query: string, language = "en", count = 6): string {
  const params = new URLSearchParams({ name: query.trim(), count: String(count), language, format: "json" });
  return `https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`;
}

export function toPlaces(data: { results?: GeocodingResult[] } | null | undefined): Place[] {
  return (data?.results ?? [])
    .filter((item) => Number.isFinite(item.latitude) && Number.isFinite(item.longitude) && item.name)
    .map((item) => ({
      id: item.id,
      name: item.name,
      lat: Math.round(item.latitude * 100_000) / 100_000,
      lng: Math.round(item.longitude * 100_000) / 100_000,
      elevation: typeof item.elevation === "number" ? item.elevation : undefined,
      context: [item.admin1 && item.admin1 !== item.name ? item.admin1 : null, item.country].filter(Boolean).join(", ")
    }));
}

/** Persian or Arabic script → ask the API for Persian names so results read naturally. */
export function guessLanguage(query: string): string {
  return /[؀-ۿ]/.test(query) ? "fa" : "en";
}

function readCache(key: string): Place[] | null {
  try {
    const raw = window.localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at: number; places: Place[] };
    return Date.now() - parsed.at < CACHE_MAX_AGE ? parsed.places : null;
  } catch {
    return null;
  }
}

function writeCache(key: string, places: Place[]) {
  try {
    window.localStorage.setItem(CACHE_PREFIX + key, JSON.stringify({ at: Date.now(), places }));
  } catch {
    // Search still works without the cache.
  }
}

export async function searchPlaces(query: string, signal?: AbortSignal): Promise<Place[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  const language = guessLanguage(trimmed);
  const key = `${language}:${trimmed.toLowerCase()}`;
  const cached = typeof window !== "undefined" ? readCache(key) : null;
  if (cached) return cached;
  const response = await fetch(buildGeocodingUrl(trimmed, language), { signal });
  if (!response.ok) throw new Error(`Search failed (${response.status})`);
  const places = toPlaces(await response.json());
  if (typeof window !== "undefined") writeCache(key, places);
  return places;
}
