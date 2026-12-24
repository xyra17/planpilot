"use client";

import type { ComponentPropsWithoutRef } from "react";
import { parseTimeToMinute } from "@/lib/technology/dayScheduler";

function formatClockDraft(value: string) {
  const time = value.trim();
  if (/^\d:\d{2}$/.test(time) && parseTimeToMinute(time) !== undefined) {
    return time.padStart(5, "0");
  }
  const digits = time.replace(/\D/g, "").slice(0, 4);
  return digits.length <= 2 ? digits : `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

type ClockTimeInputProps = Omit<ComponentPropsWithoutRef<"input">, "onChange" | "type"> & {
  onValueChange: (value: string) => void;
};

export function ClockTimeInput({ onValueChange, onKeyDown, ...props }: ClockTimeInputProps) {
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={5}
      {...props}
      onChange={(event) => onValueChange(formatClockDraft(event.target.value))}
      onKeyDown={(event) => {
        const input = event.currentTarget;
        if (input.value.includes(":") && input.selectionStart === input.selectionEnd) {
          if (event.key === "Backspace" && input.selectionStart === 3) {
            event.preventDefault();
            input.setSelectionRange(2, 2);
          }
          if (event.key === "Delete" && input.selectionStart === 2) {
            event.preventDefault();
            input.setSelectionRange(3, 3);
          }
        }
        onKeyDown?.(event);
      }}
    />
  );
}
