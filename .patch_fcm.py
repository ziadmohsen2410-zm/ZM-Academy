import io

# ------------------------------------------------------------------ worker.js
p = 'worker.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, count=1):
    global s
    n = s.count(old)
    assert n == count, 'anchor %d != %d: %r' % (n, count, old[:80])
    s = s.replace(old, new)

FCM_BLOCK = r'''
// ---- Firebase Cloud Messaging (notifications from inside the installed app) ----
// Off unless FCM_ENABLED=1 AND a service-account key sits in app_secrets. Until
// both are in place every function here is a no-op, so nothing changes for anyone.
const fcmTokenCache = new Map();
async function ensureFcmTables(env){
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS fcm_tokens (id INTEGER PRIMARY KEY AUTOINCREMENT,user_type TEXT NOT NULL,user_id INTEGER NOT NULL,token TEXT NOT NULL,platform TEXT NOT NULL DEFAULT 'android',user_agent TEXT,created_at TEXT NOT NULL DEFAULT (datetime('now')),last_success_at TEXT,fail_count INTEGER NOT NULL DEFAULT 0,UNIQUE(user_type,user_id,token))`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_fcm_tokens_user ON fcm_tokens(user_type,user_id)`).run();
}
function fcmEnabled(env){ return String(env?.FCM_ENABLED||'0')==='1'; }
function fcmBase64Url(input){
  const bytes=input instanceof ArrayBuffer?new Uint8Array(input):input;
  let binary='';
  for(let i=0;i<bytes.length;i++) binary+=String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function fcmPemToBuffer(pem){
  const body=String(pem||'').replace(/-----BEGIN [^-]+-----/g,'').replace(/-----END [^-]+-----/g,'').replace(/\s+/g,'');
  if(!body) return null;
  const raw=atob(body);
  const out=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) out[i]=raw.charCodeAt(i);
  return out.buffer;
}
async function fcmServiceAccount(env){
  try{
    await ensurePushTables(env);
    const row=await env.DB.prepare(`SELECT value FROM app_secrets WHERE name='fcm_service_account'`).first();
    if(!row?.value) return null;
    const account=JSON.parse(row.value);
    if(!account?.client_email||!account?.private_key) return null;
    return account;
  }catch(error){ console.error('FCM_SERVICE_ACCOUNT_FAILED',error?.message||error); return null; }
}
async function fcmAccessToken(env, account){
  try{
    const now=Math.floor(Date.now()/1000);
    const cached=fcmTokenCache.get(account.client_email);
    if(cached&&cached.expires>now+60) return cached.token;
    const encoder=new TextEncoder();
    const header=fcmBase64Url(encoder.encode(JSON.stringify({alg:'RS256',typ:'JWT'})));
    const claims=fcmBase64Url(encoder.encode(JSON.stringify({
      iss:account.client_email,
      scope:'https://www.googleapis.com/auth/firebase.messaging',
      aud:'https://oauth2.googleapis.com/token',
      iat:now,
      exp:now+3600
    })));
    const keyBuffer=fcmPemToBuffer(account.private_key);
    if(!keyBuffer) return null;
    const key=await crypto.subtle.importKey('pkcs8',keyBuffer,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
    const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',key,encoder.encode(`${header}.${claims}`));
    const assertion=`${header}.${claims}.${fcmBase64Url(signature)}`;
    const res=await fetch('https://oauth2.googleapis.com/token',{
      method:'POST',
      headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion}).toString()
    });
    if(!res.ok){ console.error('FCM_TOKEN_HTTP',res.status,(await res.text()).slice(0,200)); return null; }
    const data=await res.json().catch(()=>({}));
    const token=clean(data?.access_token,4000);
    if(!token) return null;
    fcmTokenCache.set(account.client_email,{token,expires:now+Number(data?.expires_in||3600)});
    return token;
  }catch(error){ console.error('FCM_TOKEN_FAILED',error?.message||error); return null; }
}
async function sendFcmForRecipients(env, recipients, payload, ctx){
  try{
    if(!fcmEnabled(env)) return 0;
    const list=(recipients||[]).filter(r=>r&&NOTIFY_RECIPIENT_TYPES_LOCAL.includes(r.type)&&Number(r.id)>0);
    if(!list.length) return 0;
    const account=await fcmServiceAccount(env);
    if(!account) return 0;
    await ensureFcmTables(env);
    const tokens=[];
    for(const r of list){
      const rows=await env.DB.prepare(`SELECT token FROM fcm_tokens WHERE user_type=? AND user_id=? LIMIT 20`).bind(r.type,Number(r.id)).all();
      for(const row of rows.results||[]) if(row.token) tokens.push(row.token);
    }
    const unique=[...new Set(tokens)];
    if(!unique.length) return 0;
    const accessToken=await fcmAccessToken(env,account);
    if(!accessToken) return 0;
    const projectId=clean(env.FCM_PROJECT_ID||account.project_id,80);
    if(!projectId) return 0;
    const endpoint=`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;
    const delivery=(async()=>{
      let delivered=0;
      for(const token of unique){
        try{
          const res=await fetch(endpoint,{
            method:'POST',
            headers:{authorization:'Bearer '+accessToken,'content-type':'application/json'},
            body:JSON.stringify({message:{
              token,
              notification:{title:payload.title,body:payload.body},
              data:{type:String(payload.type||'general'),link:String(payload.link||''),tag:String(payload.tag||'')},
              android:{priority:payload.important?'HIGH':'NORMAL',notification:{channel_id:'zm_academy'}}
            }})
          });
          if(res.ok){
            delivered++;
            await env.DB.prepare(`UPDATE fcm_tokens SET last_success_at=datetime('now'), fail_count=0 WHERE token=?`).bind(token).run();
            continue;
          }
          const detail=(await res.text().catch(()=>'')).slice(0,300);
          if(res.status===404||/UNREGISTERED|NOT_FOUND|INVALID_ARGUMENT/.test(detail)){
            await env.DB.prepare(`DELETE FROM fcm_tokens WHERE token=?`).bind(token).run();
          }else{
            await env.DB.prepare(`UPDATE fcm_tokens SET fail_count=fail_count+1 WHERE token=?`).bind(token).run();
          }
          console.error('FCM_SEND_FAILED',res.status,detail);
        }catch(error){ console.error('FCM_SEND_ERROR',error?.message||error); }
      }
      return delivered;
    })();
    if(ctx&&typeof ctx.waitUntil==='function'){ ctx.waitUntil(delivery); return unique.length; }
    return await delivery;
  }catch(error){ console.error('FCM_FAILED',error?.message||error); return 0; }
}
async function saveFcmToken(env, userType, userId, request, body){
  const token=clean(body?.token,4000);
  if(!token||token.length<20) return {error:'رمز الجهاز غير صالح.', status:400};
  if(!fcmEnabled(env)) return {error:'إشعارات التطبيق غير مفعّلة على السيرفر بعد.', status:503};
  await ensureFcmTables(env);
  await env.DB.prepare(`INSERT INTO fcm_tokens(user_type,user_id,token,platform,user_agent) VALUES(?,?,?,?,?) ON CONFLICT(user_type,user_id,token) DO UPDATE SET platform=excluded.platform, user_agent=excluded.user_agent, fail_count=0`).bind(userType,Number(userId),token,clean(body?.platform,20)||'android',clean(request.headers.get('user-agent')||'',200)).run();
  return {status:201, message:'تم ربط إشعارات التطبيق بالجهاز ده.'};
}
async function removeFcmToken(env, userType, userId, body){
  const token=clean(body?.token,4000);
  await ensureFcmTables(env);
  if(token) await env.DB.prepare(`DELETE FROM fcm_tokens WHERE user_type=? AND user_id=? AND token=?`).bind(userType,Number(userId),token).run();
  else await env.DB.prepare(`DELETE FROM fcm_tokens WHERE user_type=? AND user_id=?`).bind(userType,Number(userId)).run();
  return {message:'تم فصل إشعارات التطبيق عن الجهاز ده.'};
}
'''

