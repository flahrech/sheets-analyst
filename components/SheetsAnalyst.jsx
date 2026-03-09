"use client";
import { useState, useRef, useEffect, useCallback } from "react";

// --- Storage ---
const SK = { sheets: "saa_sheets", context: "saa_context", messages: "saa_messages", active: "saa_active", savedAt: "saa_saved_at" };

function saveAll(sheets, context, messages, active) {
  try {
    localStorage.setItem(SK.sheets,   JSON.stringify(sheets));
    localStorage.setItem(SK.context,  context || "");
    localStorage.setItem(SK.messages, JSON.stringify(messages));
    localStorage.setItem(SK.active,   active || "");
    localStorage.setItem(SK.savedAt,  new Date().toISOString());
  } catch {}
}

function loadAll() {
  try {
    const sheets   = JSON.parse(localStorage.getItem(SK.sheets)   || "[]");
    const context  = localStorage.getItem(SK.context)  || null;
    const messages = JSON.parse(localStorage.getItem(SK.messages) || "[]");
    const active   = localStorage.getItem(SK.active)   || null;
    const savedAt  = localStorage.getItem(SK.savedAt)  || null;
    return sheets.length ? { sheets, context, messages, active, savedAt } : null;
  } catch { return null; }
}

function clearAll() { Object.values(SK).forEach(k => localStorage.removeItem(k)); }

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " at " + d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

// --- CSV Parser ---
function parseCSV(csv) {
  if (!csv?.trim()) return { headers: [], rows: [] };
  const lines = csv.trim().split("\n").filter(Boolean);
  if (lines.length < 2) return { headers: [], rows: [] };
  function parseLine(line) {
    const result = []; let cur = "", inQ = false;
    for (const c of line) {
      if (c === '"') { inQ = !inQ; continue; }
      if (c === "," && !inQ) { result.push(cur.trim()); cur = ""; continue; }
      cur += c;
    }
    result.push(cur.trim()); return result;
  }
  return { headers: parseLine(lines[0]), rows: lines.slice(1).map(parseLine) };
}

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target.result);
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.readAsText(file);
  });
}

// --- Aggregation ---
function toNum(v) {
  if (!v && v !== 0) return null;
  const n = parseFloat(String(v).replace(/[$,%\s]/g, ""));
  return isNaN(n) ? null : n;
}

function detectTypes(headers, rows) {
  const sample = rows.slice(0, 80);
  return Object.fromEntries(headers.map((h, i) => {
    const vals = sample.map(r => r[i]).filter(Boolean);
    if (!vals.length) return [h, "string"];
    const nums  = vals.filter(v => toNum(v) !== null).length;
    const dates = vals.filter(v => !isNaN(Date.parse(v)) && isNaN(Number(v))).length;
    if (nums  > vals.length * 0.6) return [h, "numeric"];
    if (dates > vals.length * 0.6) return [h, "date"];
    return [h, "string"];
  }));
}

