import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'api_client.dart';
import 'data_module_page.dart';
import 'student_exams_page.dart';
import 'parent_children_page.dart';
import 'teacher_content_page.dart';
import 'admin_review_page.dart';
class DashboardPage extends StatefulWidget {
  const DashboardPage({super.key,required this.role,required this.token});
  final String role,token;
  @override State<DashboardPage> createState()=>_DashboardPageState();
}
class _DashboardPageState extends State<DashboardPage>{
  final _api=ApiClient();final _storage=const FlutterSecureStorage();
  bool _loading=true;String _message='جارٍ تحميل بيانات الحساب...';Map<String,dynamic> _data={};
  String get _profilePath=>switch(widget.role){'student'=>'/api/student/me','parent'=>'/api/parent/me','teacher'=>'/api/admin/platform/teacher-portal/me',_=>'/api/admin/platform/me'};
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState(()=>_loading=true);
    try{final d=await _api.get(_profilePath,token:widget.token);if(mounted)setState((){_data=d;_message='تم التحقق من الجلسة وتحميل بيانات الحساب';});}
    catch(e){if(mounted)setState(()=>_message=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  String get _roleName=>switch(widget.role){'student'=>'الطالب','parent'=>'ولي الأمر','teacher'=>'المدرس',_=>'الإدارة'};
  String get _displayName{final u=_data['student']??_data['parent']??_data['teacher']??_data['admin']??_data['user'];if(u is Map)return(u['name']??u['display_name']??u['username']??'').toString();return'';}
  @override void dispose(){_api.close();super.dispose();}
  Future<void> _logout()async{
    final path=widget.role=='student'?'/api/students/logout':widget.role=='parent'?'/api/parent/logout':'/api/admin/logout';
    try{await _api.post(path,{},token:widget.token);}catch(_){}
    await _storage.delete(key:'zm_'+widget.role+'_token');await _storage.delete(key:'zm_active_role');
    if(mounted)Navigator.of(context).popUntil((r)=>r.isFirst);
  }
  Widget _item(IconData icon,String title,String subtitle,String path,String key)=>Card(child:ListTile(
    leading:Icon(icon,color:const Color(0xFFD9A441)),title:Text(title),subtitle:Text(subtitle),trailing:const Icon(Icons.arrow_back_ios_new,size:16),
    onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>DataModulePage(title:title,path:path,listKey:key,token:widget.token)))));
  @override Widget build(BuildContext context){
    const gold=Color(0xFFD9A441);
    return Scaffold(appBar:AppBar(title:Text('بوابة '+_roleName),actions:[
      IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh)),IconButton(onPressed:_logout,icon:const Icon(Icons.logout))
    ]),body:ListView(padding:const EdgeInsets.all(20),children:[
      Card(child:Padding(padding:const EdgeInsets.all(18),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        const Icon(Icons.verified_user_outlined,color:gold,size:32),const SizedBox(height:10),
        Text(_displayName.isEmpty?'تم تسجيل الدخول':'مرحبًا، '+_displayName,style:const TextStyle(fontSize:21,fontWeight:FontWeight.bold)),
        Text(_message),if(_loading)const LinearProgressIndicator(),
      ]))),
      if(widget.role=='student')...[
        _item(Icons.notifications_none,'الإشعارات','إشعارات الأكاديمية','/api/student/platform/notifications','notifications'),
        Card(child:ListTile(leading:const Icon(Icons.quiz_outlined,color:gold),title:const Text('الامتحانات'),
          subtitle:const Text('بدء الاختبارات وحفظ الإجابات وتسليمها'),trailing:const Icon(Icons.arrow_back_ios_new,size:16),
          onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>StudentExamsPage(token:widget.token))))),
        _item(Icons.menu_book_outlined,'المحتوى التعليمي','المذكرات والمواد المرتبطة بصفك','/api/materials','materials'),
        _item(Icons.receipt_long_outlined,'طلباتي ومشترياتي','طلبات المحتوى والمدفوعات','/api/student/purchases','purchases'),
      ]else if(widget.role=='parent')...[
        Card(child:ListTile(leading:const Icon(Icons.child_care,color:gold),title:const Text('الأبناء'),
          subtitle:const Text('الحضور والاختبارات والمشتريات'),trailing:const Icon(Icons.arrow_back_ios_new,size:16),
          onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>ParentChildrenPage(token:widget.token))))),
        _item(Icons.notifications_none,'الإشعارات','إشعارات ولي الأمر','/api/parent/notifications','notifications'),
      ]else if(widget.role=='teacher')...[
        _item(Icons.class_outlined,'المواد والفصول','المواد والصفوف المسندة إليك','/api/admin/platform/teacher-portal/subjects','subjects'),
        Card(child:ListTile(leading:const Icon(Icons.upload_file,color:gold),title:const Text('المحتوى التعليمي'),subtitle:const Text('إرسال محتوى ومتابعة موافقة الإدارة'),trailing:const Icon(Icons.arrow_back_ios_new,size:16),onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>TeacherContentPage(token:widget.token))))),
      ]else...[
        _item(Icons.dashboard_outlined,'لوحة التحكم','ملخص مؤشرات الأكاديمية','/api/admin/platform/dashboard','stats'),
        _item(Icons.people_outline,'أولياء الأمور','حسابات أولياء الأمور','/api/admin/platform/parents','parents'),
        Card(child:ListTile(leading:const Icon(Icons.fact_check_outlined,color:gold),title:const Text('مراجعة الطلبات'),subtitle:const Text('طلبات المدرسين ومحتواهم'),trailing:const Icon(Icons.arrow_back_ios_new,size:16),onTap:()=>Navigator.of(context).push(MaterialPageRoute(builder:(_)=>AdminReviewPage(token:widget.token))))),
      ],
      const SizedBox(height:18),const Text('البيانات من خادم الأكاديمية الحالي، والعمليات الحساسة تظل خاضعة لصلاحيات الخادم.',textAlign:TextAlign.center,style:TextStyle(color:Colors.white60)),
    ]));
  }
}
