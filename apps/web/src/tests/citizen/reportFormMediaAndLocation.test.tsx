import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ReportIncidentWizard } from "@/features/citizen/components/ReportIncidentWizard";
import { api } from "@/lib/api";
import type { GeoPoint } from "@/types/common";

vi.mock("@/hooks/useOfflineSync", () => ({
  useOfflineSync: () => ({
    online: true,
    queuedCount: 0,
    enqueue: vi.fn(),
  }),
}));

vi.mock("@/components/maps/LocationPicker", () => ({
  LocationPicker: ({ value }: { value: GeoPoint }) => (
    <div data-testid="location-picker">
      {value.lat.toFixed(4)},{value.lng.toFixed(4)},{value.source}
    </div>
  ),
}));

describe("ReportIncidentWizard — Media Icons & Current Location Fetch", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    if (!URL.createObjectURL) {
      Object.defineProperty(URL, "createObjectURL", {
        writable: true,
        value: vi.fn(() => "blob:mock-preview"),
      });
    } else {
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-preview");
    }
    if (!URL.revokeObjectURL) {
      Object.defineProperty(URL, "revokeObjectURL", {
        writable: true,
        value: vi.fn(),
      });
    } else {
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    }
  });

  afterEach(() => {
    cleanup();
  });

  it("shows image and voice upload icons while filling form and auto-fetches current GPS location", async () => {
    const getCurrentPosition = vi.fn((success: PositionCallback) => {
      success({
        coords: {
          latitude: 23.2412,
          longitude: 77.4581,
          accuracy: 14,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: Date.now(),
        toJSON: () => ({}),
      });
    });

    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: { getCurrentPosition },
    });

    const uploadSpy = vi
      .spyOn(api, "requestMediaUpload")
      .mockResolvedValueOnce("asset-img-1")
      .mockResolvedValueOnce("asset-aud-1");

    const submitSpy = vi.spyOn(api, "submitReport").mockResolvedValue({
      id: "rep-gps-1",
      reporterId: "u-1",
      createdAt: "2026-11-29T17:00:00Z",
      channel: "form",
      category: "fire_smoke",
      text: "Smoke near MP Nagar",
      location: { lat: 23.2412, lng: 77.4581, accuracyMeters: 14, source: "gps" },
      locationLabel: "Current GPS (23.2412, 77.4581)",
      media: [],
      processingState: "received",
      deliveryState: "received_by_server",
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/citizen/report/new?category=fire_smoke"]}>
          <Routes>
            <Route path="/citizen/report/new" element={<ReportIncidentWizard initialCategory="fire_smoke" />} />
            <Route path="/citizen/reports/:id" element={<p>Submitted OK</p>} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Current location fetched immediately on open
    await waitFor(() => {
      expect(getCurrentPosition).toHaveBeenCalled();
      expect(screen.getByText(/Current GPS attached: 23.2412, 77.4581/i)).toBeTruthy();
    });

    // Image & Voice icons are present right on Step 1 while filling details
    expect(screen.getByRole("button", { name: /Add photo or image/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Record or send voice note/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Upload audio clip/i })).toBeTruthy();

    const photo = new File(["img-bytes"], "scene.jpg", { type: "image/jpeg" });
    const voice = new File(["aud-bytes"], "memo.webm", { type: "audio/webm" });

    fireEvent.change(screen.getByLabelText(/Upload image/i), { target: { files: [photo] } });
    fireEvent.change(screen.getByLabelText(/Attach voice audio file/i), { target: { files: [voice] } });

    expect(screen.getByText("scene.jpg")).toBeTruthy();
    expect(screen.getByText("memo.webm")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/What is happening/i), {
      target: { value: "Smoke near MP Nagar" },
    });

    // Advance Step 1 -> Step 2 -> Step 3
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText(/Step 2 of 3/i)).toBeTruthy();
    expect(screen.getByText("scene.jpg")).toBeTruthy();
    expect(screen.getByText("memo.webm")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("location-picker").textContent).toBe("23.2412,77.4581,gps");

    fireEvent.click(screen.getByRole("button", { name: "Submit report" }));

    await waitFor(() => {
      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(submitSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          category: "fire_smoke",
          text: "Smoke near MP Nagar",
          location: expect.objectContaining({
            lat: 23.2412,
            lng: 77.4581,
            accuracyMeters: 14,
            source: "gps",
          }),
          mediaAssetIds: ["asset-img-1", "asset-aud-1"],
        })
      );
      expect(screen.getByText("Submitted OK")).toBeTruthy();
    });
  });
});
