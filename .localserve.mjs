import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root='/tmp/zma';
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.json':'application/json','.webmanifest':'application/json','.apk':'application/vnd.android.package-archive'};
http.createServer(async (req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(u.pathname.startsWith('/api/')){
    const chunks=[]; for await (const c of req) chunks.push(c);
    try{
      const r=await fetch('http://127.0.0.1:8787'+u.pathname+u.search,{method:req.method,headers:{...req.headers,host:'127.0.0.1:8787'},body:['GET','HEAD'].includes(req.method)?undefined:Buffer.concat(chunks)});
      const buf=Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status,{'content-type':r.headers.get('content-type')||'application/json','access-control-allow-origin':'*'});
      res.end(buf);
    }catch(e){res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({success:false,error:'proxy: '+e.message}));}
    return;
  }
  let f=path.join(root,decodeURIComponent(u.pathname));
  if(u.pathname==='/') f=path.join(root,'index.html');
  fs.readFile(f,(e,b)=>{ if(e){res.writeHead(404);res.end('nf');return;} res.writeHead(200,{'content-type':types[path.extname(f)]||'application/octet-stream'}); res.end(b); });
}).listen(8099,'127.0.0.1',()=>console.log('static+proxy on 8099'));
