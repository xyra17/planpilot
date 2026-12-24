"use client";
import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { Smartphone, ScanLine } from "lucide-react";
import { api } from "@/lib/api";
import styles from "./MobileLink.module.css";

type LinkState = { enabled: boolean; address: string; addresses?: string[]; pairing?: boolean };
type Ticket = { address: string; addresses?: string[]; code: string; expires: number };

function pairingValue(ticket: Ticket): string {
  const hosts = [...new Set([...(ticket.addresses ?? []), ticket.address].filter(Boolean))];
  // Keep the v1 format available for older mobile builds when there is only one
  // address. New builds receive every private interface and can retry locally.
  if (hosts.length <= 1) return `planpilot:1:${hosts[0]}:${ticket.code}`;
  const payload = btoa(JSON.stringify({ hosts, code: ticket.code }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `planpilot:2:${payload}`;
}
export function MobileLink({ reload }: {reload: () => Promise<void>}) {
  const [state, setState] = useState<LinkState>();
  const [ticket,setTicket] = useState<Ticket>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [remaining,setRemaining] = useState(0);
  const [notice,setNotice] = useState("");
  useEffect(() => {
    let alive=true;
    const refresh=async()=>{
      try {
        const info=await api.get<LinkState>("/api/v1/mobile/status");
        if (!alive) return;
        setState(info);
        if(ticket && !info.pairing){
          setTicket(undefined);
          setNotice(Date.now()/1000<ticket.expires?"配对码已使用，请核对下方的设备。":"配对码已失效，请重新生成。");
          await reload();
        }
      } catch { if(alive && window.planpilotDesktop) setError("暂时无法连接本机同步服务。"); }
    };
    void refresh();
    const timer=window.setInterval(()=>{
      if(!ticket) return;
      const left=Math.max(0,Math.ceil(ticket.expires-Date.now()/1000));
      setRemaining(left);
      if(!left){setTicket(undefined);setNotice("配对码已过期，请重新生成。");}
      else if(left%3===0) void refresh();
    },1000);
    return ()=>{alive=false;window.clearInterval(timer);};
  },[ticket,reload]);
  async function act(action:"pair"|"enable"|"disable"){
    setBusy(true);setError("");setNotice("");
    try{
      if(action==="pair"){
        const next=await api.post<Ticket>("/api/v1/mobile/pair",{});
        setTicket(next);setRemaining(180);setState({enabled:true,address:next.address,addresses:next.addresses});
      }else{
        const result=await api.post<LinkState>("/api/v1/mobile/"+action,{});
        setState(result);setTicket(undefined);
      }
    }catch(e){setError(e instanceof Error?e.message:"操作失败，请重试");}
    finally{setBusy(false);}
  }
  if(!state && !error) return null;
  return <section className={styles.link} aria-label="手机同步">
    <strong><Smartphone size={17}/>手机同步</strong>
    <p>{state?.enabled?"局域网同步已开启 · "+(state.address||"请检查网络"):"两端可以独立使用。开启后，在同一局域网内同步项目、任务和文字记录。"}</p>
    <div className={styles.actions}>
      <button disabled={busy} onClick={()=>void act("pair")}><ScanLine size={16}/>{ticket?"刷新配对码":"配对手机"}</button>
      {state && <button disabled={busy} onClick={()=>void act(state.enabled?"disable":"enable")}>{state.enabled?"关闭同步":"开启同步"}</button>}
    </div>
    {ticket && <div className={styles.pair}>
      <QRCodeSVG title="手机配对码" value={pairingValue(ticket)} size={192} marginSize={4}/>
      <div><strong>在手机右上角点「离线使用」扫码</strong><p>仅授权自己的设备。配对后可读取和修改工作数据，并可使用电脑的本地问答。</p>
        <small>一次有效 · 剩余 {remaining} 秒</small>
        <details><summary>手动输入配对码</summary><p>电脑地址 {(ticket.addresses ?? [ticket.address]).join("、")}</p><code>{ticket.code}</code></details>
      </div>
    </div>}
    {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
