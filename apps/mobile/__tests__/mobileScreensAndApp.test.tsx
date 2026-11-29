import React from "react";
import { Alert } from "react-native";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

const mockCheckForUpdateAsync = jest.fn(async (): Promise<{ isAvailable: boolean; manifest?: Record<string, unknown> }> => ({
  isAvailable: false,
}));
const mockFetchUpdateAsync = jest.fn(async () => ({ isNew: true }));
const mockReloadAsync = jest.fn(async () => undefined);

jest.mock("expo-updates", () => ({
  isEnabled: true,
  runtimeVersion: "1.0.1",
  checkForUpdateAsync: () => mockCheckForUpdateAsync(),
  fetchUpdateAsync: () => mockFetchUpdateAsync(),
  reloadAsync: () => mockReloadAsync(),
}));

const mockFsStore: Record<string, string> = {};
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///mock-docs/",
  writeAsStringAsync: jest.fn(async (uri: string, data: string) => {
    mockFsStore[uri] = data;
  }),
  readAsStringAsync: jest.fn(async (uri: string) => {
    if (!(uri in mockFsStore)) throw new Error("ENOENT");
    return mockFsStore[uri];
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    delete mockFsStore[uri];
  }),
}));

const mockScheduleNotificationAsync = jest.fn(async () => "notif-id-1");
jest.mock("expo-notifications", () => ({
  AndroidImportance: { MAX: 5, HIGH: 4 },
  AndroidNotificationVisibility: { PUBLIC: 1 },
  AndroidNotificationPriority: { MAX: "max", HIGH: "high", DEFAULT: "default" },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  requestPermissionsAsync: jest.fn(async () => ({ status: "granted" })),
  getDevicePushTokenAsync: jest.fn(async () => ({ data: "fcm-device-token-123" })),
  getExpoPushTokenAsync: jest.fn(async () => ({ data: "ExponentPushToken[test]" })),
  scheduleNotificationAsync: () => mockScheduleNotificationAsync(),
  getLastNotificationResponseAsync: jest.fn(async () => null),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
}));

jest.mock("@expo/vector-icons", () => {
  const mockReact = require("react");
  const { Text: mockText } = require("react-native");
  const IconMock = ({ name }: { name?: string }) => mockReact.createElement(mockText, null, name || "icon");
  return {
    Feather: IconMock,
    MaterialCommunityIcons: IconMock,
  };
});

const mockRecorderStop = jest.fn(async () => undefined);
const mockRecorderPrepare = jest.fn(async () => undefined);
const mockRecorderRecord = jest.fn();

jest.mock("expo-image-picker", () => ({
  requestCameraPermissionsAsync: jest.fn(async () => ({ granted: true, status: "granted" })),
  requestMediaLibraryPermissionsAsync: jest.fn(async () => ({ granted: true, status: "granted" })),
  launchCameraAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///mock/camera.jpg", fileName: "camera.jpg", mimeType: "image/jpeg" }],
  })),
  launchImageLibraryAsync: jest.fn(async () => ({
    canceled: false,
    assets: [{ uri: "file:///mock/gallery.jpg", fileName: "gallery.jpg", mimeType: "image/jpeg" }],
  })),
}));

jest.mock("expo-audio", () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true, status: "granted" })),
  setAudioModeAsync: jest.fn(async () => undefined),
  useAudioRecorder: jest.fn(() => ({
    uri: "file:///mock/voice_note.m4a",
    prepareToRecordAsync: mockRecorderPrepare,
    record: mockRecorderRecord,
    stop: mockRecorderStop,
  })),
}));

jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(async () => undefined),
  notificationAsync: jest.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: "Light", Medium: "Medium", Heavy: "Heavy" },
  NotificationFeedbackType: { Success: "Success" },
}));

jest.mock("expo-linear-gradient", () => {
  const mockReact = require("react");
  const { View: mockView } = require("react-native");
  return {
    LinearGradient: ({ children }: { children?: React.ReactNode }) =>
      mockReact.createElement(mockView, null, children),
  };
});

jest.mock("expo-status-bar", () => ({
  StatusBar: () => null,
}));

