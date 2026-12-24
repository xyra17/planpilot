import { BrainCircuit, CheckCircle2, ShieldCheck } from "lucide-react";

import { AppBrand } from "@/components/app/AppBrand";
import { AuthNativeThemeBoundary } from "@/components/auth/AuthNativeThemeBoundary";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <AuthNativeThemeBoundary>
      <main className="pp-auth-shell pp-auth-native">
        <section className="pp-auth-story">
          <div className="pp-auth-ambient" aria-hidden="true" />
          <AppBrand href="/studio/work" />
          <div className="pp-auth-story-copy">
            <span>PLANPILOT · 个人工作台</span>
            <h1 className="pp-auth-definition">
              <span>跟进手上的事，</span>
              <span>按时交付。</span>
            </h1>
            <p>用 PlanPilot 跟进交付事项、安排今日工作，并把关键决定和交付结果留在同一个工作台。</p>
            <div className="pp-auth-points">
              <div><CheckCircle2 size={17} /><span><strong>今日工作</strong><small>安排今天可完成的下一步</small></span></div>
              <div><BrainCircuit size={17} /><span><strong>任务跟进</strong><small>查看截止日期、依赖与阻塞</small></span></div>
              <div><ShieldCheck size={17} /><span><strong>工作记录</strong><small>保留会议结论和交付依据</small></span></div>
            </div>
          </div>
          <p className="pp-auth-footnote">你的记录保存在个人工作空间。</p>
        </section>
        <section className="pp-auth-content">{children}</section>
      </main>
    </AuthNativeThemeBoundary>
  );
}