# insert the FCM block right after removePushSubscription()
anchor = "async function pushStatus(env, userType, userId){"
sub(anchor, FCM_BLOCK.strip('\n') + "\n" + anchor)

# fan out: every notification row that goes to web push also goes to FCM
sub(
"""    if(pushTargets.length){
      await sendWebPushForRecipients(env, pushTargets, {title, body:bodyText, type, link:link||'', important:!!important, tag:dedupe||`${type}:${Date.now()}`}, ctx);
    }""",
"""    if(pushTargets.length){
      const pushPayload={title, body:bodyText, type, link:link||'', important:!!important, tag:dedupe||`${type}:${Date.now()}`};
      await sendWebPushForRecipients(env, pushTargets, pushPayload, ctx);
      await sendFcmForRecipients(env, pushTargets, pushPayload, ctx);
    }""")

# role endpoints
sub(
"""    if (method==='POST' && path==='/api/student/platform/push/unsubscribe') {""",
"""    if (method==='POST' && path==='/api/student/platform/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'student',session.student_id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/student/platform/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'student',session.student_id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/student/platform/push/unsubscribe') {""")

sub(
"""    if (method==='POST' && path==='/api/parent/push/unsubscribe') {""",
"""    if (method==='POST' && path==='/api/parent/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'parent',parent.id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/parent/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'parent',parent.id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/parent/push/unsubscribe') {""")