function smartAggregate(name, headers, rows) {
  const types    = detectTypes(headers, rows);
  const numCols  = headers.filter(h => types[h] === "numeric");
  const dateCols = headers.filter(h => types[h] === "date");
  const strCols  = headers.filter(h => types[h] === "string");
  const out = { sheet: name, totalRows: rows.length, columns: headers.length, columnTypes: types };

  out.numericSummary = {};
  numCols.forEach(col => {
    const i = headers.indexOf(col);
    const vals = rows.map(r => toNum(r[i])).filter(v => v !== null).sort((a, b) => a - b);
    if (!vals.length) return;
    const sum = vals.reduce((a, b) => a + b, 0);
    out.numericSummary[col] = { sum: +sum.toFixed(2), mean: +(sum/vals.length).toFixed(2), median: +vals[Math.floor(vals.length/2)].toFixed(2), min: vals[0], max: vals[vals.length-1], count: vals.length };
  });

  out.topValues = {};
  strCols.slice(0, 6).forEach(col => {
    const i = headers.indexOf(col); const freq = {};
    rows.forEach(r => { const v = r[i]; if (v) freq[v] = (freq[v]||0)+1; });
    const sorted = Object.entries(freq).sort((a,b) => b[1]-a[1]);
    out.topValues[col] = { unique: sorted.length, top10: sorted.slice(0,10).map(([value,count]) => ({value,count})) };
  });

  if (dateCols.length) {
    const di = headers.indexOf(dateCols[0]);
    const dated = rows.map(r => ({ row: r, d: new Date(r[di]) })).filter(x => !isNaN(x.d)).sort((a,b) => a.d-b.d);
    if (dated.length) {
      out.dateRange = { from: dated[0].d.toISOString().split("T")[0], to: dated[dated.length-1].d.toISOString().split("T")[0], col: dateCols[0] };
      const cutoff = new Date(dated[dated.length-1].d); cutoff.setDate(cutoff.getDate()-30);
      const recent = dated.filter(x => x.d >= cutoff).map(x => x.row);
      const older  = dated.filter(x => x.d <  cutoff).map(x => x.row);
      out.recentVsPrior = { cutoff: cutoff.toISOString().split("T")[0], recentRows: recent.length, olderRows: older.length, comparison: {} };
      numCols.forEach(col => {
        const ni = headers.indexOf(col);
        const rSum = recent.map(r => toNum(r[ni])).filter(v=>v!==null).reduce((a,b)=>a+b,0);
        const oSum = older.map(r => toNum(r[ni])).filter(v=>v!==null).reduce((a,b)=>a+b,0);
        const oDailyAvg = older.length ? oSum/(older.length/30) : 0;
        const rDailyAvg = recent.length ? rSum/recent.length : 0;
        out.recentVsPrior.comparison[col] = { recentTotal: +rSum.toFixed(2), priorTotal: +oSum.toFixed(2), dailyAvgChangePct: oDailyAvg ? (((rDailyAvg-oDailyAvg)/Math.abs(oDailyAvg))*100).toFixed(1) : "N/A" };
      });
      if (numCols.length) {
        const ni = headers.indexOf(numCols[0]); const monthly = {};
        dated.forEach(({row:r,d}) => { const key=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`; const v=toNum(r[ni]); if(v!==null) monthly[key]=(monthly[key]||0)+v; });
        out.monthlyTrend = { col: numCols[0], data: Object.entries(monthly).sort((a,b)=>a[0].localeCompare(b[0])).slice(-24).map(([month,val])=>({month,val:+val.toFixed(2)})) };
      }
    }
  }

  out.missingData = {};
  headers.forEach((h,i) => { const miss=rows.filter(r=>!r[i]||!r[i].trim()).length; if(miss>0) out.missingData[h]={missing:miss,pct:+((miss/rows.length)*100).toFixed(1)}; });
  out.sampleRows = { headers, first5: rows.slice(0,5), last5: rows.slice(-5) };
  return out;
}

// --- UI Components ---
function TypingDots() {
  return (
    <div style={{display:"flex",gap:5,padding:"13px 16px",alignItems:"center"}}>
      {[0,1,2].map(i=><div key={i} style={{width:7,height:7,borderRadius:"50%",background:"#f4a261",animation:"dot-b 1.2s ease-in-out infinite",animationDelay:`${i*0.18}s`}}/>)}
    </div>
  );
}

function MiniTrend({data}) {
  if (!data?.length) return null;
  const vals=data.map(d=>d.val),max=Math.max(...vals),min=Math.min(...vals),range=max-min||1;
  return (
    <div style={{display:"flex",alignItems:"flex-end",gap:2,height:28}}>
      {vals.slice(-16).map((v,i,arr)=><div key={i} style={{width:5,height:Math.max(3,((v-min)/range)*24),background:i===arr.length-1?"#f4a261":"rgba(244,162,97,0.3)",borderRadius:2}}/>)}
    </div>
  );
}

function Bubble({msg}) {
  const isUser=msg.role==="user";
  const parts=(msg.content||"").split(/(```[\s\S]*?```)/g);
  return (
    <div className="msg-in" style={{display:"flex",flexDirection:isUser?"row-reverse":"row",gap:10,marginBottom:16,alignItems:"flex-start"}}>
      <div style={{width:28,height:28,borderRadius:"50%",flexShrink:0,background:isUser?"linear-gradient(135deg,#e76f51,#f4a261)":"linear-gradient(135deg,#264653,#2a9d8f)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:"#fff",fontWeight:700,fontFamily:"sans-serif"}}>
        {isUser?"U":"✦"}
      </div>
      <div style={{maxWidth:"76%",background:isUser?"linear-gradient(135deg,#e76f51,#e9c46a)":"rgba(255,255,255,0.06)",border:isUser?"none":"1px solid rgba(255,255,255,0.09)",borderRadius:isUser?"14px 4px 14px 14px":"4px 14px 14px 14px",padding:"11px 15px",color:isUser?"#1a0500":"#f0ede8",fontSize:13.5,lineHeight:1.65}}>
        {parts.map((p,i)=>{
          if(p.startsWith("```")){const code=p.replace(/^```\w*\n?/,"").replace(/\n?```$/,"");return <pre key={i} style={{background:"rgba(0,0,0,0.45)",border:"1px solid rgba(244,162,97,0.2)",borderRadius:8,padding:"10px 12px",fontSize:12,overflowX:"auto",color:"#f4a261",margin:"6px 0",fontFamily:"monospace",whiteSpace:"pre-wrap"}}>{code}</pre>;}
          return <span key={i} style={{whiteSpace:"pre-wrap"}}>{p.split(/(\*\*[^*]+\*\*)/g).map((s,j)=>s.startsWith("**")?<strong key={j} style={{color:isUser?"#1a0500":"#f4a261"}}>{s.slice(2,-2)}</strong>:s)}</span>;
        })}
      </div>
    </div>
  );
}

function FileDropZone({onFiles,disabled}) {
  const [dragging,setDragging]=useState(false);
  const inputRef=useRef(null);
  const handleDrop=useCallback(e=>{e.preventDefault();setDragging(false);const files=[...e.dataTransfer.files].filter(f=>f.name.endsWith(".csv")||f.name.endsWith(".tsv"));if(files.length)onFiles(files);},[onFiles]);
  return (
    <div onDragOver={e=>{e.preventDefault();setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={handleDrop} onClick={()=>!disabled&&inputRef.current?.click()}
      style={{border:`2px dashed ${dragging?"rgba(244,162,97,0.7)":"rgba(42,157,143,0.35)"}`,borderRadius:14,padding:"28px 24px",textAlign:"center",cursor:disabled?"not-allowed":"pointer",background:dragging?"rgba(244,162,97,0.06)":"rgba(42,157,143,0.04)",transition:"all 0.2s",opacity:disabled?0.5:1}}>
      <input ref={inputRef} type="file" accept=".csv,.tsv" multiple style={{display:"none"}} onChange={e=>onFiles([...e.target.files])}/>
      <div style={{fontSize:28,marginBottom:10}}>📂</div>
      <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:"#f0ede8",marginBottom:6}}>Drop CSV files here or click to browse</div>
      <div style={{fontSize:12,color:"rgba(240,237,232,0.4)",fontFamily:"sans-serif",lineHeight:1.6}}>
        Export each sheet tab as CSV from Google Sheets:<br/>
        <strong style={{color:"rgba(42,157,143,0.9)"}}>File → Download → Comma Separated Values (.csv)</strong><br/>
        Upload multiple files at once — one per tab
      </div>
    </div>
  );
}

const STARTERS=["What's causing my sales to drop?","Which products are underperforming?","Show me monthly revenue trends","Compare recent vs prior period","Are there data quality issues?","Which customers haven't ordered recently?","What are my top revenue drivers?","Identify anomalies in my data"];

// --- Main App ---
export default function SheetsAnalyst() {
  const [sheets,setSheets]           = useState([]);
  const [activeSheet,setActiveSheet] = useState(null);
  const [processing,setProcessing]   = useState(false);
  const [messages,setMessages]       = useState([]);
  const [input,setInput]             = useState("");
  const [thinking,setThinking]       = useState(false);
  const [context,setContext]         = useState(null);
  const [error,setError]             = useState("");
  const [savedAt,setSavedAt]         = useState(null);
  const [justRestored,setJustRestored] = useState(false);
  const bottomRef=useRef(null);
  const inputRef=useRef(null);

  // Restore from localStorage on mount
  useEffect(() => {
    const saved = loadAll();
    if (saved) {
      setSheets(saved.sheets);
      setContext(saved.context);
      setMessages(saved.messages);
      setActiveSheet(saved.active);
      setSavedAt(saved.savedAt);
      setJustRestored(true);
      setTimeout(() => setJustRestored(false), 4000);
    }
  }, []);

  // Auto-save whenever anything changes
  useEffect(() => {
    if (sheets.length > 0) {
      saveAll(sheets, context, messages, activeSheet);
      setSavedAt(new Date().toISOString());
    }
  }, [sheets, context, messages, activeSheet]);

  useEffect(()=>{bottomRef.current?.scrollIntoView({behavior:"smooth"})},[messages,thinking]);

  const handleFiles = async (files) => {
    setProcessing(true); setError("");
    try {
      const loaded = [];
      for (const file of files) {
        const text = await readFileAsText(file);
        const {headers,rows} = parseCSV(text);
        if (!headers.length||!rows.length) continue;
        const name = file.name.replace(/\.(csv|tsv)$/i,"");
        const summary = smartAggregate(name,headers,rows);
        loaded.push({name,headers,rows:rows.length,summary});
      }
      if (!loaded.length){setError("No valid CSV data found. Make sure your files have a header row.");return;}
      // Merge with existing sheets (replace if same name, add if new)
      const merged = [...sheets];
      loaded.forEach(l => { const idx=merged.findIndex(s=>s.name===l.name); if(idx>=0) merged[idx]=l; else merged.push(l); });
      setSheets(merged);
      if (!activeSheet) setActiveSheet(loaded[0].name);
      const newContext = JSON.stringify(merged.map(s=>s.summary),null,2);
      setContext(newContext);
      const totalRows = loaded.reduce((a,s)=>a+s.rows,0);
      const addMsg = { role:"assistant", content:`✦ Added **${loaded.length} file${loaded.length>1?"s":""}** — **${totalRows.toLocaleString()} rows**.\n\n${loaded.map(s=>`• **${s.name}** — ${s.rows.toLocaleString()} rows, ${s.headers.length} columns`).join("\n")}\n\nData saved — it will reload automatically next time you open the app.` };
      setMessages(prev => prev.length ? [...prev, addMsg] : [{ role:"assistant", content:`✦ Loaded **${loaded.length} file${loaded.length>1?"s":""}** — **${totalRows.toLocaleString()} total rows**.\n\n${loaded.map(s=>`• **${s.name}** — ${s.rows.toLocaleString()} rows, ${s.headers.length} columns`).join("\n")}\n\nI've aggregated your full dataset. Data is saved and will reload automatically next time.\n\nWhat sales issues are you seeing? Describe the problem and I'll dig in.` }]);
    } catch(e) {
      setError(e.message);
    } finally {
      setProcessing(false);
    }
  };

  const handleClear = () => {
    clearAll();
    setSheets([]); setContext(null); setMessages([]); setActiveSheet(null); setSavedAt(null);
  };

  const sendMessage = async (text) => {
    const msg=text||input.trim();
    if(!msg||thinking||!context) return;
    setInput("");
    const updated=[...messages,{role:"user",content:msg}];
    setMessages(updated); setThinking(true);
    try {
      const system=`You are a senior data analyst helping a business owner diagnose issues affecting their sales. You have aggregated summaries of their full dataset including monthly trends, numeric stats, top performers, recent vs prior period comparisons, category breakdowns, and data quality flags.\n\nYour job:\n- Diagnose root causes of sales issues\n- Identify drops, anomalies, underperformers\n- Cross-reference across multiple files when relevant\n- Cite actual numbers, dates, percentages from the data\n- Suggest actionable next steps\n- Flag data quality problems that could mask real issues\n\nLead with the most important finding. Use **bold** for key numbers. Use bullet points for lists.\n\n--- DATASET ---\n${context}\n--- END ---`;
      const res=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({system,messages:updated.map(m=>({role:m.role,content:m.content}))})});
      const data=await res.json();
      if (!res.ok) throw new Error(data.error || `API returned ${res.status}`);
      const reply = data.content?.[0]?.text;
      if (!reply) throw new Error("Empty response from API");
      setMessages(prev=>[...prev,{role:"assistant",content:reply}]);
    } catch(err) {
      console.error("API error:", err);
      setMessages(prev=>[...prev,{role:"assistant",content:`Error: ${err.message || "Something went wrong. Please try again."}`}]);
    } finally {
      setThinking(false); setTimeout(()=>inputRef.current?.focus(),50);
    }
  };

  const activeData=sheets.find(s=>s.name===activeSheet);
  const hasData=sheets.length>0;

  return (
    <div style={{minHeight:"100vh",background:"#0d0b08",backgroundImage:"radial-gradient(ellipse at 15% 15%,rgba(231,111,81,0.07) 0%,transparent 55%),radial-gradient(ellipse at 85% 85%,rgba(42,157,143,0.07) 0%,transparent 55%)",fontFamily:"'Lora','Georgia',serif",display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",padding:"20px 16px"}}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Lora:wght@400;600&family=Syne:wght@700;800&display=swap');
        @keyframes dot-b{0%,80%,100%{transform:translateY(0);opacity:.4}40%{transform:translateY(-5px);opacity:1}}
        @keyframes msg-in{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:translateY(0)}}
        @keyframes spin{to{transform:rotate(360deg)}}
        @keyframes fade-in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:translateY(0)}}
        .msg-in{animation:msg-in .28s ease forwards}
        .chip:hover{background:rgba(244,162,97,0.18)!important;border-color:rgba(244,162,97,0.5)!important;color:#f4a261!important}
        .send:hover:not(:disabled){background:#e76f51!important;transform:scale(1.05)}
        textarea:focus,input:focus{outline:none}
        ::-webkit-scrollbar{width:3px}::-webkit-scrollbar-thumb{background:rgba(244,162,97,.2);border-radius:4px}
      `}</style>

      <div style={{width:"100%",maxWidth:780,height:"94vh",maxHeight:900,display:"flex",flexDirection:"column",borderRadius:20,border:"1px solid rgba(255,255,255,0.07)",overflow:"hidden",boxShadow:"0 40px 100px rgba(0,0,0,0.7)"}}>

        {/* Restored banner */}
        {justRestored && (
          <div style={{padding:"9px 22px",background:"rgba(42,157,143,0.15)",borderBottom:"1px solid rgba(42,157,143,0.25)",display:"flex",alignItems:"center",justifyContent:"space-between",animation:"fade-in 0.4s ease",flexShrink:0}}>
            <span style={{fontSize:12.5,color:"rgba(42,157,143,0.9)",fontFamily:"sans-serif"}}>
              ✓ Session restored from {fmtDate(savedAt)}
            </span>
          </div>
        )}

        {/* Header */}
        <div style={{padding:"15px 22px",display:"flex",alignItems:"center",justifyContent:"space-between",background:"rgba(255,255,255,0.025)",borderBottom:"1px solid rgba(255,255,255,0.07)",flexShrink:0}}>
          <div style={{display:"flex",alignItems:"center",gap:11}}>
            <div style={{width:36,height:36,borderRadius:10,background:"linear-gradient(135deg,#264653,#2a9d8f)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:16,boxShadow:"0 0 14px rgba(42,157,143,0.3)"}}>✦</div>
            <div>
              <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:15.5,color:"#f0ede8"}}>Sheets AI Analyst</div>
              <div style={{fontSize:11,color:"rgba(240,237,232,0.35)",fontFamily:"sans-serif",marginTop:1}}>
                {hasData ? `${sheets.length} file${sheets.length>1?"s":""} · ${sheets.reduce((a,s)=>a+s.rows,0).toLocaleString()} rows${savedAt?` · saved ${fmtDate(savedAt)}`:""}` : "Upload CSV files to begin"}
              </div>
            </div>
          </div>
          <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap",justifyContent:"flex-end",maxWidth:400}}>
            {sheets.map(s=>(
              <button key={s.name} onClick={()=>setActiveSheet(s.name)} style={{background:activeSheet===s.name?"rgba(244,162,97,0.18)":"rgba(255,255,255,0.04)",border:`1px solid ${activeSheet===s.name?"rgba(244,162,97,0.45)":"rgba(255,255,255,0.1)"}`,borderRadius:18,padding:"3px 11px",color:activeSheet===s.name?"#f4a261":"rgba(240,237,232,0.45)",fontSize:11.5,cursor:"pointer",fontFamily:"sans-serif",whiteSpace:"nowrap"}}>
                {s.name} <span style={{opacity:.5}}>·{s.rows.toLocaleString()}</span>
              </button>
            ))}
            {hasData && (
              <button onClick={handleClear} style={{background:"rgba(231,111,81,0.1)",border:"1px solid rgba(231,111,81,0.25)",borderRadius:18,padding:"3px 11px",color:"rgba(231,111,81,0.7)",fontSize:11.5,cursor:"pointer",fontFamily:"sans-serif",whiteSpace:"nowrap"}}>✕ Clear</button>
            )}
          </div>
        </div>

        {/* Stats bar */}
        {activeData && (
          <div style={{padding:"9px 22px",display:"flex",gap:9,overflowX:"auto",background:"rgba(0,0,0,0.15)",borderBottom:"1px solid rgba(255,255,255,0.05)",flexShrink:0,alignItems:"center"}}>
            <div style={{background:"rgba(255,255,255,0.04)",border:"1px solid rgba(255,255,255,0.08)",borderRadius:10,padding:"7px 13px",flexShrink:0}}>
              <div style={{fontSize:9.5,color:"rgba(240,237,232,0.35)",fontFamily:"sans-serif",textTransform:"uppercase",letterSpacing:"0.5px"}}>Rows</div>
              <div style={{fontSize:13.5,fontWeight:700,color:"#f4a261",fontFamily:"'Syne',sans-serif"}}>{activeData.rows.toLocaleString()}</div>
            </div>
            {activeData.summary.dateRange && (
              <div style={{background:"rgba(255,255,255,0.04)",border:"1px solid rgba(255,255,255,0.08)",borderRadius:10,padding:"7px 13px",flexShrink:0}}>
                <div style={{fontSize:9.5,color:"rgba(240,237,232,0.35)",fontFamily:"sans-serif",textTransform:"uppercase",letterSpacing:"0.5px"}}>Date range</div>
                <div style={{fontSize:12,fontWeight:700,color:"#90e0ef",fontFamily:"'Syne',sans-serif"}}>{activeData.summary.dateRange.from} → {activeData.summary.dateRange.to}</div>
              </div>
            )}
            {Object.entries(activeData.summary.numericSummary).slice(0,2).map(([col,s])=>(
              <div key={col} style={{background:"rgba(255,255,255,0.04)",border:"1px solid rgba(255,255,255,0.08)",borderRadius:10,padding:"7px 13px",flexShrink:0}}>
                <div style={{fontSize:9.5,color:"rgba(240,237,232,0.35)",fontFamily:"sans-serif",textTransform:"uppercase",letterSpacing:"0.5px"}}>{col}</div>
                <div style={{fontSize:13.5,fontWeight:700,color:"#f4a261",fontFamily:"'Syne',sans-serif"}}>{s.sum.toLocaleString()}</div>
              </div>
            ))}
            {activeData.summary.monthlyTrend && (
              <div style={{background:"rgba(255,255,255,0.04)",border:"1px solid rgba(255,255,255,0.08)",borderRadius:10,padding:"7px 13px",flexShrink:0}}>
                <div style={{fontSize:9.5,color:"rgba(240,237,232,0.35)",fontFamily:"sans-serif",textTransform:"uppercase",letterSpacing:"0.5px",marginBottom:4}}>{activeData.summary.monthlyTrend.col} trend</div>
                <MiniTrend data={activeData.summary.monthlyTrend.data}/>
              </div>
            )}
          </div>
        )}

        {/* Messages / Upload */}
        <div style={{flex:1,overflowY:"auto",padding:"20px 22px"}}>
          {!hasData ? (
            <div style={{display:"flex",flexDirection:"column",gap:20,height:"100%",justifyContent:"center"}}>
              <div style={{textAlign:"center"}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:20,color:"#f0ede8",marginBottom:8}}>Diagnose your sales issues</div>
                <div style={{color:"rgba(240,237,232,0.4)",fontSize:13,fontFamily:"sans-serif",lineHeight:1.65,maxWidth:420,margin:"0 auto"}}>Upload your Google Sheets data as CSV files. Your data is saved in your browser — no re-uploading next time.</div>
              </div>
              {error && <div style={{background:"rgba(231,111,81,0.1)",border:"1px solid rgba(231,111,81,0.25)",borderRadius:10,padding:"11px 16px",color:"#e76f51",fontSize:13,fontFamily:"sans-serif",textAlign:"center"}}>⚠ {error}</div>}
              {processing ? (
                <div style={{textAlign:"center",padding:32}}>
                  <div style={{width:32,height:32,border:"3px solid rgba(42,157,143,0.2)",borderTopColor:"#2a9d8f",borderRadius:"50%",animation:"spin 0.8s linear infinite",margin:"0 auto 12px"}}/>
                  <div style={{color:"rgba(240,237,232,0.5)",fontSize:13,fontFamily:"sans-serif"}}>Processing your data…</div>
                </div>
              ) : (
                <FileDropZone onFiles={handleFiles} disabled={processing}/>
              )}
              <div style={{background:"rgba(42,157,143,0.06)",border:"1px solid rgba(42,157,143,0.15)",borderRadius:14,padding:"16px 20px"}}>
                <div style={{fontSize:12,fontWeight:700,color:"rgba(42,157,143,0.8)",fontFamily:"sans-serif",textTransform:"uppercase",letterSpacing:"0.5px",marginBottom:12}}>How to export from Google Sheets</div>
                {[["1","Open your Google Sheet"],["2","Click File → Download → Comma Separated Values (.csv)"],["3","If you have multiple tabs, switch to each tab and repeat step 2"],["4","Upload all CSV files here — I'll analyse them together and save for next time"]].map(([n,text])=>(
                  <div key={n} style={{display:"flex",gap:12,marginBottom:8,alignItems:"flex-start"}}>
                    <div style={{width:20,height:20,borderRadius:"50%",background:"rgba(42,157,143,0.3)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:11,fontWeight:700,color:"#2a9d8f",fontFamily:"sans-serif",flexShrink:0,marginTop:1}}>{n}</div>
                    <div style={{fontSize:13,color:"rgba(240,237,232,0.55)",fontFamily:"sans-serif",lineHeight:1.5}}>{text}</div>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* Add more files button */}
              <div style={{marginBottom:16,display:"flex",alignItems:"center",gap:10}}>
                <label style={{display:"flex",alignItems:"center",gap:7,background:"rgba(42,157,143,0.08)",border:"1px dashed rgba(42,157,143,0.3)",borderRadius:9,padding:"7px 14px",cursor:"pointer",fontSize:12.5,color:"rgba(42,157,143,0.8)",fontFamily:"sans-serif"}}>
                  <input type="file" accept=".csv,.tsv" multiple style={{display:"none"}} onChange={e=>handleFiles([...e.target.files])}/>
                  + Add / refresh files
                </label>
                <span style={{fontSize:11.5,color:"rgba(240,237,232,0.25)",fontFamily:"sans-serif"}}>Your data auto-saves between sessions</span>
              </div>
              {messages.map((m,i)=><Bubble key={i} msg={m}/>)}
              {thinking && (
                <div className="msg-in" style={{display:"flex",gap:10,alignItems:"flex-start",marginBottom:14}}>
                  <div style={{width:28,height:28,borderRadius:"50%",background:"linear-gradient(135deg,#264653,#2a9d8f)",display:"flex",alignItems:"center",justifyContent:"center",fontSize:12,color:"#fff",flexShrink:0}}>✦</div>
                  <div style={{background:"rgba(255,255,255,0.06)",border:"1px solid rgba(255,255,255,0.09)",borderRadius:"4px 14px 14px 14px"}}><TypingDots/></div>
                </div>
              )}
              <div ref={bottomRef}/>
            </>
          )}
        </div>

        {/* Chips */}
        {hasData&&messages.length>0&&!thinking&&(
          <div style={{padding:"7px 22px",display:"flex",gap:6,overflowX:"auto",flexShrink:0,background:"rgba(0,0,0,0.12)"}}>
            {STARTERS.slice(0,5).map((s,i)=><button key={i} className="chip" onClick={()=>sendMessage(s)} style={{background:"rgba(255,255,255,0.04)",border:"1px solid rgba(255,255,255,0.09)",borderRadius:18,padding:"4px 12px",color:"rgba(240,237,232,0.45)",fontSize:11.5,cursor:"pointer",whiteSpace:"nowrap",fontFamily:"sans-serif",transition:"all 0.16s"}}>{s}</button>)}
          </div>
        )}

        {/* Input */}
        {hasData && (
          <div style={{padding:"13px 18px",display:"flex",gap:9,alignItems:"flex-end",background:"rgba(255,255,255,0.02)",borderTop:"1px solid rgba(255,255,255,0.06)",flexShrink:0}}>
            <textarea ref={inputRef} value={input} onChange={e=>setInput(e.target.value)}
              onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();sendMessage();}}}
              placeholder="Describe a sales issue or ask anything about your data…"
              rows={1}
              style={{flex:1,background:"rgba(0,0,0,0.32)",border:"1px solid rgba(255,255,255,0.09)",borderRadius:11,padding:"11px 14px",color:"#f0ede8",fontSize:13.5,resize:"none",fontFamily:"'Lora',serif",lineHeight:1.5,maxHeight:100,overflowY:"auto",transition:"border-color 0.2s"}}
              onFocus={e=>e.target.style.borderColor="rgba(244,162,97,0.45)"}
              onBlur={e=>e.target.style.borderColor="rgba(255,255,255,0.09)"}
            />
            <button className="send" onClick={()=>sendMessage()} disabled={!input.trim()||thinking}
              style={{width:40,height:40,borderRadius:11,border:"none",background:input.trim()&&!thinking?"#e76f51":"rgba(255,255,255,0.06)",color:"#fff",fontSize:16,cursor:input.trim()&&!thinking?"pointer":"not-allowed",display:"flex",alignItems:"center",justifyContent:"center",flexShrink:0,transition:"all 0.18s"}}>↑</button>
          </div>
        )}

      </div>
    </div>
  );
}
