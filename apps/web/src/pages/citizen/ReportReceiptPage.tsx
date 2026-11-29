import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getMyReports } from "@/features/citizen/api/getMyReports";
import { cancelReport } from "@/features/citizen/api/cancelReport";
import { OwnReportReceipt } from "@/features/citizen/components/OwnReportReceipt";
import { IncidentTimeline } from "@/components/coordination/IncidentTimeline";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useEffect, useState } from "react";
import { useLiveEvents } from "@/hooks/useLiveEvents";

export function ReportReceiptPage() {
  const { id } = useParams();
  const queryClient = useQueryClient();
  const { events } = useLiveEvents();
  const [cancelError, setCancelError] = useState<string | null>(null);

  useEffect(() => {
    if (events.length === 0) return;
    const latest = events[0];
    if (
      latest.type === "report.cancelled" ||
      latest.type === "incident.updated" ||
      latest.type === "incident.merged" ||
      latest.type === "incident.split" ||
      latest.type === "report.received" ||
      latest.type === "ai.assessment.ready" ||
      latest.type === "assignment.offered" ||
      latest.type === "assignment.updated" ||
      latest.type === "assignment.expired" ||
      latest.type === "assignment.failed"
    ) {
      void queryClient.invalidateQueries({ queryKey: ["citizen-report", id] });
      void queryClient.invalidateQueries({ queryKey: ["my-reports"] });
    }
  }, [events, id, queryClient]);

  const singleQuery = useQuery({
    queryKey: ["citizen-report", id],
    queryFn: () => api.getReport(id!),
    enabled: Boolean(id),
    retry: false,
  });

  const listQuery = useQuery({
    queryKey: ["my-reports"],
    queryFn: getMyReports,
    enabled: !singleQuery.data,
  });

  const cancelMutation = useMutation({
    mutationFn: () => cancelReport(id!, "Cancelled by citizen from receipt view"),
    onSuccess: () => {
      setCancelError(null);
      void queryClient.invalidateQueries({ queryKey: ["citizen-report", id] });
      void queryClient.invalidateQueries({ queryKey: ["my-reports"] });
    },
    onError: (err: unknown) => {
      const data = (err as { response?: { data?: { message?: string; detail?: string } } })?.response?.data;
      const msg = data?.message || data?.detail || "Report cannot be cancelled once dispatched.";
      setCancelError(msg);
    },
  });

  const report = singleQuery.data ?? listQuery.data?.find((r) => r.id === id);

  if (singleQuery.isLoading && !report) return <p>Loading receipt…</p>;
  if (!report) return <p>Report not found.</p>;

  const isCancelled = report.processingState === "cancelled" || Boolean(report.cancelledReason);
  const currentStatus = isCancelled ? "cancelled" : (report.incidentStatus ?? "reported");
  const statusNoteMap: Record<string, string> = {
    reported: `AI status: ${report.processingState.replaceAll("_", " ")}`,
    under_review: "Operator reviewing report",
    confirmed: "Incident verified · awaiting responder dispatch",
    assigned: "Responder unit assigned",
    en_route: "Responder en route to your location",
    on_scene: "Responder arrived on scene",
    resolved: "Incident resolved",
    closed: "Incident closed",
    cancelled: report.cancelledReason || "Cancelled by citizen",
  };
  const timelineEvents = [
    {
      id: "e1",
      incidentId: report.incidentId ?? report.id,
      to: currentStatus,
      at: report.createdAt,
      actorRole: currentStatus === "reported" || currentStatus === "cancelled" ? "citizen" : "responder",
      note: report.cancelledReason || statusNoteMap[currentStatus] || `Status: ${currentStatus.replaceAll("_", " ")}`,
    },
  ];

  return (
    <div className="space-y-4">
      <OwnReportReceipt report={report} />
      <div className="rounded-3xl bg-white p-5 shadow-card">
        <h2 className="mb-3 font-semibold">Timeline</h2>
        <IncidentTimeline events={timelineEvents} />
        {!isCancelled ? (
          <div className="mt-4 space-y-2">
            <Button
              variant="outline"
              size="sm"
              disabled={cancelMutation.isPending}
              onClick={() => cancelMutation.mutate()}
            >
              {cancelMutation.isPending ? "Cancelling…" : "Cancel report"}
            </Button>
            {cancelError ? <p className="text-xs text-sos-600">{cancelError}</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
