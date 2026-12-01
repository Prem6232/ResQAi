import React from "react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, screen, waitFor } from "@testing-library/react-native";
import { mobileApi } from "../services/api";
import { mobileRealtime } from "../services/realtime";
import { useOperatingArea } from "../hooks/useOperatingArea";

function BoundaryProbe() {
  const boundary = useOperatingArea();
  return <Text testID="boundary">{JSON.stringify(boundary)}</Text>;
}

describe("Mobile operating area sync", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    mobileApi.logout();
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it("converts GeoJSON [lng, lat] polygon from /operating-area into [lat, lng] coordinates", async () => {
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).endsWith("/auth/login")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            access_token: "tok-mob",
            refresh_token: "ref-mob",
            user: { id: "u-r1", email: "resp@resqai.org", role: "responder", full_name: "Unit 1" },
          }),
        } as any;
      }
      if (String(url).endsWith("/operating-area")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: "area-1",
            name: "Updated Bhopal Perimeter",
            polygon: [
              [77.22, 23.11],
              [77.53, 23.16],
              [77.53, 23.35],
              [77.2, 23.38],
            ],
          }),
        } as any;
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as any;

    await mobileApi.login("resp@resqai.org", "Pass1234!");
    const poly = await mobileApi.getOperatingArea();
    expect(poly).toEqual([
      [23.11, 77.22],
      [23.16, 77.53],
      [23.35, 77.53],
      [23.38, 77.2],
    ]);
  });

  it("loads /operating-area in useOperatingArea and updates live on operating_area.updated", async () => {
    const handlers: Array<(ev: any) => void> = [];
    jest.spyOn(mobileRealtime, "subscribe").mockImplementation((fn) => {
      handlers.push(fn);
      return () => {
        const idx = handlers.indexOf(fn);
        if (idx >= 0) handlers.splice(idx, 1);
      };
    });

    jest.spyOn(mobileApi, "getOperatingArea").mockResolvedValue([
      [23.12, 77.22],
      [23.16, 77.53],
      [23.35, 77.53],
    ]);

    render(<BoundaryProbe />);

    await waitFor(() => {
      expect(screen.getByTestId("boundary").props.children).toBe(
        JSON.stringify([
          [23.12, 77.22],
          [23.16, 77.53],
          [23.35, 77.53],
        ])
      );
    });

    await act(async () => {
      handlers.forEach((fn) =>
        fn({
          type: "operating_area.updated",
          payload: {
            polygon: [
              [77.2, 23.11],
              [77.55, 23.15],
              [77.55, 23.37],
            ],
          },
        })
      );
    });

    expect(screen.getByTestId("boundary").props.children).toBe(
      JSON.stringify([
        [23.11, 77.2],
        [23.15, 77.55],
        [23.37, 77.55],
      ])
    );
  });
});
