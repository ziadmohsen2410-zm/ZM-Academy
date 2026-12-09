import io, sys, re

p = 'worker.js'
s = io.open(p, encoding='utf-8').read()

def sub(old, new, count=1):
    global s
    n = s.count(old)
    assert n == count, 'anchor count %d != %d for: %r' % (n, count, old[:90])
    s = s.replace(old, new)

# ---------------------------------------------------------------- helpers
sub(
"""async function requestAccountDevice(env, accountType, accountId, tokenHash, deviceName) {""",
"""// Who a device belongs to, and who should hear about it: the owner plus the
// parents linked to a student account.
async function deviceAccountInfo(env, accountType, accountId){
  const id=Number(accountId);
  try{
    if(accountType==='student'){
      const row=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(id).first();
      const recipients=[{type:'student',id}];
      try{
        const links=await env.DB.prepare(`SELECT parent_id FROM parent_student_links WHERE student_id=? AND status='approved'`).bind(id).all();
        for(const link of links.results||[]) recipients.push({type:'parent',id:Number(link.parent_id)});
      }catch(error){ console.error('DEVICE_PARENT_LINKS_FAILED',error?.message||error); }
      return {label:'الطالب',name:clean(row?.name,80),recipients};
    }
    if(accountType==='parent'){
      const row=await env.DB.prepare('SELECT name FROM parents WHERE id=?').bind(id).first();
      return {label:'ولي الأمر',name:clean(row?.name,80),recipients:[{type:'parent',id}]};
    }
    const row=await env.DB.prepare('SELECT COALESCE(display_name,username) AS name FROM admin_users WHERE id=?').bind(id).first();
    return {label:'المدرس',name:clean(row?.name,80),recipients:[{type:'admin',id}]};
  }catch(error){ console.error('DEVICE_ACCOUNT_INFO_FAILED',error?.message||error); return {label:'حساب',name:'',recipients:[]}; }
}
async function requestAccountDevice(env, accountType, accountId, tokenHash, deviceName, ctx) {""")

sub(
"""  await env.DB.batch(statements);
  return "pending";
}""",
"""  await env.DB.batch(statements);
  // The admin approves devices from the panel, so tell him the moment one lands
  // instead of leaving it to whoever opens the devices screen next.
  try{
    const pendingRow=await env.DB.prepare("SELECT id FROM account_devices WHERE account_type=? AND account_id=? AND status='pending' ORDER BY id DESC LIMIT 1").bind(accountType,accountId).first();
    const info=await deviceAccountInfo(env,accountType,accountId);
    await notifyAdmins(env,{
      title:'جهاز جديد بانتظار موافقتك',
      body:`دخل ${info.label}${info.name?` «${info.name}»`:''} من جهاز جديد (${clean(deviceName,60)||'جهاز غير معروف'}). افتح «أجهزة بانتظار الموافقة» لاعتماده أو رفضه.`,
      type:'account',
      link:'devices',
      important:1,
      dedupe:`device:${Number(pendingRow?.id||0)}:pending`
    },null,ctx);
  }catch(error){ console.error('NOTIFY_DEVICE_REQUEST_FAILED',error?.message||error); }
  return "pending";
}""")

# ---------------------------------------------------------------- call sites
sub('const deviceState = await requestAccountDevice(env, "teacher", admin.id, teacherDeviceHash, deviceName);',
    'const deviceState = await requestAccountDevice(env, "teacher", admin.id, teacherDeviceHash, deviceName, ctx);')
sub('const deviceState = await requestAccountDevice(env, "student", account.student_id, deviceTokenHash, deviceName);',
    'const deviceState = await requestAccountDevice(env, "student", account.student_id, deviceTokenHash, deviceName, ctx);')
sub('const deviceState = await requestAccountDevice(env, "parent", parent.id, await sha256(deviceToken), deviceName);',
    'const deviceState = await requestAccountDevice(env, "parent", parent.id, await sha256(deviceToken), deviceName, ctx);')

