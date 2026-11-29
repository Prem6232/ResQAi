import { useEffect, useMemo, useRef, useState } from "react";
import { FileAudio, ImagePlus, MapPin, Mic, Square, X } from "lucide-react";
import { categoryMeta } from "@/lib/categories";
import type { IncidentCategory } from "@/types/incident";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export function StepCategoryDetails({
  category,
  text,
  onCategory,
  onText,
  files = [],
  onAddFileList,
  onAddFiles,
  onRemoveFile,
  locationHint,
}: {
  category: IncidentCategory;
  text: string;
  onCategory: (c: IncidentCategory) => void;
  onText: (t: string) => void;
  files?: File[];
  onAddFileList?: (list: FileList | null) => void;
  onAddFiles?: (incoming: File[]) => void;
  onRemoveFile?: (name: string) => void;
  locationHint?: string;
}) {
  const imageInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const previews = useMemo(
    () =>
      files.map((file) => ({
        file,
        imageUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      })),
    [files]
  );

  useEffect(() => {
    return () => {
      previews.forEach((p) => {
        if (p.imageUrl) URL.revokeObjectURL(p.imageUrl);
      });
    };
  }, [previews]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  async function toggleVoiceRecording() {
    setVoiceError(null);
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      audioInputRef.current?.click();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      recorder.onstop = () => {
        const mime = recorder.mimeType || "audio/webm";
        const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size > 0 && onAddFiles) {
          onAddFiles([new File([blob], `voice-note-${Date.now()}.${ext}`, { type: mime })]);
        }
        stream.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
      };

      recorder.start();
      setRecordSeconds(0);
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        setRecordSeconds((s) => s + 1);
      }, 1000);
    } catch {
      setVoiceError("Microphone permission unavailable — you can attach an audio file instead.");
      audioInputRef.current?.click();
    }
  }

  return (
    <div className="space-y-4">
      {locationHint ? (
        <div className="flex items-center gap-2 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-900">
          <MapPin className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
          <span>{locationHint}</span>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        {(Object.keys(categoryMeta) as IncidentCategory[]).map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => onCategory(key)}
            className={cn(
              "rounded-2xl border bg-white px-3 py-3 text-left text-sm font-medium",
              category === key ? "border-sos-500 ring-2 ring-sos-100" : "border-black/5",
            )}
          >
            {categoryMeta[key].icon} {categoryMeta[key].label}
          </button>
        ))}
      </div>

      <Textarea
        placeholder="What is happening? Optional but helpful."
        value={text}
        onChange={(e) => onText(e.target.value)}
      />

      {(onAddFileList || onAddFiles) ? (
        <div className="space-y-2.5 rounded-2xl border border-slate-200/80 bg-slate-50/80 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-600">
              Attach evidence while reporting (optional)
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                aria-label="Upload image"
                className="sr-only"
                onChange={(e) => {
                  onAddFileList?.(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                aria-label="Add photo or image"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-xs hover:bg-slate-100"
              >
                <ImagePlus className="h-4 w-4 text-blue-600" />
                Photo
              </button>

              <input
                ref={audioInputRef}
                type="file"
                accept="audio/*"
                aria-label="Attach voice audio file"
                className="sr-only"
                onChange={(e) => {
                  onAddFileList?.(e.target.files);
                  e.target.value = "";
                }}
              />
              <button
                type="button"
                onClick={() => void toggleVoiceRecording()}
                aria-label={recording ? "Stop voice recording" : "Record or send voice note"}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold shadow-xs transition",
                  recording
                    ? "border-rose-300 bg-rose-600 text-white"
                    : "border-slate-200 bg-white text-slate-700 hover:bg-slate-100"
                )}
              >
                {recording ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-4 w-4 text-rose-600" />}
                {recording ? `Stop (${recordSeconds}s)` : "Voice"}
              </button>

              <button
                type="button"
                onClick={() => audioInputRef.current?.click()}
                aria-label="Upload audio clip"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 shadow-xs hover:bg-slate-100"
              >
                <FileAudio className="h-4 w-4 text-indigo-600" />
                Audio
              </button>
            </div>
          </div>

          {voiceError ? <p className="text-[11px] text-amber-700">{voiceError}</p> : null}

          {previews.length > 0 ? (
            <ul className="flex flex-wrap gap-2">
              {previews.map(({ file, imageUrl }) => (
                <li
                  key={file.name}
                  className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-2xs"
                >
                  {imageUrl ? (
                    <img src={imageUrl} alt={file.name} className="h-7 w-7 rounded-lg object-cover" />
                  ) : (
                    <Mic className="h-4 w-4 text-rose-600" />
                  )}
                  <span className="max-w-[140px] truncate font-medium text-slate-800">{file.name}</span>
                  {onRemoveFile ? (
                    <button
                      type="button"
                      onClick={() => onRemoveFile(file.name)}
                      aria-label={`Remove ${file.name}`}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
