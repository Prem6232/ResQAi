import { useEffect, useMemo, useState } from "react";
import { Camera, Volume2, X } from "lucide-react";
import type { MediaAsset } from "@/types/report";
import { api } from "@/lib/api";

export function CitizenMediaGallery({
  media,
  description,
  voiceTranscript,
  title = "Citizen Scene Evidence",
  compact = false,
}: {
  media?: MediaAsset[];
  description?: string;
  voiceTranscript?: string;
  title?: string;
  compact?: boolean;
}) {
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [lightboxUrl, setLightboxUrl] = useState<{ url: string; label: string } | null>(null);

  const items = useMemo(() => {
    const seen = new Set<string>();
    const out: MediaAsset[] = [];
    for (const item of media ?? []) {
      if (!item?.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
    return out;
  }, [media]);

  useEffect(() => {
    const missing = items.filter((item) => !item.url && !resolvedUrls[item.id]);
    if (missing.length === 0) return;

    let active = true;
    Promise.all(
      missing.map(async (item) => {
        const fetched = await api.getMediaUrl(item.id);
        return [item.id, fetched] as const;
      })
    ).then((pairs) => {
      if (!active) return;
      const next: Record<string, string> = {};
      for (const [id, url] of pairs) {
        if (url) next[id] = url;
      }
      if (Object.keys(next).length > 0) {
        setResolvedUrls((prev) => ({ ...prev, ...next }));
      }
    });

    return () => {
      active = false;
    };
  }, [items, resolvedUrls]);

  const images = items.filter((item) => item.kind === "image");
  const audioNotes = items.filter((item) => item.kind === "audio");
  const hasDescription = Boolean(description && description.trim());
  const hasTranscript = Boolean(voiceTranscript && voiceTranscript.trim());

  if (images.length === 0 && audioNotes.length === 0 && !hasDescription && !hasTranscript) {
    return null;
  }

  return (
    <div className="space-y-2.5 rounded-2xl border border-slate-200/80 bg-slate-50/80 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-bold uppercase tracking-wider text-slate-700 text-[11px]">
          {title}
        </span>
        <span className="text-[10px] font-medium text-slate-500">
          {[
            images.length > 0 ? `${images.length} photo${images.length > 1 ? "s" : ""}` : "",
            audioNotes.length > 0 ? `${audioNotes.length} voice` : "",
          ]
            .filter(Boolean)
            .join(" · ") || "Report details"}
        </span>
      </div>

      {hasDescription ? (
        <p className="rounded-xl bg-white px-2.5 py-2 text-xs text-slate-800 border border-slate-200/60">
          {description}
        </p>
      ) : null}

      {images.length > 0 ? (
        <div className={compact ? "grid grid-cols-2 gap-2" : "grid grid-cols-2 gap-2.5 sm:grid-cols-3"}>
          {images.map((img) => {
            const src = img.url || resolvedUrls[img.id];
            return src ? (
              <button
                key={img.id}
                type="button"
                onClick={() => setLightboxUrl({ url: src, label: img.fileName })}
                className="group relative overflow-hidden rounded-xl border border-slate-200 bg-slate-100 text-left focus:outline-none focus:ring-2 focus:ring-sos-500"
              >
                <img
                  src={src}
                  alt={img.fileName || "Citizen incident photo"}
                  className={compact ? "h-24 w-full object-cover transition group-hover:scale-[1.02]" : "h-32 w-full object-cover transition group-hover:scale-[1.02]"}
                  loading="lazy"
                />
                <span className="flex items-center gap-1 bg-white/95 px-2 py-1 text-[10px] font-medium text-slate-700 truncate">
                  <Camera className="h-3 w-3 shrink-0 text-slate-500" />
                  <span className="truncate">{img.fileName || "Scene photo"}</span>
                </span>
              </button>
            ) : (
              <div
                key={img.id}
                className="flex h-24 items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-2 text-center text-[11px] text-slate-500"
              >
                Loading photo…
              </div>
            );
          })}
        </div>
      ) : null}

      {audioNotes.length > 0 ? (
        <div className="space-y-2">
          {audioNotes.map((audio) => {
            const src = audio.url || resolvedUrls[audio.id];
            return (
              <div
                key={audio.id}
                className="rounded-xl border border-sky-200/80 bg-white p-2.5"
              >
                <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold text-sky-900">
                  <Volume2 className="h-3.5 w-3.5 text-sky-600" />
                  <span className="truncate">{audio.fileName || "Citizen voice recording"}</span>
                </div>
                {src ? (
                  <audio
                    controls
                    preload="metadata"
                    src={src}
                    aria-label={audio.fileName || "Citizen voice recording"}
                    className="h-9 w-full"
                  />
                ) : (
                  <p className="text-[11px] text-slate-500">Loading voice audio…</p>
                )}
              </div>
            );
          })}
        </div>
      ) : null}

      {hasTranscript ? (
        <p className="rounded-xl bg-sky-50/90 px-2.5 py-2 text-[11px] text-sky-950 border border-sky-200/70">
          <span className="font-semibold">Transcript: </span>&ldquo;{voiceTranscript}&rdquo;
        </p>
      ) : null}

      {lightboxUrl ? (
        <div
          className="fixed inset-0 z-[2100] flex items-center justify-center bg-slate-950/80 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxUrl(null)}
        >
          <div
            className="relative max-h-[90vh] max-w-3xl overflow-hidden rounded-2xl bg-white p-2 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setLightboxUrl(null)}
              aria-label="Close image preview"
              className="absolute right-3 top-3 rounded-full bg-slate-900/80 p-1.5 text-white hover:bg-slate-900"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={lightboxUrl.url}
              alt={lightboxUrl.label}
              className="max-h-[82vh] w-auto rounded-xl object-contain"
            />
            <p className="px-2 pt-2 text-xs font-medium text-slate-700">{lightboxUrl.label}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}