jest.mock("react-native-safe-area-context", () => {
  const mockReact = require("react");
  const { View: mockView } = require("react-native");
  return {
    SafeAreaProvider: ({ children }: { children?: React.ReactNode }) =>
      mockReact.createElement(mockView, null, children),
    SafeAreaView: ({ children }: { children?: React.ReactNode }) =>
      mockReact.createElement(mockView, null, children),
  };
});

jest.mock("react-native-webview", () => {
  const mockReact = require("react");
  const { View: mockView } = require("react-native");
  return {
    WebView: () => mockReact.createElement(mockView, { testID: "leaflet-webview" }),
  };
});

let mockLocationWatcherCallback: ((coords: { lat: number; lng: number }) => void) | null = null;
const mockLocationWatcherRemove = jest.fn();

jest.mock("../src/services/location", () => ({
  BHOPAL_CITY_FALLBACK: { lat: 23.2599, lng: 77.4126 },
  mobileLocation: {
    getCurrentLocation: jest.fn(async () => ({ lat: 23.2599, lng: 77.4126 })),
    startLiveTracking: jest.fn(async (cb: (coords: { lat: number; lng: number }) => void) => {
      mockLocationWatcherCallback = cb;
      return mockLocationWatcherRemove;
    }),
    requestPermission: jest.fn(async () => true),
    checkPermission: jest.fn(async () => true),
    isRealGPS: jest.fn(() => true),
    getLatest: jest.fn(() => ({ lat: 23.2599, lng: 77.4126 })),
    getLatestRealFix: jest.fn(() => ({ lat: 23.2599, lng: 77.4126 })),
  },
}));

jest.mock("../src/components/modals/PermissionsModal", () => {
  const mockReact = require("react");
  const { View: mockView, Text: mockText } = require("react-native");
  return {
    PermissionsModal: ({ visible, onComplete }: { visible: boolean; onComplete: () => void }) =>
      visible
        ? mockReact.createElement(
            mockView,
            { testID: "permissions-modal" },
            mockReact.createElement(mockText, { onPress: onComplete }, "SkipPermissions")
          )
        : null,
  };
});

import App from "../App";
import { ReportWizardModal } from "../src/components/modals/ReportWizardModal";
import { AuthScreen } from "../src/screens/auth/AuthScreen";
import { CitizenHomeScreen } from "../src/screens/citizen/CitizenHomeScreen";
import { ResponderFeedScreen } from "../src/screens/responder/ResponderFeedScreen";
import { ResponderActiveNavScreen } from "../src/screens/responder/ResponderActiveNavScreen";
import { mobileApi } from "../src/services/api";
import { mobileRealtime } from "../src/services/realtime";
import type { ResponderJob } from "../src/types";

