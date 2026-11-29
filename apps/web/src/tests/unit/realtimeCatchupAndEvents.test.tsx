import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useWebSocket } from "@/hooks/useWebSocket";
import { OperatorCommandCenter } from "@/pages/operator/OperatorCommandCenter";
import type { WsEvent } from "@/types/websocket";

const { mockApi, mockPushToast, mockLiveState } = vi.hoisted(() => ({
  mockApi: {
    incidents: vi.fn(),
    responders: vi.fn(),
    analyticsSummary: vi.fn(),
    incidentDetail: vi.fn(),
    recommendations: vi.fn(),
    getSettings: vi.fn(),
    getOperatingArea: vi.fn(),
  },
  mockPushToast: vi.fn(),
  mockLiveState: {
    events: [] as WsEvent[],
    connected: true,
  },
}));

vi.mock("@/lib/api", () => ({ api: mockApi }));
vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: "usr-op-1",
      name: "Control Operator",
      email: "operator@bhopal.resqai",
      role: "operator",
      activeRole: "operator",
      campusName: "Bhopal Metro",
    },
    logout: vi.fn(),
  }),
}));
vi.mock("@/hooks/useLiveEvents", () => ({
  useLiveEvents: () => mockLiveState,
}));
vi.mock("@/hooks/useToast", () => ({
  useToast: () => mockPushToast,
}));
vi.mock("@/lib/audioAlerts", () => ({
  playAlertChime: vi.fn(),
}));
vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  TileLayer: () => null,
  Marker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Popup: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Polygon: () => null,
  Circle: () => null,
  CircleMarker: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Polyline: () => null,
  Tooltip: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  useMap: () => ({
    fitBounds: vi.fn(),
    setView: vi.fn(),
    flyTo: vi.fn(),
    invalidateSize: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  }),
  useMapEvents: () => null,
}));

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  url: string;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }
}

function WsHarness() {
  const { events, connected } = useWebSocket(true);
  return (
    <div>
      <span data-testid="ws-conn">{connected ? "connected" : "disconnected"}</span>
      <span data-testid="ws-count">{events.length}</span>
    </div>
  );
}

describe("WebSocket catch-up (?since=) and Operator command center event subscriptions", () => {
  const originalWs = globalThis.WebSocket;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    localStorage.clear();
    mockLiveState.events = [];
    mockApi.incidents.mockResolvedValue([]);
    mockApi.responders.mockResolvedValue([]);
    mockApi.analyticsSummary.mockResolvedValue({
      activeRespondersCount: 0,
      avgArrivalTimeMinutes: 3.0,
      falseAlarmRate: 0,
      openReportsCount: 0,
    });
    mockApi.incidentDetail.mockResolvedValue(null);
    mockApi.recommendations.mockResolvedValue([]);
    mockApi.getSettings.mockResolvedValue({ audioAlertsEnabled: false });
    mockApi.getOperatingArea.mockResolvedValue({ polygon: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = originalWs;
    cleanup();
    vi.clearAllMocks();
  });

  it("reconnects with ?since= timestamp after a dropped WebSocket connection and deduplicates event IDs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-29T07:09:50Z"));
    (globalThis as unknown as { WebSocket: typeof FakeWebSocket }).WebSocket = FakeWebSocket;
    localStorage.setItem(
      "sg.tokens",
      JSON.stringify({ accessToken: "valid-token", refreshToken: "refresh-token" })
    );

    const view = render(<WsHarness />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    const first = FakeWebSocket.instances[0];
    expect(first.url).not.toContain("since=");

    await act(async () => {
      first.readyState = 1;
      first.onopen?.();
      first.onmessage?.({
        data: JSON.stringify({
          id: "ev-101",
          type: "incident.updated",
          occurredAt: "2026-11-29T07:10:00Z",
          payload: {},
        }),
      });
    });
    expect(view.getByTestId("ws-count").textContent).toBe("1");

    // Simulate network drop -> backoff reconnect after 2s with ?since=2026-11-29T07:10:00Z
    await act(async () => {
      first.onclose?.({ code: 1006 });
      await vi.advanceTimersByTimeAsync(2100);
    });

    expect(FakeWebSocket.instances).toHaveLength(2);
    const second = FakeWebSocket.instances[1];
    expect(second.url).toContain("since=2026-11-29T07%3A10%3A00Z");

    // Replayed duplicate ev-101 is ignored; missed ev-102 is appended
    await act(async () => {
      second.readyState = 1;
      second.onopen?.();
      second.onmessage?.({
        data: JSON.stringify({
          id: "ev-101",
          type: "incident.updated",
          occurredAt: "2026-11-29T07:10:00Z",
          payload: {},
        }),
      });
      second.onmessage?.({
        data: JSON.stringify({
          id: "ev-102",
          type: "assignment.expired",
          occurredAt: "2026-11-29T07:11:30Z",
          payload: {},
        }),
      });
    });
    expect(view.getByTestId("ws-count").textContent).toBe("2");
  });

  it("refreshes OperatorCommandCenter queue on assignment.expired, incident.merged, and incident.split", async () => {
    const { rerender } = render(
      <MemoryRouter>
        <OperatorCommandCenter />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(mockApi.incidents).toHaveBeenCalledTimes(1);
    });

    for (const [idx, evType] of (["assignment.expired", "incident.merged", "incident.split"] as const).entries()) {
      mockLiveState.events = [
        {
          id: `op-ev-${idx}`,
          type: evType,
          occurredAt: `2026-11-29T07:12:0${idx}Z`,
          payload: {},
        },
      ];
      rerender(
        <MemoryRouter>
          <OperatorCommandCenter />
        </MemoryRouter>
      );
      await waitFor(() => {
        expect(mockApi.incidents).toHaveBeenCalledTimes(idx + 2);
      });
    }

    expect(mockPushToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Dispatch offer expired" }));
    expect(mockPushToast).toHaveBeenCalledWith(expect.objectContaining({ title: "Incidents merged" }));
    expect(mockPushToast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Report split into new incident" })
    );
  });
});
