import type { WeatherCurrentResponse } from '../types/analytics';

const OPEN_METEO_DIRECT_URL = 'https://api.open-meteo.com/v1/forecast';
const DIRECT_WEATHER_TIMEOUT_MS = 8_000;

export function mapWmoWeatherCode(weatherCode: number): string {
  if (weatherCode === 0) return 'Clear';
  if (weatherCode === 1 || weatherCode === 2 || weatherCode === 3) return 'Partly Cloudy';
  if (weatherCode === 45 || weatherCode === 48) return 'Fog';
  if (weatherCode >= 51 && weatherCode <= 57) return 'Drizzle';
  if ((weatherCode >= 61 && weatherCode <= 67) || (weatherCode >= 80 && weatherCode <= 82)) {
    return 'Rain';
  }
  if ((weatherCode >= 71 && weatherCode <= 77) || (weatherCode >= 85 && weatherCode <= 86)) {
    return 'Snow';
  }
  if (weatherCode >= 95 && weatherCode <= 99) return 'Thunderstorm';
  return 'Cloudy';
}

export async function fetchWeatherDirectFromOpenMeteo(
  lat: number,
  lon: number,
  signal?: AbortSignal
): Promise<WeatherCurrentResponse> {
  const url = `${OPEN_METEO_DIRECT_URL}?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(
    4
  )}&current=temperature_2m,weather_code&timezone=auto`;

  const controller = new AbortController();
  const onCallerAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => controller.abort(), DIRECT_WEATHER_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Open-Meteo HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      current?: { temperature_2m?: number | null; weather_code?: number | null };
      current_weather?: { temperature?: number | null; weathercode?: number | null };
    };

    const rawTemp = payload.current?.temperature_2m ?? payload.current_weather?.temperature;
    const rawCode = payload.current?.weather_code ?? payload.current_weather?.weathercode;

    if (
      typeof rawTemp !== 'number' ||
      !Number.isFinite(rawTemp) ||
      typeof rawCode !== 'number' ||
      !Number.isFinite(rawCode)
    ) {
      throw new Error('Incomplete Open-Meteo weather response');
    }

    const weatherCode = Math.trunc(rawCode);
    return {
      condition: mapWmoWeatherCode(weatherCode),
      temperature_c: Math.round(rawTemp * 10) / 10,
      weather_code: weatherCode,
    };
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onCallerAbort);
  }
}

function isAuthError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'status' in err &&
    (err as { status?: unknown }).status === 401
  );
}

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true;
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') {
    return true;
  }
  return false;
}

/**
 * Fetch current weather via backend first; if the backend weather proxy is
 * rate-limited or unreachable (e.g. shared cloud egress IP -> 503), fall back
 * seamlessly to Open-Meteo directly from the user's browser.
 */
export async function fetchCurrentWeatherWithFallback(
  lat: number,
  lon: number,
  fetchFromBackend: (endpoint: string, signal?: AbortSignal) => Promise<WeatherCurrentResponse>,
  signal?: AbortSignal
): Promise<WeatherCurrentResponse> {
  try {
    return await fetchFromBackend(`/api/weather/current?lat=${lat}&lon=${lon}`, signal);
  } catch (err: unknown) {
    if (isAbortLikeError(err) || signal?.aborted) {
      throw err;
    }
    if (isAuthError(err)) {
      throw err;
    }
    return fetchWeatherDirectFromOpenMeteo(lat, lon, signal);
  }
}
