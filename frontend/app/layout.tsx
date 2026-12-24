import type { Metadata } from "next";
import "./globals.css";
import { KnowledgeProvider } from "@/lib/knowledge-context";

export const metadata: Metadata = {
  title: "PlanPilot - 个人工作台",
  description: "跟进工作事项、安排今日任务和记录交付",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" data-scroll-behavior="smooth" suppressHydrationWarning>
      <body>
        <KnowledgeProvider>
          {children}
        </KnowledgeProvider>
      </body>
    </html>
  );
}
