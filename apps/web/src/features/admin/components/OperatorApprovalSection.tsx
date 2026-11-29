import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Clock, Plus, RefreshCw, ShieldAlert, ShieldCheck, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import type { OperatorAdminAccount } from "@/types/auth";

export function OperatorApprovalSection() {
  const [operators, setOperators] = useState<OperatorAdminAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [creating, setCreating] = useState(false);

  const loadOperators = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (typeof api.adminOperators !== "function") {
        setOperators([]);
        return;
      }
      const rows = await api.adminOperators();
      setOperators(rows);
    } catch {
      setError("Failed to load control room operators from /admin/operators.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOperators();
  }, [loadOperators]);

  async function handleToggle(op: OperatorAdminAccount) {
    if (typeof api.approveAdminOperator !== "function") return;
    setBusyId(op.id);
    setError(null);
    try {
      await api.approveAdminOperator(op.id, !op.isActive);
      await loadOperators();
    } catch {
      setError(`Failed to update operator status for ${op.email}.`);
    } finally {
      setBusyId(null);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (typeof api.createAdminOperator !== "function") return;
    if (fullName.trim().length < 2 || !email.includes("@") || password.length < 8) {
      setError("Enter full name (min 2 chars), valid email, and password (min 8 chars).");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      await api.createAdminOperator({
        fullName: fullName.trim(),
        email: email.trim(),
        phone: phone.trim() || undefined,
        password,
      });
      setFullName("");
      setEmail("");
      setPhone("");
      setPassword("");
      setShowCreate(false);
      await loadOperators();
    } catch {
      setError("Could not provision operator account (email may already exist).");
    } finally {
      setCreating(false);
    }
  }

  const pendingCount = operators.filter((o) => !o.isActive).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold text-slate-900">Control Room Operators</h2>
          <p className="text-xs text-slate-500">
            Approve operator sign-up requests ({pendingCount} pending) or directly provision dispatch staff.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setShowCreate((prev) => !prev)}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            {showCreate ? "Close form" : "Provision Operator"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void loadOperators()} disabled={loading}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {showCreate && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="grid gap-3 rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 sm:grid-cols-2"
        >
          <div>
            <Label htmlFor="op-name">Full name</Label>
            <Input
              id="op-name"
              placeholder="Control Room Officer"
              className="mt-1"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="op-email">Email</Label>
            <Input
              id="op-email"
              type="email"
              placeholder="operator@resqai.org"
              className="mt-1"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="op-phone">Phone (optional)</Label>
            <Input
              id="op-phone"
              type="tel"
              placeholder="+91 98765 43210"
              className="mt-1"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div>
            <Label htmlFor="op-password">Initial password</Label>
            <Input
              id="op-password"
              type="password"
              placeholder="Minimum 8 characters"
              className="mt-1"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2 flex justify-end">
            <Button variant="command" size="sm" type="submit" disabled={creating}>
              <UserCheck className="mr-1.5 h-3.5 w-3.5" />
              {creating ? "Provisioning..." : "Create Operator Account"}
            </Button>
          </div>
        </form>
      )}

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
      )}

      {loading ? (
        <div className="space-y-2 py-4">
          <div className="h-14 animate-pulse rounded-xl bg-slate-100" />
        </div>
      ) : operators.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 py-8 text-center text-xs text-slate-500">
          No control room operator requests or accounts registered yet.
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {operators.map((op) => (
            <div key={op.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <div className="font-semibold text-slate-900">{op.fullName}</div>
                <div className="text-xs text-slate-500">
                  {op.email}
                  {op.phone ? ` · ${op.phone}` : ""}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {op.isActive ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-xs font-medium text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Active Operator
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-xs font-medium text-amber-800">
                    <Clock className="h-3.5 w-3.5" />
                    Pending Approval
                  </span>
                )}
                <Button
                  size="sm"
                  variant={op.isActive ? "outline" : "command"}
                  disabled={busyId === op.id}
                  onClick={() => void handleToggle(op)}
                >
                  {op.isActive ? (
                    <>
                      <ShieldAlert className="mr-1.5 h-3.5 w-3.5 text-rose-600" />
                      Revoke Operator
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="mr-1.5 h-3.5 w-3.5" />
                      Approve Operator
                    </>
                  )}
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}