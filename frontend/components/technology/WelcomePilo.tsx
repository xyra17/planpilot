"use client";

import { useEffect, useState } from "react";
import { useReducedMotion } from "motion/react";
import { PiloAvatar } from "./PiloAvatar";

const reactions = ["greeting", "waiting", "tea-break", "capture-idea"] as const;
type Action = typeof reactions[number] | "nap" | "stretching";

function IdlePilo({ lively }: { lively: boolean }) {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    let timer: number;
    const advance = (index: number) => {
      setFrame(index);
      const durations = [(lively ? 2200 : 3800) + Math.random() * 2400, 170, 90, 120, 140, 440];
      timer = window.setTimeout(() => advance((index + 1) % durations.length), durations[index]);
    };
    advance(0);
    return () => window.clearTimeout(timer);
  }, [lively]);
  return <PiloAvatar mood="idle" size={90} frameOverride={frame} />;
}

export function WelcomePilo({ listening, lively }: { listening: boolean; lively: boolean }) {
  const reduced = useReducedMotion();
  const [hidden, setHidden] = useState(false);
  const [hover, setHover] = useState(false);
  const [focused, setFocused] = useState(false);
  const [ready, setReady] = useState(false);
  const [action, setAction] = useState<Action | null>(null);
  const [phase, setPhase] = useState<"entering" | "holding" | "leaving">("entering");
  const attentive = hover || focused;
  const still = reduced || hidden;

  useEffect(() => {
    // Start the one-shot wave only once the atlas can actually be painted.
    const atlas = new Image();
    let cancelled = false;
    atlas.src = "/pilo/v2/spritesheet.webp";
    atlas.decode().then(() => {
      if (cancelled) return;
      setReady(true);
      if (!document.hidden && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setAction("greeting");
      }
    }).catch(() => { /* Keep the original still portrait if the atlas is unavailable. */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const sync = () => {
      setHidden(document.hidden);
      if (document.hidden) setHover(false);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);

  useEffect(() => {
    if (still || listening) setAction(null);
  }, [still, listening, ready]);

  useEffect(() => {
    if (!action) return;
    const life = action === "tea-break" || action === "capture-idea" || action === "nap";
    const duration = action === "nap" ? 6500 : life ? 1700 : action === "waiting" ? 1900 : 900;
    const timers = [window.setTimeout(() => setAction(null), duration)];
    if (life) {
      timers.push(window.setTimeout(() => setPhase("holding"), 470),
        window.setTimeout(() => setPhase("leaving"), duration - 410));
    }
    return () => timers.forEach(window.clearTimeout);
  }, [action]);

  useEffect(() => {
    if (!ready || still || attentive || listening || (action && action !== "nap" && action !== "stretching")) return;
    let timer: number;
    const reset = () => {
      window.clearTimeout(timer);
      if (action) {
        setAction(null);
        return;
      }
      timer = window.setTimeout(() => {
        setPhase("entering");
        setAction(Math.random() < .5 ? "stretching" : "nap");
      }, lively ? 45000 : 90000);
    };
    if (!action) reset();
    const events = ["pointermove", "pointerdown", "keydown", "wheel"];
    events.forEach(event => window.addEventListener(event, reset, { passive: true }));
    return () => {
      window.clearTimeout(timer);
      events.forEach(event => window.removeEventListener(event, reset));
    };
  }, [action, attentive, listening, lively, still, ready]);

  if (!ready) return <span className="coach-pilo-portrait" aria-hidden="true" />;

  const pose = action ?? (attentive ? "curious" : listening ? "listening" : "idle");
  const life = pose === "tea-break" || pose === "capture-idea" || pose === "nap";
  return (
    <button type="button" className="coach-pilo" data-pose={pose} data-lively={lively}
      aria-label="和 Pilo 打招呼"
      onPointerEnter={event => { if (event.pointerType !== "touch") setHover(true); }}
      onPointerLeave={() => setHover(false)}
      onFocus={event => setFocused(event.currentTarget.matches(":focus-visible"))}
      onBlur={() => setFocused(false)}
      onClick={() => {
        const choices = reactions.filter(item => item !== action && (!still || item === "waiting" || item === "greeting"));
        setPhase("entering");
        setAction(choices[Math.floor(Math.random() * choices.length)]);
      }}>
      {pose === "idle" && !still ? <IdlePilo lively={lively} /> : life
        ? <PiloAvatar key={pose} size={90} lifeAction={pose} actionPhase={phase} />
        : <PiloAvatar key={pose} size={90} mood={pose === "curious" ? "listening" : pose} frameOverride={still ? 0 : undefined} />}
    </button>
  );
}
