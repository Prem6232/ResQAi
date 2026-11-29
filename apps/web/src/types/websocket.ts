export interface WsEvent {
  id: string;
  type:
    | "report.received"
    | "report.cancelled"
    | "incident.updated"
    | "incident.merged"
    | "incident.split"
    | "assignment.offered"
    | "assignment.updated"
    | "assignment.expired"
    | "assignment.failed"
    | "responder.location"
    | "ai.assessment.ready"
    | "alert.broadcast"
    | "campus.evacuation"
    | "incident.critical_alert"
    | "notification.created";
  occurredAt: string;
  incidentId?: string;
  payload: Record<string, unknown>;
}
