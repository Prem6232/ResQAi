import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { CampusBaseMap } from "@/components/maps/CampusBaseMap";
import { LiveResponderMap } from "@/components/maps/LiveResponderMap";
import { CampusBoundaryEditor } from "@/features/admin/components/CampusBoundaryEditor";

const { capturedMapProps, mockMapInstance, mockContainer } = vi.hoisted(() => {
  const container = document.createElement("div");
  return {
    capturedMapProps: [] as Array<Record<string, unknown>>,
    mockContainer: container,
    mockMapInstance: {
      fitBounds: vi.fn(),
      setView: vi.fn(),
      flyTo: vi.fn(),
      invalidateSize: vi.fn(),
      getContainer: () => container,
      getZoom: vi.fn(() => 13),
      setZoom: vi.fn(),
      setZoomAround: vi.fn(),
      mouseEventToContainerPoint: vi.fn((ev: MouseEvent) => ({ x: ev.clientX, y: ev.clientY })),
      touchZoom: { enable: vi.fn() },
      scrollWheelZoom: { enable: vi.fn() },
      dragging: { enable: vi.fn() },
    },
  };
});

vi.mock("react-leaflet", () => ({
  MapContainer: ({
    children,
    ...rest
  }: {
    children?: ReactNode;
    [key: string]: unknown;
  }) => {
    capturedMapProps.push(rest);
    return <div data-testid="leaflet-map">{children}</div>;
  },
  TileLayer: () => null,
  Marker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Popup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Polygon: () => null,
  Polyline: () => null,
  Circle: () => null,
  CircleMarker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Tooltip: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useMap: () => mockMapInstance,
  useMapEvents: () => null,
}));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: "usr-admin-1",
      name: "Admin",
      email: "admin@bhopal.resqai",
      role: "admin",
      activeRole: "admin",
    },
  }),
}));

vi.mock("@/hooks/useLiveEvents", () => ({
  useLiveEvents: () => ({ events: [], connected: true }),
}));

vi.mock("@/lib/api", () => ({
  api: {
    getOperatingArea: vi.fn().mockResolvedValue({
      name: "Bhopal Campus",
      polygon: [
        [77.3, 23.16],
        [77.53, 23.16],
        [77.53, 23.35],
        [77.3, 23.35],
      ],
    }),
    responders: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/features/admin/api/updateCampusBoundaries", () => ({
  getCampusBoundaries: vi.fn().mockResolvedValue({
    name: "Bhopal Metro Grid",
    polygon: [
      [77.3, 23.16],
      [77.53, 23.16],
      [77.53, 23.35],
      [77.3, 23.35],
    ],
  }),
  updateCampusBoundaries: vi.fn(),
}));

describe("Operator and Admin map two-finger pinch zoom", () => {
  beforeEach(() => {
    capturedMapProps.length = 0;
    mockContainer.style.touchAction = "";
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("enables touchZoom and wheel/trackpad pinch zoom on CampusBaseMap (Admin & Operator Analytics)", () => {
    render(<CampusBaseMap height={420} zoom={12} />);

    expect(capturedMapProps[0]).toMatchObject({
      touchZoom: true,
      scrollWheelZoom: true,
      bounceAtZoomLimits: false,
      zoomSnap: 0.25,
    });
    expect(mockMapInstance.touchZoom.enable).toHaveBeenCalledTimes(1);
    expect(mockMapInstance.scrollWheelZoom.enable).toHaveBeenCalledTimes(1);
    expect(mockMapInstance.dragging.enable).toHaveBeenCalledTimes(1);
    expect(mockContainer.style.touchAction).toBe("none");
  });

  it("enables touchZoom and wheel/trackpad pinch zoom on Operator LiveResponderMap", async () => {
    render(<LiveResponderMap mode="control_room" responders={[]} incidents={[]} />);

    await waitFor(() => {
      expect(capturedMapProps[0]).toMatchObject({
        touchZoom: true,
        scrollWheelZoom: true,
        bounceAtZoomLimits: false,
        zoomSnap: 0.25,
      });
    });
    expect(mockMapInstance.touchZoom.enable).toHaveBeenCalledTimes(1);
    expect(mockMapInstance.scrollWheelZoom.enable).toHaveBeenCalledTimes(1);
  });

  it("enables two-finger pinch zoom on Admin CampusBoundaryEditor map", async () => {
    render(<CampusBoundaryEditor />);

    await waitFor(() => {
      expect(capturedMapProps[0]).toMatchObject({
        touchZoom: true,
        scrollWheelZoom: true,
        bounceAtZoomLimits: false,
      });
    });
  });

  it("zooms smoothly around gesture coordinates on WebKit gesturestart/gesturechange", () => {
    render(<CampusBaseMap height={360} />);

    const startEvent = new Event("gesturestart", { cancelable: true });
    mockContainer.dispatchEvent(startEvent);
    expect(startEvent.defaultPrevented).toBe(true);

    const changeEvent = Object.assign(new Event("gesturechange", { cancelable: true }), {
      scale: 2,
      clientX: 180,
      clientY: 220,
    });
    mockContainer.dispatchEvent(changeEvent);

    expect(changeEvent.defaultPrevented).toBe(true);
    expect(mockMapInstance.setZoomAround).toHaveBeenCalledWith(
      { x: 180, y: 220 },
      14,
      { animate: false }
    );
  });
});
