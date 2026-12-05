import 'package:flutter/material.dart';
import 'api_client.dart';

class ParentChildrenPage extends StatefulWidget {
  const ParentChildrenPage({super.key, required this.token});
  final String token;
  @override State<ParentChildrenPage> createState()=>_ParentChildrenPageState();
}
class _ParentChildrenPageState extends State<ParentChildrenPage>{
  final _api=ApiClient(); bool _loading=true; String? _error; List<dynamic> _children=[];
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState(()=>_loading=true);
    try{final d=await _api.get('/api/parent/children',token:widget.token);if(mounted)setState(()=>_children=d['children'] is List?d['children'] as List:[]);}
    catch(e){if(mounted)setState(()=>_error=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  @override void dispose(){_api.close();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:const Text('الأبناء'),actions:[IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh))]),
    body:_loading?const Center(child:CircularProgressIndicator()):_error!=null?Center(child:Text(_error!)):
      _children.isEmpty?const Center(child:Text('لا يوجد أبناء مرتبطون بالحساب حتى الآن.')):
      ListView(padding:const EdgeInsets.all(16),children:[
        for(final child in _children)Card(child:ListTile(
          leading:const Icon(Icons.school,color:Color(0xFFD9A441)),
          title:Text((child['name']??'طالب').toString()),
          subtitle:Text((child['grade']??'').toString()+' • حالة الربط: '+(child['status']??'').toString()),
          trailing:child['status']=='approved'?const Icon(Icons.chevron_left):const Icon(Icons.hourglass_empty),
          onTap:child['status']=='approved'?()=>Navigator.of(context).push(MaterialPageRoute(
            builder:(_)=>ParentChildOverviewPage(token:widget.token,studentId:child['id'].toString(),studentName:(child['name']??'الطالب').toString()))):null,
        )),
      ]),
  );
}

class ParentChildOverviewPage extends StatefulWidget {
  const ParentChildOverviewPage({super.key,required this.token,required this.studentId,required this.studentName});
  final String token,studentId,studentName;
  @override State<ParentChildOverviewPage> createState()=>_ParentChildOverviewPageState();
}
class _ParentChildOverviewPageState extends State<ParentChildOverviewPage>{
  final _api=ApiClient();bool _loading=true;String? _error;Map<String,dynamic> _data={};
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState(()=>_loading=true);
    try{final d=await _api.get('/api/parent/children/'+widget.studentId+'/overview',token:widget.token);if(mounted)setState(()=>_data=d);}
    catch(e){if(mounted)setState(()=>_error=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  List<dynamic> _list(String key)=>_data[key] is List?_data[key] as List:[];
  Widget _section(String title,List<dynamic> rows,String Function(dynamic) label,String Function(dynamic) detail){
    return Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      Text(title,style:const TextStyle(fontSize:17,fontWeight:FontWeight.bold)),
      const SizedBox(height:8),
      if(rows.isEmpty)const Text('لا توجد بيانات مسجلة.'),
      for(final row in rows.take(40))ListTile(contentPadding:EdgeInsets.zero,title:Text(label(row)),subtitle:Text(detail(row))),
    ])));
  }
  @override void dispose(){_api.close();super.dispose();}
  @override Widget build(BuildContext context){
    final s=_data['student'] is Map?Map<String,dynamic>.from(_data['student'] as Map):<String,dynamic>{};
    final stats=_data['stats'] is Map?Map<String,dynamic>.from(_data['stats'] as Map):<String,dynamic>{};
    return Scaffold(appBar:AppBar(title:Text(widget.studentName),actions:[IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh))]),
      body:_loading?const Center(child:CircularProgressIndicator()):_error!=null?Center(child:Padding(padding:const EdgeInsets.all(20),child:Text(_error!,textAlign:TextAlign.center))):
      ListView(padding:const EdgeInsets.all(16),children:[
        Card(child:Padding(padding:const EdgeInsets.all(16),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text((s['name']??widget.studentName).toString(),style:const TextStyle(fontSize:20,fontWeight:FontWeight.bold)),
          Text('اسم المستخدم: '+(s['username']??'—').toString()),
          Text('الصف: '+(s['grade']??'—').toString()),
          Text('الهاتف: '+(s['phone']??'—').toString()),
        ]))),
        Card(child:Padding(padding:const EdgeInsets.all(14),child:Wrap(spacing:18,runSpacing:12,children:[
          _stat('المواد',stats['subjects']),_stat('الحضور',_list('attendance').length),
          _stat('المشتريات المتاحة',stats['active_purchases']),_stat('الاختبارات',stats['exams']),
          _stat('اختبارات تم تصحيحها',stats['graded_exams']),_stat('أيام النشاط',stats['activity_days']),
        ]))),
        _section('الحضور',_list('attendance'),(x)=>(x['session_title']??'حصة').toString(),
          (x)=>(x['session_date']??'').toString()+' • '+(x['subject_name']??'').toString()+' • '+(x['status']??'').toString()),
        _section('نتائج الاختبارات',_list('attempts'),(x)=>(x['exam_title']??'اختبار').toString(),
          (x)=>(x['status']??'').toString()+' • '+(x['score']==null?'النتيجة غير متاحة':x['score'].toString()+' / '+(x['max_score']??'').toString())),
        _section('المشتريات والطلبات',_list('purchases'),(x)=>(x['title']??'محتوى تعليمي').toString(),
          (x)=>(x['subject_name']??'').toString()+' • '+(x['status']??'').toString()),
        _section('المواد',_list('subjects'),(x)=>(x['name']??'مادة').toString(),(x)=>(x['grade']??'').toString()),
      ]));
  }
  Widget _stat(String label,dynamic value)=>SizedBox(width:135,child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    Text(value?.toString()??'0',style:const TextStyle(fontSize:22,fontWeight:FontWeight.bold,color:Color(0xFFD9A441))),
    Text(label),
  ]));
}
