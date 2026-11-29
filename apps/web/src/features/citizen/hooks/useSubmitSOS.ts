import { useMutation, useQueryClient } from "@tanstack/react-query";
import { submitReport } from "../api/submitReport";
import { useOfflineSync } from "@/hooks/useOfflineSync";
import { newId } from "@/lib/utils";
import type { IncidentCategory } from "@/types/incident";
import type { GeoPoint } from "@/types/common";

export function useSubmitSOS() {
  const queryClient = useQueryClient();
  const { enqueue, online } = useOfflineSync();

  return useMutation({
    mutationFn: async (input: {
      category: IncidentCategory;
      text: string;
      location: GeoPoint;
      locationLabel: string;
      channel: "sos" | "form" | "voice";
      mediaAssetIds?: string[];
    }) => {
      const idempotencyKey = newId("idem");
      if (!online) {
        const nowIso = new Date().toISOString();
        await enqueue({
          idempotencyKey,
          createdAt: nowIso,
          occurredAt: nowIso,
          category: input.category,
          text: input.text,
          location: input.location,
          locationLabel: input.locationLabel,
          channel: input.channel,
          mediaAssetIds: input.mediaAssetIds,
        });
        return { queued: true as const, idempotencyKey };
      }
      const report = await submitReport({
        ...input,
        idempotencyKey,
        delivered: true,
      });
      return { queued: false as const, report };
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["my-reports"] });
    },
  });
}
