import type { Role } from "./common";
import type { ResponderCapability, ResponderProfile } from "./responder";

export type RegistrationRole = "citizen" | "responder" | "operator";

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  roles: Role[];
  activeRole: Role;
  campusName: string;
  isApproved?: boolean;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  campusCode: string;
  phone?: string;
  role?: RegistrationRole;
  unitCode?: string;
  responderType?: ResponderProfile["type"];
  capabilities?: ResponderCapability[];
  deskCode?: string;
  inviteCode?: string;
}

export interface OperatorAccessResponse {
  ok: boolean;
  pendingApproval: boolean;
  status: string;
  message: string;
  userId?: string;
}

export interface OperatorAdminAccount {
  id: string;
  email: string;
  fullName: string;
  phone?: string | null;
  isActive: boolean;
  createdAt?: string | null;
}

export interface CreateOperatorPayload {
  fullName: string;
  email: string;
  phone?: string;
  password: string;
}
