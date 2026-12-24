import Link from "next/link";
import styles from "../ChatMemory.module.css";

export type Passage={id:string; title:string; snippet:string; citation?:string; source_role?:string; content_version?:number};
export function DocumentEvidence({passages}:{passages:Passage[]}) {
  return <details className={styles.evidence}>
    <summary>本轮检索 · {new Set(passages.map(p=>p.id)).size} 份资料 · {passages.length} 个片段</summary>
    {passages.map((p,i)=><div key={p.id+"-"+i}>
      <strong>{p.citation || p.title}</strong>
      {p.content_version && <small> · 版本 {p.content_version}</small>}
      <div>{p.snippet}</div>
      {p.source_role==="user_note_evidence"?<small>工作笔记</small>:
        <Link href={"/studio/work/knowledge?fileId="+encodeURIComponent(p.id)}>查看资料 →</Link>}
    </div>)}
  </details>;
}

export function AnswerReview({checks,issues}:{checks:string[];issues:string[]}) {
  return <details className={styles.evidence}>
    <summary>{issues.length?"回答核对 · 有提示":"回答核对 · "+checks.length+" 项"}</summary>
    {issues.map(issue=><div key={issue}>{issue}</div>)}
    {checks.length>0 && <div>核对范围 · {checks.join("、")}</div>}
    <small>仅检查可比对的记录和文本，未验证全部结论。</small>
  </details>;
}
