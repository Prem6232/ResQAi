import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { mobileApi } from "../services/api";

describe("Mobile responder real OSRM road route guidance", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("fetches multi-point road coordinates and turn steps from /routing/route", async () => {
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).endsWith("/auth/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "resp-token",
            refresh_token: "resp-refresh",
            user: { id: "resp-u1", email: "resp@test.in", full_name: "Responder Unit", role: "responder" },
          }),
        } as any;
      }
      if (String(url).includes("/routing/route?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            coordinates: [
              [23.2599, 77.4126],
              [23.2551, 77.4152],
              [23.2492, 77.4264],
              [23.2332, 77.4343],
            ],
            distanceKm: 5.44,
            durationMinutes: 6,
            source: "osrm_baseline",
            avoidsNarrowRoads: false,
            steps: [
              {
                instruction: "Head south onto Hamidia Road",
                roadName: "Hamidia Road",
                distanceMeters: 420,
                durationSeconds: 36,
              },
            ],
          }),
        } as any;
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as any;

    await mobileApi.login("resp@test.in", "secret");
    const route = await mobileApi.fetchRoute(
      { lat: 23.2599, lng: 77.4126 },
      { lat: 23.2332, lng: 77.4343 },
      "driving"
    );

    expect(route.source).toBe("osrm_baseline");
    expect(route.coordinates).toHaveLength(4);
    expect(route.distanceKm).toBe(5.44);
    expect(route.durationMinutes).toBe(6);
    expect(route.steps?.[0].instruction).toBe("Head south onto Hamidia Road");
  });

  it("degrades cleanly to straight-line coordinates when routing endpoint is unreachable", async () => {
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).endsWith("/auth/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "resp-token",
            refresh_token: "resp-refresh",
            user: { id: "resp-u1", email: "resp@test.in", full_name: "Responder Unit", role: "responder" },
          }),
        } as any;
      }
      throw new Error("Network down");
    }) as any;

    await mobileApi.login("resp@test.in", "secret");
    const route = await mobileApi.fetchRoute(
      { lat: 23.2599, lng: 77.4126 },
      { lat: 23.2332, lng: 77.4343 },
      "driving"
    );

    expect(route.source).toBe("campus_graph");
    expect(route.coordinates).toEqual([
      [23.2599, 77.4126],
      [23.2332, 77.4343],
    ]);
    expect(route.distanceKm).toBeGreaterThan(2);
    expect(route.durationMinutes).toBeGreaterThanOrEqual(1);
  });
});
