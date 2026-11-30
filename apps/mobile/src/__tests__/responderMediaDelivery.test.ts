import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { mobileApi } from "../services/api";

describe("Mobile responder receives citizen photo and voice media URLs", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.clearAllMocks();
  });

  it("maps incident media, description, and voiceTranscript onto ResponderJob and resolves relative URLs", async () => {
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
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            id: "asg-mob-1",
            incidentId: "inc-mob-1",
            status: "offered",
            etaMinutes: 3,
            distanceKm: 0.7,
            offerDeadline: new Date(Date.now() + 90_000).toISOString(),
            incident: {
              id: "inc-mob-1",
              title: "Fire Report",
              category: "fire_smoke",
              urgency: "critical",
              locationLabel: "Gate 2 Hostel",
              location: { lat: 23.2599, lng: 77.4126 },
              description: "Smoke pouring out of ground floor lab",
              voiceTranscript: "Fire started in chemistry lab!",
              media: [
                {
                  id: "img-1",
                  kind: "image",
                  fileName: "smoke.jpg",
                  mimeType: "image/jpeg",
                  sizeBytes: 12000,
                  url: "/api/v1/media/img-1/content?exp=123&sig=abc",
                },
                {
                  id: "aud-1",
                  kind: "audio",
                  fileName: "voice_note.m4a",
                  mimeType: "audio/m4a",
                  sizeBytes: 8000,
                  url: "https://resqai-6s8c.onrender.com/api/v1/media/aud-1/content?exp=123&sig=xyz",
                },
              ],
            },
          },
        ],
      } as any;
    }) as any;

    await mobileApi.login("resp@test.in", "secret");
    const jobs = await mobileApi.getResponderAssignments();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].description).toBe("Smoke pouring out of ground floor lab");
    expect(jobs[0].voiceTranscript).toBe("Fire started in chemistry lab!");
    expect(jobs[0].media).toHaveLength(2);
    expect(jobs[0].media?.[0].url).toMatch(/^https?:\/\/.+\/api\/v1\/media\/img-1\/content\?exp=123&sig=abc$/);
    expect(jobs[0].media?.[1].url).toBe(
      "https://resqai-6s8c.onrender.com/api/v1/media/aud-1/content?exp=123&sig=xyz"
    );
  });
});
