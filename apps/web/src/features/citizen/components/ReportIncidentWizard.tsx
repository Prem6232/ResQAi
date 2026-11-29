import { useCallback, useEffect, useRef, useState } from "react";
import { StepCategoryDetails } from "./StepCategoryDetails";
import { StepMediaUpload } from "./StepMediaUpload";
import { StepLocationConfirm } from "./StepLocationConfirm";
import { Button } from "@/components/ui/button";
import type { IncidentCategory } from "@/types/incident";
import { useSubmitSOS } from "../hooks/useSubmitSOS";
import { useNavigate } from "react-router-dom";
import { routes } from "@/config/routes.config";
import { mapConfig } from "@/config/map.config";
import { useMediaUploader } from "../hooks/useMediaUploader";
import { useGeolocation } from "@/hooks/useGeolocation";
import { api } from "@/lib/api";
import type { GeoPoint } from "@/types/common";

export function ReportIncidentWizard({ initialCategory }: { initialCategory?: IncidentCategory }) {
  const [step, setStep] = useState(0);
  const [category, setCategory] = useState<IncidentCategory>(initialCategory ?? "other");
  const [text, setText] = useState("");
  const [label, setLabel] = useState("");
  const [point, setPoint] = useState<GeoPoint>({
    lat: mapConfig.campusCenter.lat,
    lng: mapConfig.campusCenter.lng,
    source: "unknown",
  });
  const [gpsLoading, setGpsLoading] = useState(false);
  const manualPickRef = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const { files, add, addFiles, remove } = useMediaUploader();
  const geo = useGeolocation();
  const submit = useSubmitSOS();
  const nav = useNavigate();

  const requestCurrentLocation = useCallback(async () => {
    setGpsLoading(true);
    try {
      const resolved = await geo.request();
      if (resolved && !manualPickRef.current) {
        setPoint(resolved);
      }
    } finally {
      setGpsLoading(false);
    }
  }, [geo]);

  useEffect(() => {
    void requestCurrentLocation();
    // Request device GPS once when opening the incident reporting form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePointChange = (next: GeoPoint) => {
    manualPickRef.current = next.source === "manual_map";
    setPoint(next);
  };

  const steps = ["Details", "Media", "Location"];
  const locationHint = gpsLoading
    ? "Fetching your current GPS location..."
    : point.source === "gps"
      ? `Current GPS attached: ${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}${point.accuracyMeters ? ` (±${Math.round(point.accuracyMeters)} m)` : ""}`
      : geo.error
        ? "GPS unavailable — you can tap your location on Step 3."
        : undefined;

  return (
    <div>
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-700/40">
        Step {step + 1} of 3 · {steps[step]}
      </p>
      <div className="mt-4">
        {step === 0 ? (
          <StepCategoryDetails
            category={category}
            text={text}
            onCategory={setCategory}
            onText={setText}
            files={files}
            onAddFileList={add}
            onAddFiles={addFiles}
            onRemoveFile={remove}
            locationHint={locationHint}
          />
        ) : null}
        {step === 1 ? <StepMediaUpload files={files} onAdd={add} onAddFiles={addFiles} onRemove={remove} /> : null}
        {step === 2 ? (
          <StepLocationConfirm
            label={label}
            onLabel={setLabel}
            point={point}
            onPoint={handlePointChange}
            gpsError={geo.error}
            gpsLoading={gpsLoading}
            onRequestGps={() => {
              manualPickRef.current = false;
              void requestCurrentLocation();
            }}
          />
        ) : null}
      </div>
      {submitError ? <p className="mt-3 text-xs text-sos-600">{submitError}</p> : null}
      <div className="mt-6 flex gap-2">
        {step > 0 ? (
          <Button variant="outline" onClick={() => setStep((s) => s - 1)}>
            Back
          </Button>
        ) : null}
        {step < 2 ? (
          <Button className="flex-1" onClick={() => setStep((s) => s + 1)}>
            Continue
          </Button>
        ) : (
          <Button
            className="flex-1"
            disabled={submit.isPending || submitting}
            onClick={async () => {
              setSubmitting(true);
              setSubmitError(null);
              try {
                const uploadedIds =
                  files.length > 0 && navigator.onLine !== false
                    ? (await Promise.all(files.map((f) => api.requestMediaUpload(f)))).filter(
                        (id): id is string => Boolean(id)
                      )
                    : [];

                const hasAudioOnly = files.some((f) => f.type.startsWith("audio/")) && !text.trim();
                const derivedLabel =
                  label.trim() ||
                  (point.source === "gps"
                    ? `Current GPS (${point.lat.toFixed(4)}, ${point.lng.toFixed(4)})`
                    : point.source === "manual_map"
                      ? "Bhopal Metro (map pin)"
                      : "LOCATION UNKNOWN — Call Citizen");

                const result = await submit.mutateAsync({
                  category,
                  text: text.trim() || (hasAudioOnly ? "Voice note incident report" : "Incident reported from citizen portal"),
                  location: point,
                  locationLabel: derivedLabel,
                  channel: hasAudioOnly ? "voice" : "form",
                  mediaAssetIds: uploadedIds,
                });
                if (result.queued) nav(routes.citizen.reports);
                else nav(routes.citizen.report(result.report.id));
              } catch {
                setSubmitError("Unable to submit incident report. Please check your connection and try again.");
              } finally {
                setSubmitting(false);
              }
            }}
          >
            {submitting || submit.isPending ? "Submitting…" : "Submit report"}
          </Button>
        )}
      </div>
    </div>
  );
}
