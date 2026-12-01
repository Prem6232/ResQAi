import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthContext } from "@/context/authContextStore";
import { WebSocketCtx } from "@/context/webSocketStore";
import { PerimeterPolygon } from "@/components/maps/PerimeterPolygon";
import { notifyOperatingAreaUpdated } from "@/hooks/useOperatingArea";
import { api } from "@/lib/api";

const capturedPolygonPositions: Array<Array<[number, number]>> = [];

vi.mock("react-leaflet", () => ({
  Polygon: ({ positions }: { positions: Array<[number, number]> }) => {
    capturedPolygonPositions.push(positions);
    return <div data-testid="perimeter-polygon">{JSON.stringify(positions)}</div>;
  },
}));

describe("Web Operating Area Live Sync", () => {
  afterEach(() => {
    capturedPolygonPositions.length = 0;
    vi.restoreAllMocks();
  });

  it("updates PerimeterPolygon immediately when Admin saves a new boundary", async () => {
    const getSpy = vi.spyOn(api, "getOperatingArea").mockResolvedValue({
      id: "area-1",
      name: "Initial Grid",
      polygon: [
        [77.3, 23.16],
        [77.53, 23.16],
        [77.53, 23.35],
      ],
      srid: 4326,
      isActive: true,
      createdAt: "2026-12-01T00:00:00Z",
    });

    const authValue = {
      user: {
        id: "op-1",
        name: "Operator",
        email: "op@resqai.org",
        role: "operator",
        activeRole: "operator",
        roles: ["operator"],
      },
    } as unknown as React.ContextType<typeof AuthContext>;

    const wsValue = {
      events: [],
      connected: true,
    } as unknown as React.ContextType<typeof WebSocketCtx>;

    const { getByTestId } = render(
      <AuthContext.Provider value={authValue}>
        <WebSocketCtx.Provider value={wsValue}>
          <PerimeterPolygon />
        </WebSocketCtx.Provider>
      </AuthContext.Provider>
    );

    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));

    act(() => {
      notifyOperatingAreaUpdated({
        id: "area-1",
        name: "Updated Bhopal Perimeter",
        polygon: [
          [77.22, 23.11],
          [77.54, 23.15],
          [77.52, 23.38],
        ],
        srid: 4326,
        isActive: true,
        createdAt: "2026-12-01T05:00:00Z",
      });
    });

    expect(getByTestId("perimeter-polygon").textContent).toBe(
      JSON.stringify([
        [23.11, 77.22],
        [23.15, 77.54],
        [23.38, 77.52],
      ])
    );
  });
});
