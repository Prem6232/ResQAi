import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NotificationBell } from "@/components/common/NotificationBell";
import { AuthContext } from "@/context/authContextStore";
import { WebSocketCtx } from "@/context/webSocketStore";
import { api } from "@/lib/api";

describe("NotificationBell role rules and inbox controls", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("does NOT render notification bell for admin users", () => {
    const { container } = render(
      <MemoryRouter>
        <AuthContext.Provider
          value={{
            user: {
              id: "a1",
              email: "admin@resqai.in",
              name: "Admin",
              roles: ["admin"],
              activeRole: "admin",
              campusName: "Bhopal",
            },
            tokens: { accessToken: "tok", refreshToken: "ref", expiresAt: Date.now() + 60000 },
            loading: false,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <WebSocketCtx.Provider value={{ connected: true, events: [] }}>
            <NotificationBell />
          </WebSocketCtx.Provider>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    expect(container.querySelector('[aria-label="Open notifications"]')).toBeNull();
  });

  it("renders unread count and supports mark-all-read for operators", async () => {
    vi.spyOn(api, "notifications").mockResolvedValue({
      unread_count: 1,
      total: 1,
      items: [
        {
          id: "notif-op-1",
          event_type: "OUTBOX_SOS_CREATED",
          category: "sos",
          priority: "critical",
          title: "Emergency SOS Alert",
          body: "SOS triggered at Hostels.",
          incident_id: "inc-1",
          is_read: false,
          created_at: new Date().toISOString(),
        },
      ],
    });
    vi.spyOn(api, "notificationPreferences").mockResolvedValue({
      push_enabled: true,
      incident_updates_enabled: true,
      nearby_alerts_enabled: true,
      trusted_contact_alerts_enabled: true,
      critical_override_locked: true,
    });
    const markAllSpy = vi.spyOn(api, "markAllNotificationsRead").mockResolvedValue(undefined);

    render(
      <MemoryRouter>
        <AuthContext.Provider
          value={{
            user: {
              id: "op1",
              email: "op@resqai.in",
              name: "Op",
              roles: ["operator"],
              activeRole: "operator",
              campusName: "Bhopal",
            },
            tokens: { accessToken: "tok", refreshToken: "ref", expiresAt: Date.now() + 60000 },
            loading: false,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
          }}
        >
          <WebSocketCtx.Provider value={{ connected: true, events: [] }}>
            <NotificationBell />
          </WebSocketCtx.Provider>
        </AuthContext.Provider>
      </MemoryRouter>
    );

    const bell = await screen.findByLabelText("Open notifications");
    await waitFor(() => expect(screen.getByText("1")).toBeTruthy());

    fireEvent.click(bell);
    expect(await screen.findByText("Emergency SOS Alert")).toBeTruthy();

    fireEvent.click(screen.getByText("Mark all"));
    expect(markAllSpy).toHaveBeenCalledTimes(1);
  });
});
