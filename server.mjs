import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
const {MASAR_URL:url,MASAR_GATEWAY_KEY:key,PORT=8080}=process.env;
const origin='https://masar-alnashama.onrender.com/';
const raw=(process.env.GOOGLE_SITE_VERIFICATION||'').trim();
const token=(raw.match(/\bcontent\s*=\s*["']([a-zA-Z0-9_-]+)["']/i)||[])[1]||raw;
const tag=/^[a-zA-Z0-9_-]{1,200}$/.test(token)?'<meta name="google-site-verification" content="'+token+'">':'';
const homeHead='<head>'+tag+'<link rel="canonical" href="'+origin+'"><meta name="description" content="مسار النشامى لطلبة الدبلوم العالي لإعداد المعلمين في جامعة مؤتة. ابحث عن مدارس التدريب الميداني القريبة، وقدّم طلب التسكين وتابع نتيجته وحمّل كتاب التسكين بعد القبول.">';
const source=readFileSync(new URL('./student.html',import.meta.url),'utf8');
const page=Buffer.from(source.replace('<head>','').replace('<meta charset="utf-8">','<meta charset="utf-8">'+homeHead).replace('lang="ar" dir="rtl"><meta charset="utf-8"><head>','lang="ar" dir="rtl"><head><meta charset="utf-8">').replace(/<title>[^<]*<\/title>/,'<title>مسار النشامى | تسكين طلبة الدبلوم العالي في مدارس التدريب الميداني – جامعة مؤتة</title>'));

const gz=gzipSync(page);
async function upstream(op,args){
 const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,args,key}),signal:AbortSignal.timeout(35000)});
 if(!r.ok)throw Error('upstream');
 return await r.json()
}
function limit(n){
 const queue=[];let active=0;
 function run(){
  if(active>=n||!queue.length)return;
  const {work,done,fail}=queue.shift();active++;
  Promise.resolve().then(work).then(done,fail).finally(()=>{active--;run()})
 }
 return work=>new Promise((done,fail)=>{
  if(queue.length>=500)return done({error:'ازدحام مؤقت. أعد المحاولة بعد قليل.'});
  queue.push({work,done,fail});run()
 })
}
export function build(remote=upstream){
 const reads=limit(10),writes=limit(1),packed=new WeakMap();
 let pending=null,cache=null,expiry=0,seq=0;
 async function state(){
  if(cache&&Date.now()<expiry)return cache;
  if(!pending){
   const start=seq;
   pending=remote('state',[]).then(d=>{
    if(d.result?.teachers&&d.result?.schools&&d.result?.requests?.length===0){
     if(start===seq){cache=d;expiry=Date.now()+6500}
     return d
    }
    return {result:{retry:true}}
   }).finally(()=>{pending=null})
  }
  return pending
 }
 return createServer(async(req,res)=>{
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Cache-Control','no-store');
  function send(d){res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(d))}
  const path=req.url.split('?',1)[0];
  res.setHeader('X-Frame-Options','DENY');
  const browse=req.method==='GET'||req.method==='HEAD';
  if(browse&&path==='/robots.txt'){
   res.setHeader('Content-Type','text/plain; charset=utf-8');
   return res.end('User-agent: *\nAllow: /\nDisallow: /rpc\nSitemap: '+origin+'sitemap.xml\n')
  }
  if(browse&&path==='/sitemap.xml'){
   res.setHeader('Content-Type','application/xml; charset=utf-8');
   return res.end('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>'+origin+'</loc></url></urlset>')
  }
  if(path!=='/'||!browse)res.setHeader('X-Robots-Tag','noindex, nofollow, nosnippet');
  if(req.method==='GET'&&path==='/verify'){
   const id=new URLSearchParams(req.url.slice(req.url.indexOf('?')+1)).get('verify');
   if(!/^[a-f0-9]{32}$/.test(id)){res.writeHead(400);return res.end('Invalid QR')}
   try{
    const data=await reads(()=>remote('verifyDocument',[id]));
    if(typeof data.result!=='string')throw Error();
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    return res.end(data.result.replace('<html lang="ar" dir="rtl">','<html lang="ar" dir="rtl"><meta name="viewport" content="width=device-width, initial-scale=1">'))
   }catch{res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'});return res.end('تعذّر التحقق حاليًا. حاول مجددًا.')}
  }
  if(browse&&(path==='/'||path==='/admin')){
   res.setHeader('Referrer-Policy','strict-origin');
   const encoded=/\bgzip\b/.test(req.headers['accept-encoding']||'');
   res.setHeader('Content-Type','text/html; charset=utf-8');res.setHeader('Vary','Accept-Encoding');
   if(encoded)res.setHeader('Content-Encoding','gzip');return res.end(encoded?gz:page)
  }

  if(req.method!=='POST'||path!=='/rpc'||req.headers['content-type']!=='application/json'){res.writeHead(404);return res.end()}
  try{
   let raw='';req.setEncoding('utf8');
   for await(const chunk of req){raw+=chunk;if(raw.length>4000)throw Error('size')}
   const {op,args}=JSON.parse(raw);
   if(!Array.isArray(args))throw Error('params');
   if((op==='state'&&args[0])||['loginDashboard','logout','savePerson','updatePassword','intake','decide','setPoint'].includes(op)){
    const out=await reads(()=>remote(op==='state'?'leaderState':op,args));
    if(out.result&&['decide','setPoint'].includes(op)){seq++;expiry=0}
    return send(out)
   }
   if(op==='state'){
    const data=await state();
    if(args[1]&&args[1]===data.result.version){
     const {busy,version}=data.result;return send({result:{busy,version,now:Date.now(),requests:[]}})
    }
    if(!data.result.teachers)return send(data);
    if(!packed.has(data)){
     const result={...data.result};delete result.now;
     const json=Buffer.from(JSON.stringify({result}));packed.set(data,{json,gzip:gzipSync(json)})
    }
    const compressed=/\bgzip\b/.test(req.headers['accept-encoding']||'');
    res.setHeader('Content-Type','application/json; charset=utf-8');
    if(compressed)res.setHeader('Content-Encoding','gzip');
    return res.end(packed.get(data)[compressed?'gzip':'json'])
   }
   if(op==='applyPlacement'){
    const out=await writes(async()=>{
     if(res.destroyed)return {error:'انقطع الاتصال'};
     const response=await remote(op,args);
     if(response.result){seq++;expiry=0}
     return response
    });return send(out)
   }
   if(['track','placementLetter','lookup'].includes(op))return send(await reads(()=>remote(op,args)));
   send({error:'عملية غير متاحة'})
  }catch{send({error:'تعذر تأكيد العملية. تحقق من الاتصال قبل إعادة المحاولة.'})}
 })
}
if(pathToFileURL(process.argv[1]).href===import.meta.url){
 if(!/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url||'')||!key||key.length<32)throw Error('Configure MASAR_URL and MASAR_GATEWAY_KEY');
 build().listen(Number(PORT),'0.0.0.0')
}
