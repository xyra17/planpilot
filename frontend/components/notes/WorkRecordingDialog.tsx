"use client";

import { AudioLines, FileAudio, GripVertical, LoaderCircle, Mic, ShieldCheck, Square } from "lucide-react";
import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const MAX_CAPTURE_MS = 2 * 60 * 60 * 1000;
type Phase = "idle" | "checking" | "opening" | "recording" | "transcribing" | "review";

function formatDuration(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map((value) => String(value).padStart(2, "0")).join(":");
}

export function WorkRecordingDialog({ onUseTranscript }: { onUseTranscript: (text: string) => Promise<boolean> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ left: number; top: number }>();
  const drag = useRef<{ x: number; y: number }>();
  const bar = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [transcript, setTranscript] = useState("");
  const [minutes, setMinutes] = useState("");
  const [organizing, setOrganizing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState("");
  const [applying, setApplying] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingRef = useRef<Blob | null>(null);
  const aliveRef = useRef(false);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      const recorder = recorderRef.current;
      if (recorder?.state === "recording") {
        recorder.onstop = null;
        recorder.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const start = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Date.now() - start;
      setSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= MAX_CAPTURE_MS && recorderRef.current?.state === "recording") recorderRef.current.stop();
    }, 250);
    return () => window.clearInterval(timer);
  }, [phase]);

  const busy = phase === "checking" || phase === "opening" || phase === "recording" || phase === "transcribing" || applying || organizing;

  const floating = !open && (phase === "recording" || phase === "transcribing" || phase === "review" || !!error);
  function moveBar(left: number, top: number) {
    if (!bar.current) return;
    setPosition({
      left: Math.max(10, Math.min(left, window.innerWidth - bar.current.offsetWidth - 10)),
      top: Math.max(10, Math.min(top, window.innerHeight - bar.current.offsetHeight - 10)),
    });
  }

  const moved = Boolean(position);
  useEffect(() => {
    if (!floating || !moved) return;
    const adjust = () => {
      if (bar.current) moveBar(bar.current.offsetLeft, bar.current.offsetTop);
    };
    const observer = new ResizeObserver(adjust);
    if (bar.current) observer.observe(bar.current);
    window.addEventListener("resize", adjust);
    return () => { observer.disconnect(); window.removeEventListener("resize", adjust); };
  }, [floating, moved]);

  async function toggleOpen(next: boolean) {
    if (busy) return;
    if (next && floating) { setOpen(true); return; }
    if (!next && phase === "review") { setOpen(false); return; }
    setOpen(next);
    setError("");
    setTranscript("");
    setMinutes("");
    recordingRef.current = null;
    setPhase("idle");
    if (!next) return;
    const bridge = window.planpilotDesktop;
    setReady(false);
    if (!bridge?.workTranscriptionStatus || !bridge.transcribeWorkAudio) return;
    setPhase("checking");
    try {
      setReady(await bridge.workTranscriptionStatus());
    } catch {
      setError("暂时无法检查本机转写组件。");
    } finally {
      setPhase("idle");
    }
  }

  async function transcribe(blob?: Blob) {
    const bridge = window.planpilotDesktop;
    if (!bridge?.transcribeWorkAudio) return;
    setOpen(false);
    setPhase("transcribing");
    setError("");
    try {
      const result = await bridge.transcribeWorkAudio(blob ? new Uint8Array(await blob.arrayBuffer()) : undefined);
      if (!aliveRef.current) return;
      if (result && "error" in result) throw new Error(result.error);
      if (result) {
        recordingRef.current = null;
        setTranscript(result.text);
        setPhase("review");
      } else setPhase("idle");
    } catch (reason) {
      if (!aliveRef.current) return;
      setError(reason instanceof Error ? reason.message : "本机转写失败。");
      setPhase("idle");
    }
  }

  async function startRecording() {
    setPhase("opening");
    setSeconds(0);
    setError("");
    recordingRef.current = null;
    let stream: MediaStream | null = null;
    try {
      if (!window.MediaRecorder || !navigator.mediaDevices?.getUserMedia) throw new Error("当前环境无法打开麦克风。");
      if (!await window.planpilotDesktop?.requestWorkMicrophone?.()) {
        throw new Error("请在 macOS 的「隐私与安全性 → 麦克风」中允许 PlanPilot 使用麦克风。");
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (!aliveRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 64000 });
      recorderRef.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onstop = () => {
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (!blob.size) {
          setPhase("idle");
          setError("没有录到声音，请重试。");
          return;
        }
        recordingRef.current = blob;
        void transcribe(blob);
      };
      recorder.onerror = () => {
        recorder.onstop = null;
        streamRef.current?.getTracks().forEach((track) => track.stop());
        streamRef.current = null;
        recorderRef.current = null;
        setPhase("idle");
        setError("录音已中断，请检查麦克风后重试。");
      };
      recorder.start(1000);
      setOpen(false);
      setPhase("recording");
    } catch (reason) {
      stream?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      recorderRef.current = null;
      if (!aliveRef.current) return;
      setPhase("idle");
      setError(reason instanceof DOMException ? "无法使用麦克风，请检查系统权限和输入设备。"
        : reason instanceof Error ? reason.message : "录音失败，请重试。");
    }
  }

  async function organize() {
    const bridge = window.planpilotDesktop;
    if (!bridge?.organizeWorkTranscript || !transcript.trim() || organizing) return;
    setOrganizing(true);
    setError("");
    try {
      const result = await bridge.organizeWorkTranscript(transcript.trim());
      if ("error" in result) throw new Error(result.error);
      setMinutes(result.text);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "本机纪要整理失败。");
    } finally {
      setOrganizing(false);
    }
  }

  async function applyTranscript() {
    setApplying(true);
    setError("");
    try {
      const content = minutes.trim()
        ? `${minutes.trim()}\n\n转写原文\n${transcript.trim()}`
        : transcript.trim();
      if (await onUseTranscript(content)) {
        setOpen(false);
        setPhase("idle");
        setTranscript("");
        setMinutes("");
      } else setError("原工作记录尚未保存，转写文字仍在这里。");
    } finally {
      setApplying(false);
    }
  }

  return (
    <>
    {floating && createPortal(
      <div className="work-recording-float" role="region" aria-label="会议录音控制" ref={bar}
        style={position ? { ...position, right: "auto", bottom: "auto" } : undefined}>
        <span className="recording-grip" title="拖动悬浮条"
          onPointerDown={event => {
            if (event.button !== 0 || !bar.current) return;
            const box = bar.current.getBoundingClientRect();
            drag.current = { x: event.clientX - box.left, y: event.clientY - box.top };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            if (drag.current) moveBar(event.clientX - drag.current.x, event.clientY - drag.current.y);
          }}
          onLostPointerCapture={() => { drag.current = undefined; }}>
          <GripVertical size={16} aria-hidden="true" />
        </span>
        {phase === "recording" ? <>
          <i aria-hidden="true" /><span>正在录音</span><time>{formatDuration(seconds)}</time>
          <button type="button" onClick={() => {
            if (recorderRef.current?.state === "recording") recorderRef.current.stop();
          }}><Square size={12} fill="currentColor" aria-hidden="true" />停止并转写</button>
        </> : phase === "transcribing" ? <>
          <LoaderCircle size={16} className="animate-spin" /><span role="status">正在本机转写</span>
          {window.planpilotDesktop?.cancelWorkTranscription && <button type="button" onClick={() => void window.planpilotDesktop?.cancelWorkTranscription?.()}>取消转写</button>}
        </> : <>
          <AudioLines size={17} /><span role="status">{error ? "录音处理失败" : "转写已完成"}</span>
          <button type="button" onClick={() => setOpen(true)}>{error ? "查看详情" : "校对文字"}</button>
        </>}
      </div>, document.body)}
    <Dialog open={open} onOpenChange={(next) => void toggleOpen(next)}>
      <DialogTrigger asChild>
        <button type="button" className="notes-recording-trigger" disabled={floating && busy}><Mic size={16} aria-hidden="true" />会议录音</button>
      </DialogTrigger>
      <DialogContent className="work-dialog work-recording-dialog"
        onOpenAutoFocus={event => { event.preventDefault(); heading.current?.focus(); }}
        onPointerDownOutside={(event) => { if (busy || phase === "review" || recordingRef.current) event.preventDefault(); }}
        onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}>
        <header className="work-dialog-header">
          <span className="work-dialog-mark" aria-hidden="true"><AudioLines size={21} /></span>
          <div className="work-dialog-heading">
            <DialogTitle tabIndex={-1} ref={heading}>会议录音</DialogTitle>
            <DialogDescription>{phase === "review" ? "校对后另存为新记录，当前笔记会保留。" : "可以边录边记，结束后再校对文字。"}</DialogDescription>
          </div>
        </header>
        <div className="work-dialog-body">
          {phase === "review" ? (
            <div className="work-transcript-review">
              {minutes && <label className="work-transcript-label">纪要草稿
                <textarea value={minutes} onChange={(event) => setMinutes(event.target.value)} rows={6} disabled={applying} />
              </label>}
              <label className="work-transcript-label">转写文字
                <textarea value={transcript} onChange={(event) => setTranscript(event.target.value)} rows={minutes ? 4 : 8} disabled={busy} />
              </label>
            </div>
          ) : busy ? (
            <div className="work-recording-status" role="status"><LoaderCircle size={18} className="animate-spin" />
              {phase === "opening" ? "正在打开麦克风…" : "正在检查本机转写组件…"}
            </div>
          ) : ready ? (
            <div className="work-recording-status"><ShieldCheck size={19} aria-hidden="true" /><div><strong>音频仅在本机转写</strong><small>Whisper Large V3 Turbo · 单次录音最长 2 小时</small></div></div>
          ) : <p>{typeof window !== "undefined" && window.planpilotDesktop
            ? "需要连接本机工作台，并在此 Mac 上准备 Whisper 转写组件。"
            : "请在本机 PlanPilot 桌面端使用录音和音频转写。"}</p>}
          {error && <p className="work-recording-error" role="alert">{error}</p>}
        </div>

        {phase === "review" ? <footer className="work-dialog-actions">
          <button type="button" disabled={busy} onClick={() => {
            if (!window.confirm("丢弃这次转写和纪要草稿？")) return;
            setTranscript(""); setMinutes(""); setError(""); setPhase("idle"); setOpen(false);
          }}>丢弃</button>
          {typeof window !== "undefined" && window.planpilotDesktop?.organizeWorkTranscript && (
            <button type="button" disabled={busy || !transcript.trim()} onClick={() => void organize()}>
              {organizing ? "本机整理中…" : minutes ? "重新整理纪要" : "本机整理纪要"}
            </button>
          )}
          <button type="button" className="work-dialog-primary" disabled={busy || !transcript.trim()} onClick={() => void applyTranscript()}>{applying ? "正在处理…" : "新建工作记录"}</button>
        </footer> : ready && !busy && <footer className="work-dialog-actions">
          <button type="button" onClick={() => {
            recordingRef.current = null;
            void transcribe();
          }}><FileAudio size={16} aria-hidden="true" />导入音频</button>
          {recordingRef.current ? <button type="button" className="work-dialog-primary" onClick={() => {
            if (recordingRef.current) void transcribe(recordingRef.current);
          }}>重试转写</button> :
            <button type="button" className="work-dialog-primary" onClick={() => void startRecording()}><Mic size={16} aria-hidden="true" />开始录音</button>}
        </footer>}
      </DialogContent>
    </Dialog>
    </>
  );
}
