import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { Link, useNavigate } from "react-router-dom";
import { routes } from "@/config/routes.config";
import { operatorAccessRequest } from "../api/register";
import type { RegistrationRole } from "@/types/auth";
import type { ResponderCapability, ResponderProfile } from "@/types/responder";

const CAPABILITY_OPTIONS: { value: ResponderCapability; label: string }[] = [
  { value: "first_aid", label: "First Aid" },
  { value: "firefighting", label: "Firefighting" },
  { value: "rescue", label: "Rescue" },
  { value: "hazard", label: "Hazard Response" },
  { value: "security_patrol", label: "Security Patrol" },
];

const RESPONDER_TYPE_OPTIONS: {
  value: ResponderProfile["type"];
  label: string;
  defaultCapabilities: ResponderCapability[];
}[] = [
  {
    value: "campus_security",
    label: "Campus / Area Security",
    defaultCapabilities: ["security_patrol", "first_aid"],
  },
  {
    value: "medical_volunteer",
    label: "Medical / Paramedic Unit",
    defaultCapabilities: ["first_aid", "rescue"],
  },
  {
    value: "fire_warden",
    label: "Fire & Smoke Warden",
    defaultCapabilities: ["firefighting", "hazard"],
  },
  {
    value: "volunteer",
    label: "Trained Community Volunteer",
    defaultCapabilities: ["first_aid", "security_patrol"],
  },
];

const schema = z.object({
  role: z.enum(["citizen", "responder", "operator"]),
  name: z.string().trim().min(2, "Full name must be at least 2 characters"),
  email: z.string().trim().email("Enter a valid email address"),
  phone: z.string().trim().min(7, "Enter a valid contact phone number"),
  password: z.string().min(8, "Password must be at least 8 characters"),
  campusCode: z.string().trim().min(2, "Zone / Campus code is required"),
  unitCode: z.string().trim().optional(),
  responderType: z.enum(["campus_security", "volunteer", "medical_volunteer", "fire_warden"]).optional(),
  deskCode: z.string().trim().optional(),
  inviteCode: z.string().trim().optional(),
});

type FormValues = z.infer<typeof schema>;

function extractErrorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "response" in err) {
    const resp = (err as { response?: { data?: { detail?: unknown; message?: unknown } } }).response;
    const detail = resp?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    if (typeof detail === "object" && detail !== null && "message" in detail) {
      const msg = (detail as { message?: unknown }).message;
      if (typeof msg === "string" && msg.trim()) return msg;
    }
    if (typeof resp?.data?.message === "string" && resp.data.message.trim()) {
      return resp.data.message;
    }
  }
  if (err instanceof Error && err.message) return err.message;
  return "Registration failed. Please check your details and try again.";
}

