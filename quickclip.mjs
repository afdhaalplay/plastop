// Optional Cloudflare Worker. Use only for non-sensitive text or images.
// The relay sees the content. Do not log request bodies, codes or patient data.
import { DurableObject } from 'cloudflare:workers';
import page from './index.html';
const enc = new TextEncoder();
export class OneClip extends DurableObject {
 async create(value) {
   const store=this.ctx.storage;
   if(store.kv.get('until')!==undefined)return false;
   const until=Date.now()+300000;
   // SQLite-backed synchronous writes, plus an alarm in the same turn.
   store.kv.put('until',until);
   store.kv.put('clip',value);
   await store.setAlarm(until);
   return true;
 }
 take(){
   const kv=this.ctx.storage.kv;
   if(!(kv.get('until')>Date.now()))return null;
   const value=kv.get('clip');
   if(value===undefined)return null;
   kv.delete('clip'); // reserve the code until expiry to prevent early re-use
   return value;
 }
 async alarm(){
   const store=this.ctx.storage,until=store.kv.get('until');
   if(until>Date.now())await store.setAlarm(until);
   else await store.deleteAll();
 }
}
function makeCode(){
  let x;
  do { x=crypto.getRandomValues(new Uint32Array(1))[0] } while(x>=4294000000);
  return String(x%1000000).padStart(6,'0');
}
async function readBounded(req) {
  if(!req.body) return null;
  const reader=req.body.getReader(), dec=new TextDecoder();
  let length=0,s='';
  for(;;){
    const {done,value}=await reader.read();
    if(done) break;
    length+=value.length;
    if(length>1100000){await reader.cancel(); return null}
    s+=dec.decode(value,{stream:true});
  }
  try{return JSON.parse(s+dec.decode())}catch{return null}
}
export default {
  async fetch(req,env) {
    const url=new URL(req.url);
    if(req.method==='GET'&&url.pathname==='/'){
      const html=page.replace('const API = "";','const API = location.origin;');
      return new Response(html,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"frame-ancestors 'none'; base-uri 'none'; object-src 'none'"}});
    }
    const origin=req.headers.get('Origin');
    if(!origin || (origin!==url.origin && origin!=='https://afdhaalplay.github.io' && origin!=='https://op.zumafi.com') || !origin.startsWith('https://')) return new Response(null,{status:403});
    const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type','Cache-Control':'no-store','Vary':'Origin',
      'X-Content-Type-Options':'nosniff'};
    const reply=(status,data={})=>Response.json(data,{status,headers});
    if(req.method==='OPTIONS')return new Response(null,{status:204,headers});
    const path=new URL(req.url).pathname;
    if(req.method!=='POST'||!['/send','/take'].includes(path))return reply(404);
    if(req.headers.get('Content-Type')?.split(';')[0]!=='application/json')return reply(415);
    try{
      const ip=req.headers.get('CF-Connecting-IP')||'local';
      const limiter=path==='/send'?env.SEND:env.TAKE;
      if(!(await limiter.limit({key:ip})).success)return reply(429);
      const body=await readBounded(req);
      if(!body || typeof body!=='object')return reply(400);
      const clip=code=>env.CLIPS.get(env.CLIPS.idFromName(code));
      if(path==='/take'){
        const {code}=body;
        if(typeof code!=='string'||!/^\d{6}$/.test(code))return reply(400);
        const result=await clip(code).take();
        return result?reply(200,result):reply(404);
      }
      const {kind,data}=body;
      if(typeof data!=='string' || !(kind==='text' && data.trim() && enc.encode(data).length<=65536 ||
        kind==='image' && data.length<=1048600 && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)))return reply(400);
      for(let i=0;i<6;i++){
        const code=makeCode();
        if(await clip(code).create({kind,data}))return reply(201,{code});
      }
      return reply(503);
    } catch {return reply(503)}
  }
};
