import { useState } from "react";
import { Link } from "react-router-dom";
import { RegisterForm } from "@/features/auth/components/RegisterForm";
import { DisclaimerBanner } from "@/components/common/DisclaimerBanner";
import { routes } from "@/config/routes.config";
import type { RegistrationRole } from "@/types/auth";

const ROLE_META: Record<
  RegistrationRole,
  { badge: string; badgeClass: string; subtitle: string }
> = {
  citizen: {
    badge: "Citizen Portal",
    badgeClass: "border-sky-200 bg-sky-50 text-sky-700",
    subtitle: "Select your account role below. Citizens receive instant portal access.",
  },
  responder: {
    badge: "Responder Onboarding",
    badgeClass: "border-emerald-200 bg-emerald-50 text-emerald-700",
    subtitle: "Register your field response unit. Dispatch privileges unlock after admin approval.",
  },
  operator: {
    badge: "Control Room Access",
    badgeClass: "border-indigo-200 bg-indigo-50 text-indigo-700",
    subtitle: "Request control room operator credentials. Requires admin approval or invite code.",
  },
};

export function RegisterPage() {
  const [selectedRole, setSelectedRole] = useState<RegistrationRole>("citizen");
  const meta = ROLE_META[selectedRole];

  return (
    <div className="min-h-dvh bg-[#F8FAFC] text-slate-900">
      <DisclaimerBanner />
      <div className="mx-auto flex max-w-md flex-col justify-center px-4 py-12">
        <div className="rounded-3xl border border-slate-200/80 bg-white p-7 shadow-sm sm:p-9">
          <div className="mb-6 flex items-center justify-between">
            <img src="/logo.png" alt="ResQAI" className="h-9 w-auto object-contain" />
            <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
              {meta.badge}
            </span>
          </div>
          <h1 className="font-display text-2xl font-extrabold tracking-tight text-slate-900">Create account</h1>
          <p className="mt-1.5 text-xs text-slate-500">{meta.subtitle}</p>
          <div className="mt-6">
            <RegisterForm onRoleChange={setSelectedRole} />
          </div>
          <p className="mt-5 text-center text-xs text-slate-500">
            Already registered?{" "}
            <Link to={routes.login} className="font-semibold text-blue-600 hover:underline">
              Sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