describe("Mobile UI Screens & App Integration Tests", () => {
  beforeEach(() => {
    mockLocationWatcherCallback = null;
    jest.restoreAllMocks();
    jest.spyOn(mobileApi, "checkHealth").mockResolvedValue({
      connected: true,
      status: "healthy",
    });
    jest.spyOn(mobileRealtime, "connect").mockImplementation(() => undefined);
    jest.spyOn(mobileRealtime, "disconnect").mockImplementation(() => undefined);
    jest.spyOn(mobileRealtime, "subscribe").mockImplementation(() => () => undefined);
  });

  afterEach(() => {
    jest.useRealTimers();
    mobileRealtime.disconnect();
    mobileApi.logout();
  });

  it("validates AuthScreen inputs and signs in with entered citizen credentials", async () => {
    const onAuthSuccess = jest.fn();
    const loginSpy = jest.spyOn(mobileApi, "login").mockResolvedValue({
      accessToken: "tok-cit-1",
      user: {
        id: "u-cit",
        email: "vikram@bhopal.in",
        fullName: "Vikram Rao",
        name: "Vikram Rao",
        role: "citizen",
      },
    });

    await render(<AuthScreen onAuthSuccess={onAuthSuccess} />);

    await fireEvent.press(screen.getByText("Create Account"));
    await fireEvent.changeText(screen.getByPlaceholderText("Full name"), "Vikram Rao");
    await fireEvent.changeText(screen.getByPlaceholderText("you@example.com"), "vikram@bhopal.in");
    await fireEvent.changeText(screen.getByPlaceholderText("At least 8 characters"), "short");
    await fireEvent.press(screen.getByText("Create ResQAi Account"));
    expect(screen.getByText(/at least 8 characters/i)).toBeTruthy();

    await fireEvent.press(screen.getByText("Sign In"));
    await fireEvent.changeText(screen.getByPlaceholderText("you@example.com"), "vikram@bhopal.in");
    await fireEvent.changeText(screen.getByPlaceholderText("At least 8 characters"), "StrongPass123!");
    await fireEvent.press(screen.getByText("Sign In as Citizen"));

    await waitFor(() => {
      expect(loginSpy).toHaveBeenCalledWith("vikram@bhopal.in", "StrongPass123!");
      expect(onAuthSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ email: "vikram@bhopal.in", role: "citizen" }),
        "citizen"
      );
    });
  });

  it("opens responder and operator forms dynamically via the Sign Up role dropdown", async () => {
    const onAuthSuccess = jest.fn();
    const regSpy = jest.spyOn(mobileApi, "register").mockResolvedValue({
      accessToken: "tok-resp-1",
      user: {
        id: "u-resp-1",
        email: "fire@bhopal.in",
        fullName: "Unit Fire",
        name: "Unit Fire",
        role: "responder",
      },
    });
    const opSpy = jest.spyOn(mobileApi, "requestOperatorAccess").mockResolvedValue({
      ok: true,
      pendingApproval: true,
      status: "pending_approval",
      message: "Operator access request submitted.",
      userId: "u-op-1",
    });

    await render(<AuthScreen onAuthSuccess={onAuthSuccess} />);
    await fireEvent.press(screen.getByText("Create Account"));

    // Open role dropdown and select Field Responder
    await fireEvent.press(screen.getByTestId("signup-role-dropdown"));
    await fireEvent.press(screen.getByText("Field Responder"));
    expect(screen.getByPlaceholderText("e.g. MED-04")).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText("Full name"), "Unit Fire");
    await fireEvent.changeText(screen.getByPlaceholderText("you@example.com"), "fire@bhopal.in");
    await fireEvent.changeText(screen.getByPlaceholderText("+91 98765 43210"), "+919876543210");
    await fireEvent.changeText(screen.getByPlaceholderText("e.g. BHOPAL-CENTRAL"), "BHOPAL-WEST");
    await fireEvent.changeText(screen.getByPlaceholderText("e.g. MED-04"), "FIRE-02");
    await fireEvent.changeText(screen.getByPlaceholderText("At least 8 characters"), "StrongPass123!");
    await fireEvent.press(screen.getByText("Fire"));
    await fireEvent.press(screen.getByText("Register Responder Unit"));

    await waitFor(() => {
      expect(regSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "fire@bhopal.in",
          role: "responder",
          campusCode: "BHOPAL-WEST",
          unitCode: "FIRE-02",
          responderType: "fire_warden",
        })
      );
      expect(onAuthSuccess).toHaveBeenCalledWith(
        expect.objectContaining({ role: "responder" }),
        "responder"
      );
    });

    // Switch role dropdown to Control Room Operator
    await fireEvent.press(screen.getByTestId("signup-role-dropdown"));
    await fireEvent.press(screen.getByText("Control Room Operator"));
    expect(screen.getByPlaceholderText("e.g. DESK-A1")).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText("e.g. DESK-A1"), "DESK-C1");
    await fireEvent.press(screen.getByText("Request Operator Access"));

    await waitFor(() => {
      expect(opSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          email: "fire@bhopal.in",
          campusCode: "BHOPAL-WEST",
          deskCode: "DESK-C1",
        })
      );
      expect(screen.getByText(/Operator access request submitted/i)).toBeTruthy();
    });
  });

  it("triggers 3-second hold SOS beacon on CitizenHomeScreen", async () => {
    jest.useFakeTimers();
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const sosSpy = jest.spyOn(mobileApi, "triggerSOS").mockResolvedValue({
      id: "rep-sos-1",
      title: "CRITICAL PERSONAL SOS",
      category: "personal_sos",
      timestamp: "Just now",
      status: "received",
      statusLabel: "Received",
      currentStep: 1,
      locationLabel: "Bhopal Central",
      location: { lat: 23.2599, lng: 77.4126 },
    });
    const onReportCreated = jest.fn();
    const onNavigateToReports = jest.fn();

    await render(
      <CitizenHomeScreen
        currentLocation={{ lat: 23.2599, lng: 77.4126 }}
        isRealGPS={true}
        onReportCreated={onReportCreated}
        onNavigateToReports={onNavigateToReports}
      />
    );

    const sosText = screen.getByText("SOS");
    await fireEvent(sosText, "pressIn");
    await act(async () => {
      jest.advanceTimersByTime(3100);
    });

    await waitFor(() => {
      expect(sosSpy).toHaveBeenCalledWith({ lat: 23.2599, lng: 77.4126 });
      expect(onReportCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "rep-sos-1" }));
      expect(alertSpy).toHaveBeenCalled();
    });
  });

  it("executes ResponderFeedScreen accept and ResponderActiveNavScreen en_route -> arrived + field note", async () => {
    const offer: ResponderJob = {
      id: "asg-mob-1",
      incidentNumber: 402,
      incidentId: "inc-402",
      title: "New Market Transformer Smoke",
      category: "fire_smoke",
      urgency: "critical",
      locationLabel: "New Market, Bhopal",
      location: { lat: 23.255, lng: 77.405 },
      distance: "1.4 km",
      distanceKm: 1.4,
      eta: "4 min",
      etaMinutes: 4,
      timeAgo: "Just now",
      offerDeadline: new Date(Date.now() + 80_000).toISOString(),
      status: "offered",
      aiSummary: "High smoke confidence",
    };

    const onAcceptJob = jest.fn();
    const onDeclineJob = jest.fn();
    const onToggleDuty = jest.fn();

    await render(
      <ResponderFeedScreen
        isOnDuty={true}
        onToggleDuty={onToggleDuty}
        featuredJob={offer}
        resolvedJobs={[]}
        onAcceptJob={onAcceptJob}
        onDeclineJob={onDeclineJob}
        currentLocation={{ lat: 23.2599, lng: 77.4126 }}
      />
    );

    expect(screen.getByText("New Market Transformer Smoke")).toBeTruthy();
    await fireEvent.press(screen.getByText("Accept Mission"));
    expect(onAcceptJob).toHaveBeenCalledWith(offer);

    const statusSpy = jest
      .spyOn(mobileApi, "updateAssignmentStatus")
      .mockResolvedValue({ id: "asg-mob-1", status: "en_route" });
    const noteSpy = jest
      .spyOn(mobileApi, "addAssignmentNotes")
      .mockResolvedValue({ ok: true });
    jest.spyOn(Alert, "alert").mockImplementation(() => undefined);

    const onMarkEnRoute = jest.fn();
    const onMarkArrived = jest.fn();

    await render(
      <ResponderActiveNavScreen
        activeJob={{ ...offer, status: "accepted" }}
        onMarkEnRoute={onMarkEnRoute}
        onMarkArrived={onMarkArrived}
        currentLocation={{ lat: 23.2599, lng: 77.4126 }}
      />
    );

    await fireEvent.press(screen.getByText("Start En Route Navigation"));
    await waitFor(() => {
      expect(statusSpy).toHaveBeenCalledWith("asg-mob-1", "en_route", expect.any(String));
      expect(onMarkEnRoute).toHaveBeenCalled();
      expect(screen.getByText("Mark Arrived on Scene")).toBeTruthy();
    });

    await fireEvent.press(screen.getByText("Mark Arrived on Scene"));
    await waitFor(() => {
      expect(statusSpy).toHaveBeenCalledWith("asg-mob-1", "arrived", expect.any(String));
      expect(onMarkArrived).toHaveBeenCalled();
    });

    await fireEvent.press(screen.getByText("Add Field Notes"));
    await fireEvent.changeText(
      screen.getByPlaceholderText(/Fire extinguisher deployed/i),
      "Area barricaded near Gate 2"
    );
    await fireEvent.press(screen.getByText("Log Note"));
    await waitFor(() => {
      expect(noteSpy).toHaveBeenCalledWith("asg-mob-1", "Area barricaded near Gate 2");
    });
  });

  it("App prevents GPS movement refetch storms, enforces single-role switch guard, and disconnects WS on logout", async () => {
    const alertSpy = jest.spyOn(Alert, "alert").mockImplementation(() => undefined);
    const reportsSpy = jest.spyOn(mobileApi, "getCitizenReports").mockResolvedValue([]);
    jest.spyOn(mobileApi, "getNearbyAlerts").mockResolvedValue([]);
    jest.spyOn(mobileApi, "getContacts").mockResolvedValue([]);
    const connectSpy = jest.spyOn(mobileRealtime, "connect");
    const disconnectSpy = jest.spyOn(mobileRealtime, "disconnect");

    jest.spyOn(mobileApi, "login").mockResolvedValue({
      accessToken: "tok-real-cit",
      user: {
        id: "u-real-1",
        email: "vikram@bhopal.in",
        fullName: "Vikram Real",
        name: "Vikram Real",
        role: "citizen",
      },
    });

    await render(<App />);

    await fireEvent.changeText(await screen.findByPlaceholderText("you@example.com"), "vikram@bhopal.in");
    await fireEvent.changeText(screen.getByPlaceholderText("At least 8 characters"), "StrongPass123!");
    await fireEvent.press(screen.getByText("Sign In as Citizen"));

    await waitFor(() => {
      expect(screen.getByTestId("permissions-modal")).toBeTruthy();
    });
    await fireEvent.press(screen.getByText("SkipPermissions"));

    const connectCallsAfterLogin = connectSpy.mock.calls.length;
    const reportCallsAfterLogin = reportsSpy.mock.calls.length;

    // Simulate repeated GPS coordinate updates while moving around Bhopal
    await act(async () => {
      mockLocationWatcherCallback?.({ lat: 23.261, lng: 77.413 });
      mockLocationWatcherCallback?.({ lat: 23.262, lng: 77.414 });
    });

    expect(connectSpy).toHaveBeenCalledTimes(connectCallsAfterLogin);
    expect(reportsSpy).toHaveBeenCalledTimes(reportCallsAfterLogin);

    // Open RoleSwitcherModal and verify direct Citizen <-> Responder switching is closed
    await fireEvent.press(screen.getByText("CITIZEN"));
    await waitFor(() => {
      expect(screen.getByText("Account Session")).toBeTruthy();
    });
    expect(screen.queryByText("Switch App Role")).toBeNull();
    expect(screen.queryByText("First Responder App")).toBeNull();

    // Sign out cleanly via Account Session modal and verify socket disconnects
    await fireEvent.press(screen.getByText("Sign Out"));
    expect(disconnectSpy).toHaveBeenCalled();
    expect(await screen.findByText("Create Account")).toBeTruthy();
  });

  it("shows image and voice icons and fetches current GPS in ReportWizardModal", async () => {
    const { mobileLocation } = require("../src/services/location");
    jest.spyOn(mobileLocation, "getCurrentLocation").mockResolvedValueOnce({
      lat: 23.2491,
      lng: 77.4418,
      accuracyMeters: 11,
      source: "gps",
    });
    const uploadSpy = jest
      .spyOn(mobileApi, "uploadMediaAsset")
      .mockResolvedValueOnce("mob-img-1")
      .mockResolvedValueOnce("mob-aud-1");
    const onSubmit = jest.fn<() => void>();
    const onClose = jest.fn<() => void>();

    await render(
      <ReportWizardModal visible={true} initialCategory="medical" onClose={onClose} onSubmit={onSubmit} />
    );

    await waitFor(() => {
      expect(screen.getByText(/Current GPS locked: 23.2491, 77.4418/i)).toBeTruthy();
    });

    // Attach image from Gallery & record+stop Voice note
    expect(screen.getByTestId("report-camera-btn")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("report-gallery-btn"));
    await waitFor(() => {
      expect(screen.getByText("gallery.jpg")).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId("report-voice-btn"));
    await waitFor(() => {
      expect(mockRecorderRecord).toHaveBeenCalled();
      expect(screen.getByText(/Stop \(0s\)/i)).toBeTruthy();
    });
    await fireEvent.press(screen.getByTestId("report-voice-btn"));
    await waitFor(() => {
      expect(mockRecorderStop).toHaveBeenCalled();
      expect(screen.getByText(/voice_note_/)).toBeTruthy();
    });

    await fireEvent.press(screen.getByText("Submit Emergency Report"));

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "medical",
          lat: 23.2491,
          lng: 77.4418,
          source: "gps",
          mediaAssetIds: ["mob-img-1", "mob-aud-1"],
        })
      );
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("prompts user when an incremental OTA update is available and integrates changes on Update Now", async () => {
    mockCheckForUpdateAsync.mockResolvedValueOnce({
      isAvailable: true,
      manifest: {
        id: "ota-update-uuid-1",
        extra: {
          versionName: "1.0.1",
          releaseNotes: "Hotfix for responder live dispatch alerts.",
        },
      },
    });
    mockFetchUpdateAsync.mockResolvedValueOnce({ isNew: true });

    await render(<App />);

    await waitFor(() => {
      expect(screen.getByText("Update Available")).toBeTruthy();
      expect(screen.getByText("INCREMENTAL DELTA UPDATE")).toBeTruthy();
      expect(screen.getByText("Hotfix for responder live dispatch alerts.")).toBeTruthy();
    });

    await fireEvent.press(screen.getByTestId("update-now-btn"));

    await waitFor(() => {
      expect(mockFetchUpdateAsync).toHaveBeenCalled();
      expect(mockReloadAsync).toHaveBeenCalled();
    });
  });

  it("renders notification inbox & preferences modal cleanly and marks alerts read", async () => {
    const { NotificationInboxModal } = require("../src/components/modals/NotificationInboxModal");
    const onMarkRead = jest.fn();
    const onMarkAllRead = jest.fn();
    const onUpdatePreferences = jest.fn(async () => undefined);

    await render(
      <NotificationInboxModal
        visible={true}
        notifications={[
          {
            id: "n-1",
            event_type: "sos.trusted_contact",
            category: "sos",
            priority: "critical",
            title: "EMERGENCY SOS: Aarav",
            body: "Aarav triggered an SOS beacon near Hostel B.",
            is_read: false,
            created_at: new Date().toISOString(),
          },
        ]}
        unreadCount={1}
        preferences={{
          push_enabled: true,
          incident_updates_enabled: true,
          nearby_alerts_enabled: true,
          trusted_contact_alerts_enabled: true,
          critical_override_locked: true,
        }}
        onClose={jest.fn()}
        onRefresh={jest.fn()}
        onMarkRead={onMarkRead}
        onMarkAllRead={onMarkAllRead}
        onDismiss={jest.fn()}
        onUpdatePreferences={onUpdatePreferences}
      />
    );

    expect(screen.getByText("Notifications")).toBeTruthy();
    expect(screen.getByText("EMERGENCY SOS: Aarav")).toBeTruthy();

    await fireEvent.press(screen.getByText("Mark all read"));
    expect(onMarkAllRead).toHaveBeenCalled();

    await fireEvent.press(screen.getByText("EMERGENCY SOS: Aarav"));
    expect(onMarkRead).toHaveBeenCalledWith(expect.objectContaining({ id: "n-1" }));

    await fireEvent.press(screen.getByText("Preferences"));
    expect(screen.getByText("Background Push Notifications")).toBeTruthy();
  });

  it("shows honest standby state on ResponderActiveNavScreen when no active dispatch offer exists", async () => {
    const { ResponderActiveNavScreen } = require("../src/screens/responder/ResponderActiveNavScreen");
    const onGoToFeed = jest.fn();

    await render(
      <ResponderActiveNavScreen
        activeJob={null}
        onMarkArrived={jest.fn()}
        onGoToFeed={onGoToFeed}
        unitCode="AMB-04"
        unitName="Yuvraj"
      />
    );

    expect(screen.getByText("STANDBY · NO ACTIVE DISPATCH")).toBeTruthy();
    expect(screen.getByText("No Active Mission")).toBeTruthy();
    expect(screen.queryByText(/VIP Road/)).toBeNull();
    expect(screen.queryByText("Active Emergency Incident")).toBeNull();

    await fireEvent.press(screen.getByText("View Dispatch Feed"));
    expect(onGoToFeed).toHaveBeenCalledTimes(1);
  });

  it("persists login session across app restarts via expo-file-system and disables direct role switching", async () => {
    const {
      savePersistedSession,
      loadPersistedSession,
      clearPersistedSession,
    } = require("../src/services/sessionStorage");
    const { RoleSwitcherModal } = require("../src/components/common/RoleSwitcher");

    await clearPersistedSession();
    await savePersistedSession({
      accessToken: "jwt-responder-123",
      refreshToken: "ref-responder-456",
      role: "responder",
      user: {
        id: "u-resp-1",
        email: "ylkhonde123@gmail.com",
        fullName: "Yuvraj",
        name: "Yuvraj",
        role: "responder",
        campusName: "Bhopal Grid",
      },
    });

    const loaded = await loadPersistedSession();
    expect(loaded).not.toBeNull();
    expect(loaded?.role).toBe("responder");
    expect(loaded?.accessToken).toBe("jwt-responder-123");

    jest.spyOn(mobileApi, "getMe").mockResolvedValue({
      id: "u-resp-1",
      email: "ylkhonde123@gmail.com",
      full_name: "Yuvraj",
      role: "responder",
      campus_name: "Bhopal Grid",
    });

    const restored = await mobileApi.restoreSession();
    expect(restored?.role).toBe("responder");
    expect(restored?.user.email).toBe("ylkhonde123@gmail.com");

    mobileApi.logout();
    const afterLogout = await loadPersistedSession();
    expect(afterLogout).toBeNull();

    // RoleSwitcherModal no longer allows direct switching between Citizen <-> Responder
    await render(
      <RoleSwitcherModal
        visible={true}
        currentRole="responder"
        currentUser={{
          id: "u-resp-1",
          email: "ylkhonde123@gmail.com",
          fullName: "Yuvraj",
          name: "Yuvraj",
          role: "responder",
          campusName: "Bhopal Grid",
        }}
        onSelectRole={jest.fn()}
        onClose={jest.fn()}
        onLogout={jest.fn()}
      />
    );

    expect(screen.getByText("Account Session")).toBeTruthy();
    expect(screen.getByText("First Responder Account")).toBeTruthy();
    expect(screen.queryByText("Switch App Role")).toBeNull();
    expect(screen.queryByText("Citizen App")).toBeNull();
    expect(screen.getByText("Sign Out")).toBeTruthy();
  });

  it("redirects to GitHub Release APK link when native runtimeVersion requires APK upgrade", async () => {
    const { Linking } = require("react-native");
    const openUrlSpy = jest.spyOn(Linking, "openURL").mockResolvedValue(true);
    const { AppUpdateModal } = require("../src/components/modals/AppUpdateModal");
    const { applyAvailableUpdate } = require("../src/services/appUpdater");

    const apkUpdate = {
      kind: "apk" as const,
      versionName: "1.0.2",
      runtimeVersion: "1.0.2",
      releaseNotes: "Microphone permission and persistent login update.",
      downloadUrl: "https://github.com/Prem6232/ResQAi/releases/download/latest/ResQAi-mobile.apk",
    };

    await render(
      <AppUpdateModal
        visible={true}
        update={apkUpdate}
        installing={false}
        onUpdateNow={() => void applyAvailableUpdate(apkUpdate)}
        onDismiss={jest.fn()}
      />
    );

    expect(screen.getByText("NEW VERSION v1.0.2")).toBeTruthy();
    expect(screen.getByText("Download APK")).toBeTruthy();
    await fireEvent.press(screen.getByTestId("update-now-btn"));

    await waitFor(() => {
      expect(openUrlSpy).toHaveBeenCalledWith(
        "https://github.com/Prem6232/ResQAi/releases/download/latest/ResQAi-mobile.apk"
      );
    });
  });
});
