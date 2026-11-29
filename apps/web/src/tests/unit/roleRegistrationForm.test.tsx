import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { RegisterPage } from "@/pages/auth/RegisterPage";
import { OperatorApprovalSection } from "@/features/admin/components/OperatorApprovalSection";
import { api } from "@/lib/api";

const mockRegister = vi.fn();
const mockNavigate = vi.fn();

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({
    user: null,
    tokens: null,
    loading: false,
    login: vi.fn(),
    register: mockRegister,
    logout: vi.fn(),
  }),
}));

vi.mock("react-router-dom", async () => {
  const actual = await vi.importActual<typeof import("react-router-dom")>("react-router-dom");
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

describe("Role-Dropdown Registration & Admin Operator Approval", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockRegister.mockReset();
    mockNavigate.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("opens responder-specific and operator-specific forms based on role dropdown selection", async () => {
    render(
      <MemoryRouter>
        <RegisterPage />
      </MemoryRouter>
    );

    const roleSelect = screen.getByLabelText(/Account role/i) as HTMLSelectElement;
    expect(roleSelect.value).toBe("citizen");
    expect(screen.getByText("Citizen Portal")).toBeTruthy();
    expect(screen.queryByLabelText(/Unit code/i)).toBeNull();
    expect(screen.queryByLabelText(/Control desk/i)).toBeNull();

    // Switch to Responder
    fireEvent.change(roleSelect, { target: { value: "responder" } });
    expect(screen.getByText("Responder Onboarding")).toBeTruthy();
    expect(screen.getByLabelText(/Unit code/i)).toBeTruthy();
    expect(screen.getByLabelText(/Responder type/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Register responder unit/i })).toBeTruthy();

    // Fill basic fields + responder unit fields and submit
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: "Dr. Asha Verma" } });
    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: "asha@bhopal.in" } });
    fireEvent.change(screen.getByLabelText(/Phone number/i), { target: { value: "+919876543210" } });
    fireEvent.change(screen.getByLabelText(/Zone \/ Campus code/i), { target: { value: "BHOPAL-CENTRAL" } });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "StrongPass123!" } });
    fireEvent.change(screen.getByLabelText(/Unit code/i), { target: { value: "MED-04" } });
    fireEvent.change(screen.getByLabelText(/Responder type/i), { target: { value: "medical_volunteer" } });

    mockRegister.mockResolvedValue({
      id: "u-resp-1",
      name: "Dr. Asha Verma",
      email: "asha@bhopal.in",
      roles: ["responder"],
      activeRole: "responder",
      campusName: "Bhopal Metro Grid",
      isApproved: false,
    });

    fireEvent.click(screen.getByRole("button", { name: /Register responder unit/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Dr. Asha Verma",
          email: "asha@bhopal.in",
          phone: "+919876543210",
          campusCode: "BHOPAL-CENTRAL",
          role: "responder",
          unitCode: "MED-04",
          responderType: "medical_volunteer",
        })
      );
      expect(screen.getByText(/Responder unit registered — Pending Admin approval/i)).toBeTruthy();
    });

    // Re-render for Operator flow
    cleanup();
    const opSpy = vi.spyOn(api, "requestOperatorAccess").mockResolvedValue({
      ok: true,
      pendingApproval: true,
      status: "pending_approval",
      message: "Operator access request submitted. An administrator must approve your account.",
      userId: "u-op-1",
    });

    render(
      <MemoryRouter>
        <RegisterPage />
      </MemoryRouter>
    );

    const roleSelect2 = screen.getByLabelText(/Account role/i);
    fireEvent.change(roleSelect2, { target: { value: "operator" } });
    expect(screen.getByText("Control Room Access")).toBeTruthy();
    expect(screen.getByLabelText(/Control desk/i)).toBeTruthy();
    expect(screen.getByLabelText(/Operator invite code/i)).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: "Rohan Dispatch" } });
    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: "rohan.op@bhopal.in" } });
    fireEvent.change(screen.getByLabelText(/Phone number/i), { target: { value: "+919988776655" } });
    fireEvent.change(screen.getByLabelText(/Zone \/ Campus code/i), { target: { value: "BHOPAL-NORTH" } });
    fireEvent.change(screen.getByLabelText(/Password/i), { target: { value: "StrongPass123!" } });
    fireEvent.change(screen.getByLabelText(/Control desk/i), { target: { value: "DESK-B2" } });

    fireEvent.click(screen.getByRole("button", { name: /Request operator access/i }));

    await waitFor(() => {
      expect(opSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "Rohan Dispatch",
          email: "rohan.op@bhopal.in",
          phone: "+919988776655",
          campusCode: "BHOPAL-NORTH",
          role: "operator",
          deskCode: "DESK-B2",
        })
      );
      expect(screen.getByText("Operator access request submitted")).toBeTruthy();
    });
  });

  it("allows admins to approve pending operators and provision new operator accounts", async () => {
    const listSpy = vi.spyOn(api, "adminOperators").mockResolvedValue([
      {
        id: "op-1",
        email: "pending.op@bhopal.in",
        fullName: "Pending Dispatcher",
        phone: "+919876500000",
        isActive: false,
      },
    ]);
    const approveSpy = vi.spyOn(api, "approveAdminOperator").mockResolvedValue({
      id: "op-1",
      email: "pending.op@bhopal.in",
      fullName: "Pending Dispatcher",
      phone: "+919876500000",
      isActive: true,
    });
    const createSpy = vi.spyOn(api, "createAdminOperator").mockResolvedValue({
      id: "op-2",
      email: "direct.op@bhopal.in",
      fullName: "Direct Dispatcher",
      phone: "+919123456789",
      isActive: true,
    });

    render(<OperatorApprovalSection />);

    const approveBtn = await screen.findByRole("button", { name: /Approve Operator/i });
    listSpy.mockResolvedValue([
      {
        id: "op-1",
        email: "pending.op@bhopal.in",
        fullName: "Pending Dispatcher",
        phone: "+919876500000",
        isActive: true,
      },
    ]);
    fireEvent.click(approveBtn);

    await waitFor(() => {
      expect(approveSpy).toHaveBeenCalledWith("op-1", true);
    });

    fireEvent.click(screen.getByRole("button", { name: /Provision Operator/i }));
    fireEvent.change(screen.getByLabelText(/Full name/i), { target: { value: "Direct Dispatcher" } });
    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: "direct.op@bhopal.in" } });
    fireEvent.change(screen.getByLabelText(/Phone/i), { target: { value: "+919123456789" } });
    fireEvent.change(screen.getByLabelText(/Initial password/i), { target: { value: "StrongPass123!" } });

    fireEvent.click(screen.getByRole("button", { name: /Create Operator Account/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith({
        fullName: "Direct Dispatcher",
        email: "direct.op@bhopal.in",
        phone: "+919123456789",
        password: "StrongPass123!",
      });
    });
  });
});
