import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import { act, renderHook } from "@testing-library/react";

import type { ReportDraft } from "@/types/report";

vi.mock("@/lib/offline-storage", () => {
  const store = new Map<string, ReportDraft>();
  return {
    saveDraft: vi.fn(async (d: ReportDraft) => {
      store.set(d.idempotencyKey, d);
    }),
    listDrafts: vi.fn(async () => Array.from(store.values())),
    deleteDraft: vi.fn(async (k: string) => {
      store.delete(k);
    }),
    __store: store,
  };
});

import { refreshSessionTokens } from "@/lib/authRefresh";
import { useOfflineQueue } from "@/hooks/useOfflineQueue";
import { api } from "@/lib/api";

describe("B16 — Cross-tab auth refresh lock & poisoned offline draft handling", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shares single-flight refresh across concurrent callers without logging out on already-rotated token", async () => {
    const initialTokens = {
      accessToken: "stale.access.token",
      refreshToken: "refresh-1",
      expiresAt: Date.now() + 60_000,
    };
    localStorage.setItem("sg.tokens", JSON.stringify(initialTokens));

    const postSpy = vi.spyOn(axios, "post").mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        data: {
          accessToken: "fresh.access.token",
          refreshToken: "refresh-2",
          expiresAt: Date.now() + 3600_000,
        },
      };
    });

    const [t1, t2] = await Promise.all([
      refreshSessionTokens("stale.access.token"),
      refreshSessionTokens("stale.access.token"),
    ]);

    expect(t1).toBe("fresh.access.token");
    expect(t2).toBe("fresh.access.token");
    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("sg.tokens") || "{}").refreshToken).toBe("refresh-2");
  });

  it("drops permanently rejected 4xx offline drafts and passes original occurredAt timestamp", async () => {
    const storageMod = (await import("@/lib/offline-storage")) as unknown as {
      __store: Map<string, ReportDraft>;
      saveDraft: (d: ReportDraft) => Promise<void>;
    };
    storageMod.__store.clear();

    const draft = {
      idempotencyKey: "draft-422",
      createdAt: "2026-11-29T08:00:00.000Z",
      occurredAt: "2026-11-29T07:59:30.000Z",
      category: "fire_smoke" as const,
      text: "Invalid payload test",
      channel: "form" as const,
    };
    await storageMod.saveDraft(draft);

    const submitSpy = vi.spyOn(api, "submitReport").mockRejectedValueOnce({
      response: { status: 422 },
    });

    const { result } = renderHook(() => useOfflineQueue());
    await act(async () => {
      await result.current.flushDrafts();
    });

    expect(submitSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        occurredAt: "2026-11-29T07:59:30.000Z",
      })
    );
    expect(storageMod.__store.size).toBe(0);
    expect(result.current.lastSyncError).toContain("HTTP 422");
  });
});
