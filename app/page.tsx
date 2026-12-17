"use client";

import { useEffect, useRef, useState } from "react";

type Disk = {_id:string; name:string; bucketName:string; usedBytes:number; reservedBytes?:number; quotaBytes:number; status?:string};
type StoredFile = {_id:string; name:string; size:number; contentType:string; createdAt:string; expiresAt:string|null; shareId:string};

const fmt=(n:number)=>{if(!n)return "0 B";const u=["B","KB","MB","GB","TB"];const i=Math.floor(Math.log(n)/Math.log(1024));return `${(n/Math.pow(1024,i)).toFixed(i?1:0)} ${u[i]}`};
const jsonResponse = async (response: Response) => {
  const text = await response.text();
  try { return JSON.parse(text); } catch { throw new Error(text.slice(0,160) || "Server returned an invalid response"); }
};

export default function Home(){
 const [authenticated,setAuthenticated]=useState(false);
 const [authReady,setAuthReady]=useState(false);
 const [authPin,setAuthPin]=useState("");
 const [authError,setAuthError]=useState("");
 const [disks,setDisks]=useState<Disk[]>([]);
 const [loading,setLoading]=useState(true);
 const [showAdd,setShowAdd]=useState(false);
 const [selected,setSelected]=useState<Disk|null>(null);
 const [files,setFiles]=useState<StoredFile[]>([]);
 const [filesLoading,setFilesLoading]=useState(false);
 const [error,setError]=useState("");
 const [query,setQuery]=useState("");
 const [expiry,setExpiry]=useState("never");
 const [uploading,setUploading]=useState(false);
 const [downloading,setDownloading]=useState(false);
 const [uploadProgress,setUploadProgress]=useState(0);
 const [selectedIds,setSelectedIds]=useState<string[]>([]);
 const [clearOpen,setClearOpen]=useState(false);
 const [clearMode,setClearMode]=useState<""|"selected"|"all"|"expired">("");
 const [clearPin,setClearPin]=useState("");
 const [allConfirm,setAllConfirm]=useState("");
 const [form,setForm]=useState({name:"",bucketName:"",endpoint:"",keyId:"",applicationKey:""});
 const fileInput=useRef<HTMLInputElement|null>(null);
 const activeXhr=useRef<XMLHttpRequest|null>(null);
 const reservationRef=useRef<string|null>(null);
 const cancelledRef=useRef(false);

 async function refresh(){
   setLoading(true);
   try{
     const r=await fetch("/api/disks");
     const j=await jsonResponse(r);
     if(r.status===401){
       sessionStorage.removeItem("imazine-tab-unlocked");
       setAuthenticated(false);setAuthReady(true);setError("");return;
     }
     if(!r.ok)throw new Error(j.error||"Could not load disks");
     setDisks(j.disks||[]);
     if(selected)setSelected((j.disks||[]).find((disk:Disk)=>disk._id===selected._id)||null);
   }catch(e:any){setError(e.message||"Could not load disks")}finally{setLoading(false)}
 }
 async function refreshFiles(disk:Disk){
   setFilesLoading(true);
   try{
     const r=await fetch(`/api/disks/${disk._id}/files`);
     const j=await jsonResponse(r);
     if(!r.ok)throw new Error(j.error||"Could not load files");
     setFiles(j.files||[]);
   }catch(e:any){setError(e.message||"Could not load files")}finally{setFilesLoading(false)}
 }
 useEffect(()=>{
   const checkTabSession=async()=>{
     if(sessionStorage.getItem("imazine-tab-unlocked")!=="1"){
       setLoading(false);setAuthReady(true);return;
     }
     try{
       const response=await fetch("/api/auth");
       const result=await jsonResponse(response);
       if(result.authenticated){setAuthenticated(true);await refresh()}
       else sessionStorage.removeItem("imazine-tab-unlocked");
     }catch{sessionStorage.removeItem("imazine-tab-unlocked")}
     setAuthReady(true);
   };
   checkTabSession();
 },[]);

 async function unlockDashboard(e:React.FormEvent){
   e.preventDefault();setAuthError("");
   try{
     const response=await fetch("/api/auth",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({pin:authPin})});
     const result=await jsonResponse(response);
     if(!response.ok){setAuthError(result.error||"Could not verify PIN.");return}
     sessionStorage.setItem("imazine-tab-unlocked","1");
     setAuthenticated(true);setAuthPin("");await refresh();
   }catch(e:any){setAuthError(e.message||"Could not verify PIN.")}
 }
 useEffect(()=>{
   if(!selected)return;
   refreshFiles(selected);
   fetch(`/api/disks/${selected._id}/cors`,{method:"POST"}).then(async (response)=>{
     const result=await jsonResponse(response);
     if(!response.ok)setError(result.error||"Could not configure bucket CORS");
     else if(error==="Could not configure bucket CORS")setError("");
   }).catch(()=>undefined);
 },[selected]);
 const totalUsed=disks.reduce((a,d)=>a+d.usedBytes,0), totalCap=disks.length*10*1024**3;

 async function addDisk(e:React.FormEvent){
   e.preventDefault();setError("");
   const r=await fetch("/api/disks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(form)});
   const j=await jsonResponse(r);
   if(!r.ok){setError(j.error||"Could not add disk");return}
   setForm({name:"",bucketName:"",endpoint:"",keyId:"",applicationKey:""});setShowAdd(false);refresh();
 }

 function putBlob(url:string, blob:Blob, onProgress:(loaded:number,total:number)=>void){
   return new Promise<{etag:string|null}>((resolve,reject)=>{
     const attempt=()=>{
       const xhr=new XMLHttpRequest();
       activeXhr.current=xhr;
       xhr.open("PUT",url);
       xhr.upload.onprogress=(event)=>{if(event.lengthComputable)onProgress(event.loaded,event.total)};
       xhr.onload=()=>{
         if(xhr.status>=200&&xhr.status<300)resolve({etag:xhr.getResponseHeader("ETag")});
         else if(attemptCount<3){attemptCount++;attempt()}else reject(new Error(`Upload failed (${xhr.status})`));
       };
       xhr.onerror=()=>{if(attemptCount<3){attemptCount++;attempt()}else reject(new Error("Upload network error. Check Backblaze bucket CORS for this origin and ensure PUT is allowed."))};
       xhr.onabort=()=>reject(new DOMException("Upload cancelled","AbortError"));
       xhr.send(blob);
     };
     let attemptCount=1;
     attempt();
   });
 }

 async function uploadFiles(input:HTMLInputElement){
   if(!selected||!input.files?.length)return;
   cancelledRef.current=false;
   setError("");
   for(const file of Array.from(input.files)){
     if(cancelledRef.current)break;
     if(file.size>10*1024*1024*1024){setError(`${file.name} exceeds 10 GB.`);continue}
     setUploading(true);setUploadProgress(0);reservationRef.current=null;
     try{
       const initResponse=await fetch(`/api/disks/${selected._id}/files`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({fileName:file.name,size:file.size,contentType:file.type||"application/octet-stream",expiry})});
       const init=await jsonResponse(initResponse);
       if(!initResponse.ok)throw new Error(init.error||"Could not start upload");
       reservationRef.current=init.reservationId;
       if(init.multipart){
         const partSize=10*1024*1024;
         const parts=[];
         let uploaded=0;
         for(let partNumber=1,start=0;start<file.size;partNumber++,start+=partSize){
           if(cancelledRef.current)throw new DOMException("Upload cancelled","AbortError");
           const partResponse=await fetch(`/api/disks/${selected._id}/files/parts`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reservationId:init.reservationId,partNumber})});
           const partInit=await jsonResponse(partResponse);
           if(!partResponse.ok)throw new Error(partInit.error||"Could not prepare upload part");
           const blob=file.slice(start,Math.min(start+partSize,file.size));
           const result=await putBlob(partInit.uploadUrl,blob,(loaded)=>setUploadProgress(Math.round((uploaded+loaded)/file.size*100)));
           if(!result.etag)throw new Error("B2 did not return an ETag for this part");
           parts.push({ETag:result.etag,PartNumber:partNumber});
           uploaded+=blob.size;
           setUploadProgress(Math.round(uploaded/file.size*100));
         }
         const completeResponse=await fetch(`/api/disks/${selected._id}/files/complete`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reservationId:init.reservationId,parts})});
         const complete=await jsonResponse(completeResponse);
         if(!completeResponse.ok)throw new Error(complete.error||"Could not complete upload");
         if(complete.deleteToken)localStorage.setItem(`dropnest-delete-${complete.fileId}`,complete.deleteToken);
       }else{
         await putBlob(init.uploadUrl,file,(loaded,total)=>setUploadProgress(Math.round(loaded/total*100)));
         const completeResponse=await fetch(`/api/disks/${selected._id}/files/complete`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reservationId:init.reservationId})});
         const complete=await jsonResponse(completeResponse);
         if(!completeResponse.ok)throw new Error(complete.error||"Could not complete upload");
         if(complete.deleteToken)localStorage.setItem(`dropnest-delete-${complete.fileId}`,complete.deleteToken);
       }
       setUploadProgress(100);
     }catch(e:any){
       if(e?.name==="AbortError"){
         if(reservationRef.current)await fetch(`/api/disks/${selected._id}/files/cancel`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({reservationId:reservationRef.current})});
       }else setError(e.message||"Upload failed");
     }finally{
       setUploading(false);reservationRef.current=null;activeXhr.current=null;
     }
   }
   input.value="";
   await refresh();
   await refreshFiles(selected);
 }

 function cancelUpload(){
   cancelledRef.current=true;
   activeXhr.current?.abort();
 }

 async function deleteFile(file:StoredFile){
   if(!selected)return;
   const pin=window.prompt("Enter owner PIN to permanently delete this file:");
   if(pin===null)return;
   const r=await fetch(`/api/disks/${selected._id}/files/${file._id}`,{
     method:"DELETE",
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify({pin}),
   });
   const j=await jsonResponse(r);
   if(!r.ok){setError(j.error||"Could not delete file");return}
   setError(`Storage cleared successfully. ${fmt(j.releasedBytes||file.size)} released.`);
   await refresh();await refreshFiles(selected);
 }

 function openClear(mode:"selected"|"all"|"expired"="selected"){
   setClearMode(mode);setClearOpen(true);setClearPin("");setAllConfirm("");
 }

 async function performClear(){
   if(!selected)return;
   if(clearMode==="all" && allConfirm!=="DELETE ALL"){setError("Type DELETE ALL to confirm.");return}
   const body:any={mode:clearMode,pin:clearPin};
   if(clearMode==="selected")body.fileIds=selectedIds;
   if(clearMode==="all")body.confirmAll=allConfirm;
   const r=await fetch(`/api/disks/${selected._id}/clear`,{
     method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
   });
   const j=await jsonResponse(r);
   if(!r.ok){setError(j.error||"Could not clear storage");return}
   setClearOpen(false);setClearMode("");setSelectedIds([]);
   setError(`Storage cleared successfully. ${fmt(j.releasedBytes||0)} released.`);
   await refresh();await refreshFiles(selected);
 }

 function copyShare(file:StoredFile){
   const link=`${window.location.origin}/s/${file.shareId}`;
   navigator.clipboard.writeText(link).then(()=>setError("Share link copied."));
 }

 function downloadSelected(){
   if(!selected||downloading)return;
   const chosen=files.filter(file=>selectedIds.includes(file._id));
   if(!chosen.length)return;
   setDownloading(true);
   const ids=chosen.map(file=>file._id).join(",");
   window.location.assign(`/api/disks/${selected._id}/download?ids=${encodeURIComponent(ids)}`);
   window.setTimeout(()=>setDownloading(false),2500);
 }

 const pct=(d:Disk)=>Math.min(100,d.usedBytes/d.quotaBytes*100);
 const visibleFiles=files.filter((file)=>file.name.toLowerCase().includes(query.toLowerCase()));
 if(!authReady||!authenticated)return <main className="authScreen"><form className="authCard" onSubmit={unlockDashboard}>
   <img src="/Logo-trim.png" alt="Imazine Us" className="authLogo"/>
   <div className="eyebrow">PRIVATE STORAGE</div>
   <h1>Enter your PIN</h1>
   <p>Unlock your personal cloud dashboard.</p>
   {!authReady?<div className="authLoading">Checking access…</div>:<>
    <label className="field">Admin PIN<input autoFocus required inputMode="numeric" type="password" value={authPin} onChange={e=>setAuthPin(e.target.value)} placeholder="Enter your PIN"/></label>
    {authError&&<div className="error authError">{authError}</div>}
    <button className="primary submit" type="submit">Unlock dashboard</button>
   </>}
 </form></main>;

 return <main className="shell">
  <header className="topbar"><a className="brand" href="#"><img className="brandMark" src="/Logo-trim.png" alt="Imazine Us" /></a><div className="topRight"><span className="secure"><i/> Private storage</span><button className="primary small" onClick={()=>setShowAdd(true)}>＋ Add New Disk</button></div></header>
  <section className="hero"><div><div className="eyebrow">YOUR PERSONAL CLOUD</div><h1>Everything in its <em>place.</em></h1><p>Manage your storage disks, keep files organized, and share them with a link.</p></div><div className="heroIcon"><div className="cloud">☁</div><span>IMAZINE <span>US</span></span></div></section>
  <section className="summary"><div><span className="mutedLabel">TOTAL STORAGE USED</span><strong>{fmt(totalUsed)} <small>/ {fmt(totalCap)}</small></strong><div className="summaryBar"><i style={{width:`${totalCap?Math.min(100,totalUsed/totalCap*100):0}%`}}/></div></div><div className="summaryStat"><span className="mutedLabel">ACTIVE DISKS</span><strong>{String(disks.length).padStart(2,"0")}</strong></div><div className="summaryStat"><span className="mutedLabel">AVAILABLE SPACE</span><strong>{fmt(Math.max(0,totalCap-totalUsed))}</strong></div></section>
  <div className="sectionHead"><div><div className="eyebrow">STORAGE OVERVIEW</div><h2>Your disks <span>({disks.length})</span></h2></div><span className="hint">Each disk has a fixed 10 GB app quota</span></div>
  {error&&<div className={error==="Share link copied."||error.startsWith("Storage cleared successfully.")?"success":"error"}>{error}</div>}
  {loading?<div className="empty">Loading your storage…</div>:disks.length===0?
   <div className="firstDisk"><div className="firstDiskIcon">＋</div><h3>No disks connected yet</h3><p>Add your first Backblaze B2 disk to get started. Your connected disks will appear here.</p><button className="primary" onClick={()=>setShowAdd(true)}>＋ Add New Disk</button></div>
   :<div className="diskGrid">
   {disks.map((d,i)=><button className={`diskCard ${selected?._id===d._id?"selected":""}`} key={d._id} onClick={()=>setSelected(d)}>
    <div className="diskTop"><span className="diskGlyph">▤</span><span className="status"><i/> Connected</span></div><div className="diskName">{d.name}</div><div className="bucket">{d.bucketName}</div><div className="diskUsage"><strong>{fmt(d.usedBytes)}</strong><span>of 10 GB used</span></div><div className="progress"><i style={{width:`${pct(d)}%`}}/></div><div className="diskBottom"><span>{fmt(Math.max(0,d.quotaBytes-d.usedBytes-(d.reservedBytes||0)))} free</span><span>DISK {String(i+1).padStart(2,"0")}</span></div>
   </button>)}
   <button className="addCard" onClick={()=>setShowAdd(true)}><span className="plus">＋</span><strong>Add a new disk</strong><small>Connect another Backblaze B2 bucket</small></button>
  </div>}
  {selected&&<section className="filesPanel">
   <div className="sectionHead"><div><div className="eyebrow">DISK CONTENTS</div><h2>{selected.name}</h2></div><button className="secondary" onClick={()=>setSelected(null)}>Close</button></div>
   <div className="fileActions">
    <input ref={fileInput} type="file" multiple hidden onChange={e=>{if(e.target)uploadFiles(e.target)}}/>
    <button className="primary" disabled={uploading} onClick={()=>fileInput.current?.click()}>＋ Upload Files</button>
    <button className="secondary" disabled={!files.some(file=>selectedIds.includes(file._id))||downloading} onClick={downloadSelected}>{downloading?"Preparing ZIP…":`Download Selected (${files.filter(file=>selectedIds.includes(file._id)).length})`}</button>
    <button className="secondary" onClick={()=>refreshFiles(selected)}>↻ Refresh</button>
    <button className="dangerButton" onClick={()=>{setClearOpen(true);setClearMode("");setClearPin("");setAllConfirm("")}}>Clear Storage</button>
    <input className="fileSearch" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search files"/>
    <select className="expirySelect" value={expiry} onChange={e=>setExpiry(e.target.value)} aria-label="Upload expiry"><option value="never">Never expire</option><option value="24h">24 hours</option><option value="7d">7 days</option></select>
   </div>
   {uploading&&<div className="uploadStatus"><div><strong>Uploading… {uploadProgress}%</strong><button className="secondary" onClick={cancelUpload}>Cancel</button></div><div className="summaryBar"><i style={{width:`${uploadProgress}%`}}/></div></div>}
   {filesLoading ? (
    <div className="empty">Loading files…</div>
   ) : visibleFiles.length===0 ? (
    <div className="empty"><span className="emptyIcon">▱</span><strong>{query?"No matching files":"Ready for your files"}</strong><p>{query?"Try another search.":"This bucket has no uploaded files yet."}</p></div>
   ) : (
    <div className="fileTableWrap">
     <table className="fileTable">
      <thead><tr><th><input type="checkbox" aria-label="Select all visible files" checked={visibleFiles.length>0&&visibleFiles.every(file=>selectedIds.includes(file._id))} onChange={e=>setSelectedIds(e.target.checked?Array.from(new Set([...selectedIds,...visibleFiles.map(file=>file._id)])):selectedIds.filter(id=>!visibleFiles.some(file=>file._id===id)))}/></th><th>Name</th><th>Type</th><th>Size</th><th>Uploaded</th><th>Expires</th><th>Actions</th></tr></thead>
      <tbody>{visibleFiles.map(file=><tr key={file._id}>
       <td><input type="checkbox" aria-label={`Select ${file.name}`} checked={selectedIds.includes(file._id)} onChange={e=>setSelectedIds(e.target.checked?[...selectedIds,file._id]:selectedIds.filter(id=>id!==file._id))}/></td>
       <td title={file.name}>{file.name}</td><td>{file.contentType||"—"}</td><td>{fmt(file.size)}</td><td>{new Date(file.createdAt).toLocaleDateString()}</td><td>{file.expiresAt?new Date(file.expiresAt).toLocaleString(): "Never"}</td>
       <td className="fileActionsCell"><a className="tableAction" href={`/s/${file.shareId}`} target="_blank" rel="noreferrer">Download</a><button className="tableAction" onClick={()=>copyShare(file)}>Copy Share Link</button><button className="tableAction danger" onClick={()=>deleteFile(file)}>Delete</button></td>
      </tr>)}</tbody>
     </table>
    </div>
   )}
  </section>}
  <footer><span>© 2026 Imazine Us</span><span>Simple. Private. Organized.</span></footer>
  {clearOpen&&<div className="modalBackdrop" onMouseDown={e=>{if(e.target===e.currentTarget){setClearOpen(false);setClearMode("")}}}><div className="modal clearModal">
   <button type="button" className="close" onClick={()=>{setClearOpen(false);setClearMode("")}}>×</button>
   <div className="eyebrow">DANGER ZONE</div><h2>Clear Storage</h2>
   {!clearMode?<div className="clearOptions">
    <button className="clearOption" disabled={!selectedIds.length} onClick={()=>setClearMode("selected")}><strong>Delete Selected Files</strong><span>{selectedIds.length} selected · {fmt(files.filter(file=>selectedIds.includes(file._id)).reduce((sum,file)=>sum+file.size,0))}</span></button>
    <button className="clearOption" onClick={()=>setClearMode("all")}><strong>Delete All Files</strong><span>{selected?.name} · {files.length} files · {fmt(files.reduce((sum,file)=>sum+file.size,0))}</span></button>
    <button className="clearOption" onClick={()=>setClearMode("expired")}><strong>Clear Expired Files</strong><span>{files.filter(file=>file.expiresAt&&new Date(file.expiresAt)<=new Date()).length} expired files</span></button>
   </div>:<>
    {clearMode==="all"&&<div className="clearWarning"><strong>Are you sure you want to permanently delete ALL files from this disk?</strong><span>{selected?.name} · {files.length} files · {fmt(files.reduce((sum,file)=>sum+file.size,0))} to release</span><label className="field">Type DELETE ALL<input value={allConfirm} onChange={e=>setAllConfirm(e.target.value)} /></label></div>}
    {clearMode==="selected"&&<p className="modalIntro">{selectedIds.length} selected files · {fmt(files.filter(file=>selectedIds.includes(file._id)).reduce((sum,file)=>sum+file.size,0))} to release</p>}
    {clearMode==="expired"&&<p className="modalIntro">Delete expired files · {fmt(files.filter(file=>file.expiresAt&&new Date(file.expiresAt)<=new Date()).reduce((sum,file)=>sum+file.size,0))} to release</p>}
    <label className="field">Owner PIN<input type="password" value={clearPin} onChange={e=>setClearPin(e.target.value)} /></label>
    <div className="clearModalActions"><button className="secondary" onClick={()=>setClearMode("")}>Back</button><button className="dangerButton" disabled={!clearPin||(clearMode==="all"&&allConfirm!=="DELETE ALL")} onClick={performClear}>Permanently Delete</button></div>
   </>}
  </div></div>}
  {showAdd&&<div className="modalBackdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setShowAdd(false)}}><form className="modal" onSubmit={addDisk}><button type="button" className="close" onClick={()=>setShowAdd(false)}>×</button><div className="eyebrow">CONNECT STORAGE</div><h2>Add new disk</h2><p className="modalIntro">Connect a private Backblaze B2 bucket. Each disk receives a fixed 10 GB application quota.</p>
   {([["name","Disk Name","e.g. Marketing Archive"],["bucketName","Bucket Name","e.g. dropnest-disk-2"],["endpoint","S3 Endpoint","https://s3.region.backblazeb2.com"],["keyId","Key ID","Backblaze application key ID"],["applicationKey","Application Key","Paste secret application key"]] as const).map(([k,label,ph])=><label className="field" key={k}>{label}<input required type={k==="applicationKey"?"password":"text"} placeholder={ph} value={form[k]} onChange={e=>setForm({...form,[k]:e.target.value})}/></label>)}
   <div className="quotaNote">♧ Fixed application quota <strong>10 GB</strong> · Provider: Backblaze B2</div><button className="primary submit" type="submit">Connect Disk</button></form></div>}
 </main>
}