# ---------------------------------------------------------------- notifyAdmins: skip the actor
sub(
"""async function notifyAdmins(env, payload, perm, ctx){
  try{
    const rows=await env.DB.prepare(`SELECT id,role FROM admin_users WHERE COALESCE(is_active,1)=1`).all();
    const recipients=(rows.results||[]).filter(a=>!perm||hasPerm(a.role,perm)).map(a=>({type:'admin',id:Number(a.id)}));""",
"""async function notifyAdmins(env, payload, perm, ctx, excludeAdminId){
  try{
    const rows=await env.DB.prepare(`SELECT id,role FROM admin_users WHERE COALESCE(is_active,1)=1`).all();
    const skip=Number(excludeAdminId)||0;
    const recipients=(rows.results||[]).filter(a=>Number(a.id)!==skip&&(!perm||hasPerm(a.role,perm))).map(a=>({type:'admin',id:Number(a.id)}));""")

# ---------------------------------------------------------------- device decision
sub('"SELECT id, account_type, account_id, device_token_hash, previous_device_id FROM account_devices WHERE id=? AND status=\'pending\'"',
    '"SELECT id, account_type, account_id, device_token_hash, previous_device_id, device_name FROM account_devices WHERE id=? AND status=\'pending\'"')

sub(
"""        await env.DB.batch(decisions);
        return reply(request, env, {success:true,message:"تم اعتماد الجهاز الجديد وإلغاء اعتماد الجهاز السابق."});""",
"""        await env.DB.batch(decisions);
        try{
          const info=await deviceAccountInfo(env,device.account_type,device.account_id);
          await notifyUsers(env,info.recipients,{
            title:'تم اعتماد جهازك',
            body:`تم اعتماد جهاز «${clean(device.device_name,60)||'الجديد'}» وتقدر تدخل من عليه دلوقتي.`,
            type:'account',
            link:'dashboard',
            important:1,
            dedupe:`device:${deviceId}:approved`
          },ctx);
          await notifyAdmins(env,{
            title:'تم اعتماد طلب جهاز',
            body:`اعتمدت طلب جهاز ${info.label}${info.name?` «${info.name}»`:''}.`,
            type:'account',
            link:'devices',
            dedupe:`device:${deviceId}:approved:admin`
          },null,ctx,session.admin_id);
        }catch(error){ console.error('NOTIFY_DEVICE_APPROVED_FAILED',error?.message||error); }
        return reply(request, env, {success:true,message:"تم اعتماد الجهاز الجديد وإلغاء اعتماد الجهاز السابق."});""")

sub(
"""      ]);
      return reply(request, env, {success:true,message:"تم رفض الجهاز الجديد وإعادة تفعيل الجهاز السابق."});""",
"""      ]);
      try{
        const info=await deviceAccountInfo(env,device.account_type,device.account_id);
        await notifyUsers(env,info.recipients,{
          title:'تم رفض الجهاز الجديد',
          body:`جهاز «${clean(device.device_name,60)||'الجديد'}» لم يُعتمد، ورجّعنا تفعيل جهازك السابق.`,
          type:'account',
          link:'dashboard',
          dedupe:`device:${deviceId}:rejected`
        },ctx);
        await notifyAdmins(env,{
          title:'تم رفض طلب جهاز',
          body:`رفضت طلب جهاز ${info.label}${info.name?` «${info.name}»`:''}.`,
          type:'account',
          link:'devices',
          dedupe:`device:${deviceId}:rejected:admin`
        },null,ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_DEVICE_REJECTED_FAILED',error?.message||error); }
      return reply(request, env, {success:true,message:"تم رفض الجهاز الجديد وإعادة تفعيل الجهاز السابق."});""")

