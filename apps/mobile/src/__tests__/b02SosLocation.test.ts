import { afterEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("expo-location", () => ({
  Accuracy: { High: 4, Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  getForegroundPermissionsAsync: jest.fn(async () => ({ status: "denied" })),
  hasServicesEnabledAsync: jest.fn(async () => false),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(async () => null),
  watchPositionAsync: jest.fn(),
}));

import { mobileLocation } from "../services/location";
import { mobileApi } from "../services/api";

describe("B02: Mobile SOS with denied GPS permission never fabricates Bhopal fallback coordinates", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("sends location_unknown instead of 23.2599/77.4126 or source:'gps' when GPS permission is denied", async () => {
    const fix = await mobileLocation.getCurrentLocation();
    expect(fix).toBeNull();
    expect(mobileLocation.getLatestRealFix()).toBeNull();

    const capturedBodies: any[] = [];
    global.fetch = jest.fn(async (_url: any, init: any) => {
      if (init?.body) {
        capturedBodies.push(JSON.parse(init.body));
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: "rep-sos-nogps-1",
          locationLabel: "LOCATION UNKNOWN — Call Citizen",
        }),
      } as any;
    }) as any;

    // Seed auth session cleanly for mobileApi.triggerSOS request
    global.fetch = jest.fn(async (url: any, init: any) => {
      if (String(url).endsWith("/auth/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "test-access-token",
            refresh_token: "test-refresh-token",
            user: { id: "u1", email: "cit@test.in", full_name: "Test Citizen", role: "citizen" },
          }),
        } as any;
      }
      if (init?.body) {
        capturedBodies.push(JSON.parse(init.body));
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({
          id: "rep-sos-nogps-1",
          locationLabel: "LOCATION UNKNOWN — Call Citizen",
        }),
      } as any;
    }) as any;

    await mobileApi.login("cit@test.in", "secret");
    const result = await mobileApi.triggerSOS(mobileLocation.getLatestRealFix());

    expect(capturedBodies).toHaveLength(1);
    const sosBody = capturedBodies[0];
    expect(sosBody.location.source).toBe("unknown");
    expect(sosBody.location.source).not.toBe("gps");
    expect(sosBody.location.location_unknown).toBe(true);
    expect(sosBody.location.lat).toBeUndefined();
    expect(sosBody.location.lng).toBeUndefined();
    expect(JSON.stringify(sosBody)).not.toContain("23.2599");
    expect(JSON.stringify(sosBody)).not.toContain("77.4126");
    expect(result.locationLabel).toContain("LOCATION UNKNOWN");
  });
});