export function RegisterForm({ onRoleChange }: { onRoleChange?: (role: RegistrationRole) => void }) {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [capabilities, setCapabilities] = useState<ResponderCapability[]>(["security_patrol", "first_aid"]);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingNotice, setPendingNotice] = useState<{
    role: "responder" | "operator";
    title: string;
    message: string;
    activeNow: boolean;
  } | null>(null);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      role: "citizen",
      name: "",
      email: "",
      phone: "",
      password: "",
      campusCode: "",
      unitCode: "",
      responderType: "campus_security",
      deskCode: "",
      inviteCode: "",
    },
  });

  const selectedRole = form.watch("role");
  const inviteCode = form.watch("inviteCode");

  function toggleCapability(cap: ResponderCapability) {
    setCapabilities((prev) =>
      prev.includes(cap) ? (prev.length > 1 ? prev.filter((item) => item !== cap) : prev) : [...prev, cap]
    );
  }

  function handleRoleChange(nextRole: RegistrationRole) {
    form.setValue("role", nextRole);
    setSubmitError(null);
    onRoleChange?.(nextRole);
  }

  function handleResponderTypeChange(nextType: ResponderProfile["type"]) {
    form.setValue("responderType", nextType);
    const preset = RESPONDER_TYPE_OPTIONS.find((opt) => opt.value === nextType);
    if (preset) {
      setCapabilities(preset.defaultCapabilities);
    }
  }

  if (pendingNotice) {
    return (
      <div className="space-y-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
        <div className="text-sm font-bold text-emerald-950">{pendingNotice.title}</div>
        <p className="text-xs leading-relaxed text-emerald-900">{pendingNotice.message}</p>
        <div className="flex flex-col gap-2 pt-1">
          {pendingNotice.role === "responder" && (
            <Button variant="brand" type="button" onClick={() => navigate(routes.responder.feed)}>
              Continue to Responder Portal
            </Button>
          )}
          <Link
            to={routes.login}
            className="inline-flex h-10 items-center justify-center rounded-xl border border-slate-200 bg-white px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            {pendingNotice.activeNow ? "Proceed to Sign In" : "Back to Sign In"}
          </Link>
        </div>
      </div>
    );
  }

  const buttonLabel =
    selectedRole === "responder"
      ? "Register responder unit"
      : selectedRole === "operator"
        ? inviteCode?.trim()
          ? "Create operator account"
          : "Request operator access"
        : "Create citizen account";

  return (
    <form
      className="space-y-4"
      onSubmit={form.handleSubmit(async (values) => {
        setSubmitError(null);
        try {
          if (values.role === "operator") {
            const res = await operatorAccessRequest({
              name: values.name,
              email: values.email,
              password: values.password,
              phone: values.phone,
              campusCode: values.campusCode,
              role: "operator",
              deskCode: values.deskCode,
              inviteCode: values.inviteCode,
            });
            setPendingNotice({
              role: "operator",
              title: res.pendingApproval ? "Operator access request submitted" : "Operator account activated",
              message: res.message,
              activeNow: !res.pendingApproval,
            });
            return;
          }

          if (values.role === "responder") {
            if (values.unitCode && values.unitCode.length < 2) {
              form.setError("unitCode", { message: "Unit code must be at least 2 characters" });
              return;
            }
            const user = await register({
              name: values.name,
              email: values.email,
              password: values.password,
              phone: values.phone,
              campusCode: values.campusCode,
              role: "responder",
              unitCode: values.unitCode || undefined,
              responderType: values.responderType || "campus_security",
              capabilities,
            });
            if (user.isApproved) {
              navigate(routes.responder.feed);
            } else {
              setPendingNotice({
                role: "responder",
                title: "Responder unit registered — Pending Admin approval",
                message:
                  "Your basic account is active, and your field unit profile is queued for administrator approval before dispatch offers can be assigned to you.",
                activeNow: false,
              });
            }
            return;
          }

          await register({
            name: values.name,
            email: values.email,
            password: values.password,
            phone: values.phone,
            campusCode: values.campusCode,
            role: "citizen",
          });
          navigate(routes.citizen.home);
        } catch (err) {
          setSubmitError(extractErrorMessage(err));
        }
      })}
    >
      <div>
        <Label htmlFor="role">Account role</Label>
        <select
          id="role"
          aria-label="Account role"
          value={selectedRole}
          onChange={(e) => handleRoleChange(e.target.value as RegistrationRole)}
          className="mt-1 flex h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm font-medium text-slate-900 shadow-xs focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
        >
          <option value="citizen">Citizen — Report emergencies &amp; SOS</option>
          <option value="responder">Field Responder — Medical / Fire / Rescue / Security</option>
          <option value="operator">Control Room Operator — Dispatch &amp; triage</option>
        </select>
      </div>

      <div className="space-y-3 border-t border-slate-100 pt-3">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Basic information</p>
        <div>
          <Label htmlFor="name">Full name</Label>
          <Input id="name" placeholder="Your full name" className="mt-1" {...form.register("name")} />
          {form.formState.errors.name && (
            <p className="mt-1 text-xs text-rose-600">{form.formState.errors.name.message}</p>
          )}
        </div>
        <div>
          <Label htmlFor="email">Email</Label>
          <Input id="email" type="email" placeholder="you@example.com" className="mt-1" {...form.register("email")} />
          {form.formState.errors.email && (
            <p className="mt-1 text-xs text-rose-600">{form.formState.errors.email.message}</p>
          )}
        </div>
        <div>
          <Label htmlFor="phone">Phone number</Label>
          <Input id="phone" type="tel" placeholder="+91 98765 43210" className="mt-1" {...form.register("phone")} />
          {form.formState.errors.phone && (
            <p className="mt-1 text-xs text-rose-600">{form.formState.errors.phone.message}</p>
          )}
        </div>
        <div>
          <Label htmlFor="campus">Zone / Campus code</Label>
          <Input id="campus" placeholder="e.g. BHOPAL-CENTRAL" className="mt-1" {...form.register("campusCode")} />
          {form.formState.errors.campusCode && (
            <p className="mt-1 text-xs text-rose-600">{form.formState.errors.campusCode.message}</p>
          )}
        </div>
        <div>
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            placeholder="Minimum 8 characters"
            className="mt-1"
            {...form.register("password")}
          />
          {form.formState.errors.password && (
            <p className="mt-1 text-xs text-rose-600">{form.formState.errors.password.message}</p>
          )}
        </div>
      </div>

      {selectedRole === "citizen" && (
        <div className="rounded-2xl border border-sky-100 bg-sky-50/60 px-3.5 py-2.5 text-xs text-sky-900">
          Citizens receive immediate access to SOS triggers, emergency reporting, and safety alerts.
        </div>
      )}

      {selectedRole === "responder" && (
        <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/40 p-4">
          <p className="text-xs font-bold text-emerald-950">Responder unit details</p>
          <div>
            <Label htmlFor="unitCode">Unit code (optional)</Label>
            <Input id="unitCode" placeholder="e.g. MED-04 or FIRE-02" className="mt-1" {...form.register("unitCode")} />
            {form.formState.errors.unitCode && (
              <p className="mt-1 text-xs text-rose-600">{form.formState.errors.unitCode.message}</p>
            )}
          </div>
          <div>
            <Label htmlFor="responderType">Responder type</Label>
            <select
              id="responderType"
              aria-label="Responder type"
              value={form.watch("responderType") || "campus_security"}
              onChange={(e) => handleResponderTypeChange(e.target.value as ResponderProfile["type"])}
              className="mt-1 flex h-11 w-full rounded-2xl border border-slate-200 bg-white px-4 text-sm text-slate-900 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
            >
              {RESPONDER_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-700">Field capabilities</p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {CAPABILITY_OPTIONS.map((cap) => {
                const active = capabilities.includes(cap.value);
                return (
                  <button
                    key={cap.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleCapability(cap.value)}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? "border-emerald-600 bg-emerald-600 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {cap.label}
                  </button>
                );
              })}
            </div>
          </div>
          <p className="text-[11px] text-emerald-900">
            Admin vetting notice: An administrator must approve your unit before dispatch offers arrive.
          </p>
        </div>
      )}

      {selectedRole === "operator" && (
        <div className="space-y-3 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4">
          <p className="text-xs font-bold text-indigo-950">Control room operator details</p>
          <div>
            <Label htmlFor="deskCode">Control desk / Shift ID (optional)</Label>
            <Input id="deskCode" placeholder="e.g. DESK-A1" className="mt-1" {...form.register("deskCode")} />
          </div>
          <div>
            <Label htmlFor="inviteCode">Operator invite code (optional)</Label>
            <Input
              id="inviteCode"
              placeholder="Leave blank to request Admin approval"
              className="mt-1"
              {...form.register("inviteCode")}
            />
          </div>
          <p className="text-[11px] text-indigo-900">
            Operator sign-in activates once an Administrator approves your request (or immediately with a valid invite code).
          </p>
        </div>
      )}

      {submitError && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-800">
          {submitError}
        </div>
      )}

      <Button variant="brand" className="w-full shadow-md shadow-blue-500/20" type="submit" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? "Submitting..." : buttonLabel}
      </Button>
    </form>
  );
}