sub(
"""    if (method==='POST' && path==='/api/admin/platform/push/unsubscribe') {""",
"""    if (method==='POST' && path==='/api/admin/platform/push/fcm') {
      const body=await request.json().catch(()=>({}));
      const saved=await saveFcmToken(env,'admin',admin.id,request,body);
      if(saved.error) return reply(request, env, {success:false,error:saved.error}, saved.status);
      return reply(request, env, {success:true, message:saved.message}, saved.status);
    }
    if (method==='POST' && path==='/api/admin/platform/push/fcm/remove') {
      const body=await request.json().catch(()=>({}));
      const removed=await removeFcmToken(env,'admin',admin.id,body);
      return reply(request, env, {success:true, message:removed.message});
    }
    if (method==='POST' && path==='/api/admin/platform/push/unsubscribe') {""")

io.open(p, 'w', encoding='utf-8').write(s)
print('worker.js patched')

# ------------------------------------------------------------------ pages
NATIVE_JS = r'''
// ---- notifications inside the installed app (Capacitor + Firebase) ----
// Runs only in the native shell, and only when the worker has FCM switched on.
// In a browser this function returns immediately, so Chrome push stays as it is.
async function zmNativePushRegister(savePath){
  try{
    const plugin=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.PushNotifications;
    if(!plugin) return false;
    const already=window.__zmNativePushHooked;
    if(already) return true;
    window.__zmNativePushHooked=true;
    plugin.addListener('registration', async token=>{
      try{ await api(savePath,{method:'POST',body:JSON.stringify({token:token.value,platform:'android'})}); }
      catch(error){ console.error('FCM_TOKEN_SAVE_FAILED',error&&error.message||error); }
    });
    plugin.addListener('registrationError', error=>{ console.error('FCM_REGISTRATION_FAILED',(error&&error.error)||error); });
    plugin.addListener('pushNotificationActionPerformed', action=>{
      try{
        const link=action&&action.notification&&action.notification.data&&action.notification.data.link;
        if(link&&typeof window.__zmOpenSection==='function') window.__zmOpenSection(link);
      }catch(error){}
    });
    await plugin.requestPermissions();
    await plugin.register();
    return true;
  }catch(error){ console.error('FCM_SETUP_FAILED',error&&error.message||error); return false; }
}
'''

PAGE_HOOKS = {
    'admin.html': ("function adminPushPaint(text,on){", "async function adminPushState(){"),
    'student.html': ("async function zmPushState(){", None),
    'parent.html': ("async function parentPushState(){", None),
}
SAVE_PATH = {
    'admin.html': '/api/admin/platform/push/fcm',
    'student.html': '/api/student/platform/push/fcm',
    'parent.html': '/api/parent/push/fcm',
}

for page, (anchor, _) in PAGE_HOOKS.items():
    html = io.open(page, encoding='utf-8').read()
    assert html.count(anchor) == 1, (page, html.count(anchor))
    html = html.replace(anchor, NATIVE_JS.strip('\n') + "\n" + anchor, 1)
    # call it from the page's own push-state painter, which already runs once the
    # session exists; it is a no-op in a browser.
    marker = "async function %s(){" % ('adminPushState' if page == 'admin.html' else 'zmPushState' if page == 'student.html' else 'parentPushState')
    assert html.count(marker) == 1, (page, marker)
    html = html.replace(marker, marker + "\n  zmNativePushRegister('%s').catch(()=>{});" % SAVE_PATH[page], 1)
    io.open(page, 'w', encoding='utf-8').write(html)
    print(page, 'hooked')

# ------------------------------------------------------------------ config flags
for toml in ('wrangler.toml', 'wrangler.preview.toml'):
    text = io.open(toml, encoding='utf-8').read()
    if 'FCM_ENABLED' in text:
        print(toml, 'already has the flag'); continue
    assert '[vars]' in text, toml
    text = text.replace('[vars]', '[vars]\nFCM_ENABLED = "0"', 1)
    io.open(toml, 'w', encoding='utf-8').write(text)
    print(toml, 'flag added')
