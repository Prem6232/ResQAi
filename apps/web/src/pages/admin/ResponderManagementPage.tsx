import { CommandShell } from "@/components/common/CommandShell";
import { OperatorApprovalSection } from "@/features/admin/components/OperatorApprovalSection";
import { ResponderApprovalTable } from "@/features/admin/components/ResponderApprovalTable";

export function ResponderManagementPage() {
  return (
    <CommandShell mode="admin" title="Responder & Operator management">
      <div className="space-y-6">
        <div className="rounded-3xl bg-white p-5 shadow-card">
          <ResponderApprovalTable />
        </div>
        <div className="rounded-3xl bg-white p-5 shadow-card">
          <OperatorApprovalSection />
        </div>
      </div>
    </CommandShell>
  );
}
