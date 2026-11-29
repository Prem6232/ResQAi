import { useCallback, useEffect, useRef, useState } from "react";
import { deleteDraft, listDrafts, saveDraft } from "@/lib/offline-storage";
import { api } from "@/lib/api";
import type { ReportDraft } from "@/types/report";
import { useOnlineStatus } from "./useOnlineStatus";

export function useOfflineQueue() {
  const online = useOnlineStatus();
  const [drafts, setDrafts] = useState<ReportDraft[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);
  const flushingRef = useRef(false);

  const refresh = useCallback(async () => {
    setDrafts(await listDrafts());
  }, []);

  const flushDrafts = useCallback(async () => {
    if (!online || flushingRef.current) return 0;
    const queued = await listDrafts();
    if (queued.length === 0) return 0;

    flushingRef.current = true;
    setSyncing(true);
    setLastSyncError(null);
    let syncedCount = 0;
    try {
      for (const draft of queued) {
        try {
          await api.submitReport({
            category: draft.category,
            text: draft.text || "Offline draft synced",
            location: draft.location ?? {
              lat: 0,
              lng: 0,
              source: "unknown",
            },
            locationLabel:
              draft.locationLabel ||
              (draft.location ? "Bhopal Metro (offline sync)" : "LOCATION UNKNOWN — Call Citizen"),
            channel: draft.channel,
            idempotencyKey: draft.idempotencyKey,
            delivered: true,
            mediaAssetIds: draft.mediaAssetIds,
            occurredAt: draft.occurredAt || draft.createdAt,
          });
          await deleteDraft(draft.idempotencyKey);
          syncedCount += 1;
        } catch (err) {
          const status = (err as { response?: { status?: number } })?.response?.status;
          // Non-retryable 4xx (excluding 401/408/429) cannot succeed on future flushes — drop & report.
          if (typeof status === "number" && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) {
            await deleteDraft(draft.idempotencyKey);
            setLastSyncError(`Queued report rejected by server (HTTP ${status}) and removed from offline queue.`);
          } else {
            // Retain transient/network failure draft in IndexedDB for next retry
            setLastSyncError("Offline queue sync paused due to network error; will retry automatically.");
          }
        }
      }
      await refresh();
      return syncedCount;
    } finally {
      flushingRef.current = false;
      setSyncing(false);
    }
  }, [online, refresh]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (online && drafts.length > 0) {
      void flushDrafts();
    }
  }, [online, drafts.length, flushDrafts]);

  const enqueue = async (draft: ReportDraft) => {
    await saveDraft(draft);
    await refresh();
  };

  const remove = async (key: string) => {
    await deleteDraft(key);
    await refresh();
  };

  return { drafts, enqueue, remove, refresh, flushDrafts, syncing, online, lastSyncError };
}