# ---------------------------------------------------------------- join request created
sub(
"""        for(const id of ids){
          const prior=await env.DB.prepare('SELECT id,status FROM student_teacher_requests WHERE student_id=? AND teacher_profile_id=?').bind(session.student_id,id).first();
          if(prior){
            if(prior.status==='pending'||prior.status==='approved')continue;
            await env.DB.prepare("UPDATE student_teacher_requests SET status='pending',requested_at=datetime('now'),reviewed_by=NULL,reviewed_at=NULL,review_note=NULL WHERE id=?").bind(prior.id).run();
          }else{
            await env.DB.prepare("INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES(?,?,'pending')").bind(session.student_id,id).run();
          }
        }
        return reply(request,env,{success:true,message:'تم إرسال طلبات الانضمام للمدرسين المختارين، وهي الآن بانتظار مراجعة الإدارة.'},201);""",
"""        const pendingIds=[];
        for(const id of ids){
          const prior=await env.DB.prepare('SELECT id,status FROM student_teacher_requests WHERE student_id=? AND teacher_profile_id=?').bind(session.student_id,id).first();
          if(prior){
            if(prior.status==='pending'||prior.status==='approved')continue;
            await env.DB.prepare("UPDATE student_teacher_requests SET status='pending',requested_at=datetime('now'),reviewed_by=NULL,reviewed_at=NULL,review_note=NULL WHERE id=?").bind(prior.id).run();
            pendingIds.push(Number(prior.id));
          }else{
            const inserted=await env.DB.prepare("INSERT INTO student_teacher_requests(student_id,teacher_profile_id,status) VALUES(?,?,'pending')").bind(session.student_id,id).run();
            if(Number(inserted.meta?.last_row_id||0)) pendingIds.push(Number(inserted.meta.last_row_id));
          }
        }
        // The admin is the one who reviews join requests, so he hears about each
        // new one the moment the student sends it.
        if(pendingIds.length){
          try{
            const studentRow=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(session.student_id).first();
            const teacherRows=await env.DB.prepare('SELECT display_name FROM academy_teacher_profiles WHERE id IN ('+validIds.map(()=>'?').join(',')+')').bind(...validIds).all();
            const teacherNames=(teacherRows.results||[]).map(row=>`«${clean(row.display_name,80)}»`).join(' و ');
            await notifyAdmins(env,{
              title:'طلب انضمام جديد لمدرس',
              body:`أرسل «${clean(studentRow?.name,80)||'طالب'}» طلب انضمام إلى ${teacherNames||'مدرس'}. افتح «طلبات الانضمام» لاعتماده أو رفضه.`,
              type:'account',
              link:'teacher-join-requests',
              important:1,
              dedupe:`joinreq:${pendingIds.slice(0,5).join('-')}:pending`
            },'roles',ctx);
          }catch(error){ console.error('NOTIFY_JOIN_REQUEST_FAILED',error?.message||error); }
        }
        return reply(request,env,{success:true,message:'تم إرسال طلبات الانضمام للمدرسين المختارين، وهي الآن بانتظار مراجعة الإدارة.'},201);""")

