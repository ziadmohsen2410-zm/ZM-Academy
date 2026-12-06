import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

const apiBase = String.fromEnvironment('ZM_API_BASE_URL', defaultValue: 'https://zm-academy-api.ziadmohsen4567.workers.dev');
const gold = Color(0xFFD9A441);
void main() => runApp(const UsersPortal());
class UsersPortal extends StatelessWidget { const UsersPortal({super.key}); @override Widget build(BuildContext context) => MaterialApp(debugShowCheckedModeBanner:false, title:'ZM Academy | بوابة المستخدمين', theme:ThemeData(useMaterial3:true,brightness:Brightness.dark,colorScheme:ColorScheme.fromSeed(seedColor:gold,brightness:Brightness.dark),scaffoldBackgroundColor:const Color(0xFF101010),appBarTheme:const AppBarTheme(backgroundColor:Color(0xFF171717),foregroundColor:Colors.white),cardTheme:CardThemeData(color:const Color(0xFF1B1B1B),shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(18),side:BorderSide(color:gold.withValues(alpha:.25))))), home:const UserHome()); }
class UserHome extends StatelessWidget {
 const UserHome({super.key});
 @override Widget build(BuildContext context)=>Scaffold(body:SafeArea(child:Center(child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:680),child:ListView(padding:const EdgeInsets.all(24),children:[
 const SizedBox(height:32),const Icon(Icons.school_rounded,color:gold,size:66),const SizedBox(height:12),
 const Text('ZM ACADEMY',textAlign:TextAlign.center,style:TextStyle(color:gold,fontWeight:FontWeight.w900,fontSize:30,letterSpacing:2)),
 const Text('بوابة الطلاب وأولياء الأمور والمدرسين',textAlign:TextAlign.center,style:TextStyle(fontSize:18)),
 const SizedBox(height:30),for(final r in const [('student','بوابة الطالب','الامتحانات والمحتوى والإشعارات',Icons.school_outlined),('parent','بوابة ولي الأمر','الأبناء والحضور والنتائج',Icons.family_restroom),('teacher','بوابة المدرس','المواد والطلاب والمحتوى التعليمي',Icons.cast_for_education)])
 Card(child:ListTile(contentPadding:const EdgeInsets.all(18),leading:Icon(r.$4,color:gold,size:30),title:Text(r.$2,style:const TextStyle(fontWeight:FontWeight.bold)),subtitle:Text(r.$3),trailing:const Icon(Icons.arrow_back_ios_new,color:gold),onTap:()=>Navigator.push(context,MaterialPageRoute(builder:(_)=>UserLogin(role:r.$1,title:r.$2))))),
 const SizedBox(height:20),const Text('نسخة Flutter Web مستقلة — متصلة بخدمات الأكاديمية',textAlign:TextAlign.center,style:TextStyle(color:Colors.white54))
 ])))));}
}
class UserLogin extends StatefulWidget { const UserLogin({super.key,required this.role,required this.title}); final String role,title; @override State<UserLogin> createState()=>_UserLoginState(); }
class _UserLoginState extends State<UserLogin>{
 final user=TextEditingController(),pass=TextEditingController(); bool busy=false,hide=true; String? error;
 Future<void> signIn() async {
 if(user.text.trim().isEmpty||pass.text.isEmpty){setState(()=>error='اكتب اسم المستخدم وكلمة المرور.');return;}
 setState(() { busy=true; error=null; });
 try{
 final endpoint=widget.role=='student'?'/api/students/login':widget.role=='parent'?'/api/parent/login':'/api/admin/login';
 final res=await http.post(Uri.parse(apiBase+endpoint),headers:{'content-type':'application/json'},body:jsonEncode({'username':user.text.trim(),'password':pass.text})).timeout(const Duration(seconds:25));
 final data=jsonDecode(res.body); if(res.statusCode<200||res.statusCode>=300||data['success']==false)throw Exception(data['error']??'تعذر تسجيل الدخول.');
 final token=data['token']; if(token is! String||token.isEmpty)throw Exception('الخادم لم يرجع جلسة صالحة.');
 final p=await SharedPreferences.getInstance();await p.setString('token',token);await p.setString('role',widget.role);
 if(!mounted)return; Navigator.pushReplacement(context,MaterialPageRoute(builder:(_)=>UserDashboard(role:widget.role,token:token)));
 }catch(e){setState(()=>error=e.toString().replaceFirst('Exception: ',''));}finally{if(mounted)setState(()=>busy=false);}
 }
 @override void dispose(){user.dispose();pass.dispose();super.dispose();}
 @override Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:Text(widget.title)),body:Center(child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:460),child:ListView(shrinkWrap:true,padding:const EdgeInsets.all(24),children:[
 const Icon(Icons.lock_outline,color:gold,size:54),const SizedBox(height:18),Text(widget.title,textAlign:TextAlign.center,style:const TextStyle(fontSize:24,fontWeight:FontWeight.bold)),
 const SizedBox(height:24),TextField(controller:user,decoration:const InputDecoration(labelText:'اسم المستخدم',prefixIcon:Icon(Icons.person_outline))),const SizedBox(height:14),
 TextField(controller:pass,obscureText:hide,onSubmitted:(_)=>signIn(),decoration:InputDecoration(labelText:'كلمة المرور',prefixIcon:const Icon(Icons.lock_outline),suffixIcon:IconButton(onPressed:()=>setState(()=>hide=!hide),icon:Icon(hide?Icons.visibility:Icons.visibility_off)))),
 if(error!=null)Padding(padding:const EdgeInsets.only(top:14),child:Text(error!,style:const TextStyle(color:Colors.redAccent))),
 const SizedBox(height:20),FilledButton(onPressed:busy?null:signIn,style:FilledButton.styleFrom(backgroundColor:gold,foregroundColor:Colors.black,padding:const EdgeInsets.all(16)),child:busy?const CircularProgressIndicator():const Text('تسجيل الدخول'))
 ])))));
 }
}
class UserDashboard extends StatefulWidget { const UserDashboard({super.key,required this.role,required this.token}); final String role,token; @override State<UserDashboard> createState()=>_UserDashboardState(); }
class _UserDashboardState extends State<UserDashboard>{
 bool loading=true; String? error; Map<String,dynamic> data={};
 String get roleName=>roleLabel(widget.role);
 String get roleLabelValue=>roleName;
 String get profile=>widget.role=='student'?'/api/student/me':widget.role=='parent'?'/api/parent/me':'/api/admin/platform/teacher-portal/me';
 List<(String,String,String)> get modules=>widget.role=='student'?[
 ('الإشعارات','/api/student/platform/notifications','notifications'),('الامتحانات','/api/student/platform/exams','exams'),('المحتوى التعليمي','/api/materials','materials'),('طلباتي ومشترياتي','/api/student/purchases','purchases')
 ]:widget.role=='parent'?[
 ('بيانات الأبناء','/api/parent/me','children'),('الإشعارات','/api/parent/notifications','notifications')
 ]:[
 ('المواد والفصول','/api/admin/platform/teacher-portal/subjects','subjects'),('طلاب فصولي','/api/admin/platform/teacher-portal/roster','students'),('إسناداتي','/api/admin/platform/teacher-portal/assignments','assignments'),('المحتوى المرسل','/api/admin/platform/teacher-portal/content','submissions')
 ];
 @override void initState(){super.initState();load();}
 Future<void> load()async{setState(() { loading=true; error=null; });try{final r=await http.get(Uri.parse(apiBase+profile),headers:{'Authorization':'Bearer '+widget.token}).timeout(const Duration(seconds:25));final d=jsonDecode(r.body);if(r.statusCode<200||r.statusCode>=300||d['success']==false)throw Exception(d['error']??'تعذر تحميل الحساب');setState(()=>data=Map<String,dynamic>.from(d));}catch(e){setState(()=>error=e.toString().replaceFirst('Exception: ',''));}finally{setState(()=>loading=false);}}
 Future<void> openModule((String,String,String) m)async{Navigator.push(context,MaterialPageRoute(builder:(_)=>ModuleView(title:m.$1,path:m.$2,keyName:m.$3,token:widget.token)));}
 Future<void> logout()async{final p=await SharedPreferences.getInstance();await p.remove('token');await p.remove('role');if(mounted)Navigator.pushAndRemoveUntil(context,MaterialPageRoute(builder:(_)=>const UserHome()),(_)=>false);}
 @override Widget build(BuildContext context){final u=data['student']??data['parent']??data['teacher']??data['user'];final name=u is Map?(u['name']??u['display_name']??u['username']??'').toString():'';return Scaffold(appBar:AppBar(title:Text('بوابة $roleName'),actions:[IconButton(onPressed:load,icon:const Icon(Icons.refresh)),IconButton(onPressed:logout,icon:const Icon(Icons.logout))]),body:ListView(padding:const EdgeInsets.all(18),children:[
 Card(child:Padding(padding:const EdgeInsets.all(18),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[const Icon(Icons.verified_user_outlined,color:gold,size:34),Text(name.isEmpty?'مرحبًا بك':'مرحبًا، $name',style:const TextStyle(fontSize:21,fontWeight:FontWeight.bold)),Text(loading?'جارٍ تحميل بيانات الحساب':error??'تم الاتصال بخادم الأكاديمية'),if(loading)const LinearProgressIndicator()] ))),
 const Padding(padding:EdgeInsets.symmetric(vertical:14),child:Text('خدمات البوابة',style:TextStyle(fontSize:20,color:gold,fontWeight:FontWeight.bold))),
 for(final m in modules)Card(child:ListTile(title:Text(m.$1),subtitle:Text('عرض بيانات '+m.$1),leading:const Icon(Icons.grid_view,color:gold),trailing:const Icon(Icons.arrow_back_ios_new),onTap:()=>openModule(m))),
 if(error!=null)Text(error!,style:const TextStyle(color:Colors.redAccent))
 ]));}
}
String roleLabel(String r)=>r=='student'?'الطالب':r=='parent'?'ولي الأمر':'المدرس';
class ModuleView extends StatefulWidget{const ModuleView({super.key,required this.title,required this.path,required this.keyName,required this.token});final String title,path,keyName,token;@override State<ModuleView> createState()=>_ModuleViewState();}
class _ModuleViewState extends State<ModuleView>{bool loading=true;String? error;dynamic result;@override void initState(){super.initState();load();}Future<void> load()async{try{final r=await http.get(Uri.parse(apiBase+widget.path),headers:{'Authorization':'Bearer '+widget.token}).timeout(const Duration(seconds:25));final d=jsonDecode(r.body);if(r.statusCode<200||r.statusCode>=300||d['success']==false)throw Exception(d['error']??'تعذر تحميل البيانات');setState(()=>result=d[widget.keyName]??d);}catch(e){setState(()=>error=e.toString().replaceFirst('Exception: ',''));}finally{setState(()=>loading=false);}}@override Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:Text(widget.title),actions:[IconButton(onPressed:load,icon:const Icon(Icons.refresh))]),body:loading?const Center(child:CircularProgressIndicator()):error!=null?Center(child:Padding(padding:const EdgeInsets.all(20),child:Text(error!,textAlign:TextAlign.center))):ListView(padding:const EdgeInsets.all(16),children:[if(result is List)for(final item in result as List)Card(child:Padding(padding:const EdgeInsets.all(14),child:Text(const JsonEncoder.withIndent('  ').convert(item),textDirection:TextDirection.ltr))) else Card(child:Padding(padding:const EdgeInsets.all(16),child:Text(const JsonEncoder.withIndent('  ').convert(result),textDirection:TextDirection.ltr))) ]));}
