import type { Metadata } from "next";
import { AuthProvider } from "@/components/technology/AuthProvider";

export const metadata: Metadata = { title: "QuickDesk · PlanPilot" };

export default function QuickWorkbenchLayout({ children }: { children: React.ReactNode }) {
  return <AuthProvider>{children}</AuthProvider>;
}
