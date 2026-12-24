"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import type { WorkInsight } from "@/lib/technology/productApi";

export function useWorkBubble(userId:string | undefined, eligible:boolean, path:string) {
  const [bubble,setBubble]=useState<{owner:string; item:WorkInsight} | null>(null);
  const next=useRef(0);
  useEffect(()=>{next.current=0;setBubble(null);},[userId]);
  useEffect(()=>{
    if(!userId || !eligible || !path.startsWith("/studio/work")){setBubble(null);return;}
    let active=true;
    const check=async()=>{
      if(document.visibilityState!=="visible" || !document.hasFocus() || Date.now()<next.current) return;
      if(document.activeElement?.matches("input, textarea, [contenteditable=true]"))return;
      if(localStorage.getItem("planpilot:pilo-preferences:"+userId+":pending"))return;
      next.current=Date.now()+15*60_000;
      try {
        const {item}=await api.post<{item:WorkInsight|null}>("/api/v1/coach/reminder/next",{});
        if(active && item && !document.activeElement?.matches("input, textarea, [contenteditable=true]") && document.visibilityState==="visible" && document.hasFocus())setBubble({owner:userId,item});
      } catch { /* Optional hints never interrupt editing or create error notifications. */ }
    };
    const timer=window.setTimeout(check,5000);
    const repeat=window.setInterval(check,60_000);
    return ()=>{active=false;window.clearTimeout(timer);window.clearInterval(repeat);};
  },[eligible,path,userId]);
  useEffect(()=>{
    if(!bubble)return;
    const timer=window.setTimeout(()=>setBubble(null),12000);
    return ()=>window.clearTimeout(timer);
  },[bubble]);
  const item=eligible && bubble?.owner===userId ? bubble?.item : undefined;
  return {item,close:(dismiss=false)=>{
    setBubble(null);
    if(item && dismiss)void api.post("/api/v1/coach/reminder",{goal_id:item.goal_id,day:item.day,kind:item.kind,key:item.key,choice:"dismiss"}).catch(()=>{});
  }};
}