# ---------------------------------------------------------------- join request decided
sub(
"""      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.join_request.'+decision,entity_type:'student_teacher_request',entity_id:id,ip,user_agent:ua});
      return reply(request,env,{success:true,status:decision});""",
"""      await logAudit(env,{actor_type:'admin',actor_id:admin.id,actor_label:admin.username,action:'teacher.join_request.'+decision,entity_type:'student_teacher_request',entity_id:id,ip,user_agent:ua});
      try{
        const studentRow=await env.DB.prepare('SELECT name FROM students WHERE id=?').bind(requestRow.student_id).first();
        const teacherRow=await env.DB.prepare('SELECT display_name FROM academy_teacher_profiles WHERE id=?').bind(requestRow.teacher_profile_id).first();
        const teacherName=clean(teacherRow?.display_name,80)||'المدرس';
        const studentName=clean(studentRow?.name,80)||'طالب';
        if(decision==='approved'){
          await notifyStudentAndParents(env, requestRow.student_id, {
            title:'تمت الموافقة على انضمامك',
            body:`وافق «${teacherName}» على طلب انضمامك. تقدر تدخل صفحة المدرسين وتتابع محتواه من دلوقتي.`,
            type:'account',
            link:'teachers',
            important:1,
            dedupe:`joinreq:${id}:approved`
          },ctx);
        }else{
          await notifyStudentAndParents(env, requestRow.student_id, {
            title:'تم رفض طلب انضمامك',
            body:`طلب انضمامك إلى «${teacherName}» لم يُعتمد.${note?` ملاحظة الإدارة: ${note}`:''}`,
            type:'account',
            link:'teachers',
            dedupe:`joinreq:${id}:rejected`
          },ctx);
        }
        await notifyAdmins(env,{
          title: decision==='approved' ? 'تم اعتماد طلب انضمام' : 'تم رفض طلب انضمام',
          body: `${decision==='approved'?'اعتمدت':'رفضت'} انضمام «${studentName}» إلى «${teacherName}».`,
          type:'account',
          link:'teacher-join-requests',
          dedupe:`joinreq:${id}:${decision}:admin`
        },'roles',ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_JOIN_DECISION_FAILED',error?.message||error); }
      return reply(request,env,{success:true,status:decision});""")

# ---------------------------------------------------------------- student account approval
sub(
"""      await logAudit(env, { actor_type:'admin', actor_id:session.admin_id, actor_label:approvalActor.display_name||approvalActor.username, action: decision==='approved' ? 'student.account.approved' : 'student.account.rejected', entity_type:'student', entity_id:id, details_json:{ name:before.name, phone:before.phone, grade:before.grade, previous:before.approval_status, decision } });
      return reply(request,env,{success:true,status:decision});""",
"""      await logAudit(env, { actor_type:'admin', actor_id:session.admin_id, actor_label:approvalActor.display_name||approvalActor.username, action: decision==='approved' ? 'student.account.approved' : 'student.account.rejected', entity_type:'student', entity_id:id, details_json:{ name:before.name, phone:before.phone, grade:before.grade, previous:before.approval_status, decision } });
      try{
        const studentName=clean(before.name,80)||'الطالب';
        const studentGrade=clean(before.grade,40);
        if(decision==='approved'){
          await notifyStudentAndParents(env, id, {
            title:'تم تفعيل حسابك',
            body:`تمت الموافقة على تسجيلك${studentGrade?` في صف ${studentGrade}`:''}. تقدر تدخل المنصة وتشوف الدروس دلوقتي.`,
            type:'account',
            link:'dashboard',
            important:1,
            dedupe:`student:${id}:approval:approved`
          },ctx);
        }else{
          await notifyStudentAndParents(env, id, {
            title:'طلب تسجيلك لم يُعتمد',
            body:`طلب تسجيلك${studentGrade?` في صف ${studentGrade}`:''} لم يُعتمد. كلّم الإدارة لو محتاج تعرف السبب.`,
            type:'account',
            link:'dashboard',
            dedupe:`student:${id}:approval:rejected`
          },ctx);
        }
        await notifyAdmins(env,{
          title: decision==='approved' ? 'تم اعتماد طلب تسجيل' : 'تم رفض طلب تسجيل',
          body: `${decision==='approved'?'اعتمدت':'رفضت'} تسجيل الطالب «${studentName}»${studentGrade?` في صف ${studentGrade}`:''}.`,
          type:'account',
          link:'pending-accounts',
          dedupe:`student:${id}:approval:${decision}:admin`
        },'students',ctx,session.admin_id);
      }catch(error){ console.error('NOTIFY_STUDENT_APPROVAL_FAILED',error?.message||error); }
      return reply(request,env,{success:true,status:decision});""")

io.open(p, 'w', encoding='utf-8').write(s)
print('worker.js patched, %d bytes' % len(s))
