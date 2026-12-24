"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";

import { useAuth } from "@/components/technology/AuthProvider";
import { GoalFormSurface } from "@/components/technology/GoalFormSurface";
import { useGoalStore } from "@/lib/stores/goalStore";
import { PRODUCT_STORAGE_KEYS, readProductArray, writeProductArray } from "@/lib/technology/productData";

export function GoalCreateDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { status: authStatus } = useAuth();
  const createGoal = useGoalStore((state) => state.createGoal);
  const [title, setTitle] = useState("");
  const [deadline, setDeadline] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [baseline, setBaseline] = useState("");
  const [successCriteria, setSuccessCriteria] = useState("");
  const [constraintsText, setConstraintsText] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const creating = useRef(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = title.trim();
    if (!name || creating.current || authStatus === "loading") return;
    creating.current = true;
    setFormError("");
    setIsSubmitting(true);

    const constraints = {
      ...(constraintsText.trim() && { notes: constraintsText.trim() }),
      ...(followUpDate && { follow_up_date: followUpDate }),
    };
    const details = {
      baseline: baseline.trim() || null,
      success_criteria: successCriteria.split("\n").map((value) => value.trim()).filter(Boolean),
      constraints,
    };
    let id: string;

    try {
      if (authStatus === "authenticated") {
        const created = await createGoal({
          type: "work",
          title: name,
          deadline,
          daily_hours: 0,
          current_level: "beginner",
          work_schedule: "all",
          kb_id: null,
          meta: {},
          description: successCriteria.trim() || null,
          ...details,
        });
        id = created.id;
      } else {
        id = `local-goal-${crypto.randomUUID()}`;
        const localGoal = {
          id,
          name,
          title: name,
          type: "工作事项",
          apiType: "work",
          progress: 0,
          deadline: deadline
            ? new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" }).format(new Date(`${deadline}T00:00:00`))
            : "待设置",
          deadlineDate: deadline,
          daily: "0 分钟",
          daily_hours: 0,
          current_level: "beginner",
          work_schedule: "all",
          status: "active",
          contract: details,
          taskSummary: "0 / 0 个任务",
          rhythmSummary: "尚未开始",
          currentLevel: "beginner",
          workSchedule: "all",
        };
        const current = readProductArray<typeof localGoal>(PRODUCT_STORAGE_KEYS.goals, []);
        writeProductArray(PRODUCT_STORAGE_KEYS.goals, [localGoal, ...current], { notifyPilo: true });
      }
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "事项创建失败，请稍后重试。");
      creating.current = false;
      setIsSubmitting(false);
      return;
    }

    router.replace(`/studio/work/goals/${encodeURIComponent(id)}`);
  }

  return (
    <GoalFormSurface
      presentation="dialog"
      mode="create"
      type="work"
      title={title}
      deadline={deadline}
      followUpDate={followUpDate}
      dailyHours={0}
      workSchedule="all"
      currentLevel="beginner"
      baseline={baseline}
      successCriteria={successCriteria}
      constraintsText={constraintsText}
      isSubmitting={isSubmitting}
      authPending={authStatus === "loading"}
      error={formError}
      cancelHref="/studio/work/goals"
      onCancel={onClose}
      onTitleChange={setTitle}
      onDeadlineChange={setDeadline}
      onFollowUpDateChange={setFollowUpDate}
      onBaselineChange={setBaseline}
      onSuccessCriteriaChange={setSuccessCriteria}
      onConstraintsTextChange={setConstraintsText}
      onSubmit={handleSubmit}
    />
  );
}
