import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { IncidentDetailSheet } from "@/features/operator/components/IncidentDetailSheet";
import { ResponderOfferCard } from "@/components/coordination/ResponderOfferCard";
import type { Incident } from "@/types/incident";
import type { Assignment } from "@/types/assignment";

vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      getMediaUrl: vi.fn(),
      evidence: vi.fn().mockResolvedValue(null),
      duplicates: vi.fn().mockResolvedValue([]),
    },
  };
});

const baseIncident: Incident = {
  id: "inc-fire-1",
  publicCode: "INC-104",
  category: "fire_smoke",
  urgency: "critical",
  status: "reported",
  title: "Building Fire Report",
  location: { lat: 23.2599, lng: 77.4126, source: "gps" },
  locationLabel: "Academic Block C",
  reportIds: ["rep-1"],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  evidenceLabel: "confirmed_by_operator",
  hidePreciseLocationFromPublic: false,
};

const sampleMedia = [
  {
    id: "m-img-1",
    kind: "image" as const,
    fileName: "burning_building.jpg",
    mimeType: "image/jpeg",
    sizeBytes: 245000,
    url: "https://resqai-6s8c.onrender.com/api/v1/media/m-img-1/content?exp=999&sig=abc",
  },
  {
    id: "m-aud-1",
    kind: "audio" as const,
    fileName: "citizen_voice.m4a",
    mimeType: "audio/m4a",
    sizeBytes: 54000,
    url: "https://resqai-6s8c.onrender.com/api/v1/media/m-aud-1/content?exp=999&sig=def",
  },
];

describe("Citizen image and voice delivery to Operator and Responder", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders citizen image and audio player inside Operator IncidentDetailSheet", () => {
    render(
      <IncidentDetailSheet
        incident={baseIncident}
        detail={{
          incident: baseIncident,
          linkedReports: [
            {
              id: "rep-1",
              reporterId: "cit-1",
              createdAt: new Date().toISOString(),
              channel: "form",
              category: "fire_smoke",
              text: "Smoke and flames visible on second floor",
              location: { lat: 23.2599, lng: 77.4126, source: "gps" },
              locationLabel: "Academic Block C",
              media: sampleMedia,
              processingState: "ai_complete",
              deliveryState: "received_by_server",
            },
          ],
          evidence: null,
          assignments: [],
          timeline: [],
        }}
      />
    );

    const img = screen.getByRole("img", { name: "burning_building.jpg" }) as HTMLImageElement;
    expect(img.src).toContain("/api/v1/media/m-img-1/content");

    const audio = screen.getByLabelText("citizen_voice.m4a") as HTMLAudioElement;
    expect(audio.tagName).toBe("AUDIO");
    expect(audio.src).toContain("/api/v1/media/m-aud-1/content");
  });

  it("renders citizen image, voice player, description, and lightbox inside ResponderOfferCard", () => {
    const assignment: Assignment = {
      id: "asg-1",
      incidentId: "inc-fire-1",
      responderId: "resp-1",
      slotId: "asg-1",
      status: "offered",
      offeredAt: new Date().toISOString(),
      offerDeadline: new Date(Date.now() + 85_000).toISOString(),
      etaMinutes: 4,
      distanceKm: 1.1,
      incident: {
        id: "inc-fire-1",
        publicCode: "INC-104",
        title: "Building Fire Report",
        category: "fire_smoke",
        urgency: "critical",
        status: "assigned",
        location: { lat: 23.2599, lng: 77.4126, source: "gps" },
        locationLabel: "Academic Block C",
        description: "Heavy flames near main staircase",
        voiceTranscript: "Please hurry, fire is spreading upstairs!",
        media: sampleMedia,
      },
    };

    render(
      <ResponderOfferCard
        incident={assignment.incident!}
        assignment={assignment}
        onAccept={vi.fn()}
        onDecline={vi.fn()}
      />
    );

    expect(screen.getByText("Heavy flames near main staircase")).toBeTruthy();
    expect(screen.getByText(/Please hurry, fire is spreading upstairs!/)).toBeTruthy();

    const thumb = screen.getByRole("img", { name: "burning_building.jpg" }) as HTMLImageElement;
    expect(thumb.src).toContain("/api/v1/media/m-img-1/content");

    fireEvent.click(thumb);
    expect(screen.getByRole("dialog")).toBeTruthy();

    const audio = screen.getByLabelText("citizen_voice.m4a") as HTMLAudioElement;
    expect(audio.src).toContain("/api/v1/media/m-aud-1/content");
  });
});
