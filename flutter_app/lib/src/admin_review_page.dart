import 'package:flutter/material.dart';
import 'api_client.dart';

class AdminReviewPage extends StatefulWidget {
  const AdminReviewPage({super.key,required this.token});
  final String token;
  @override State<AdminReviewPage> createState()=>_AdminReviewPageState();
}
class _AdminReviewPageState extends State<AdminReviewPage>{
  final _api=ApiClient();int _tab=0;bool _loading=true,_busy=false;String? _error;List<dynamic> _rows=[];
  String get _endpoint=>_tab==0?'/api/admin/platform/teacher-applications?status=pending':'/api/admin/platform/teacher-content/submissions?status=pending';
  String get _listKey=>_tab==0?'applications':'submissions';
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState(()=>_loading=true);
    try{final d=await _api.get(_endpoint,token:widget.token);if(mounted)setState(()=>_rows=d[_listKey] is List?d[_listKey] as List:[]);}
    catch(e){if(mounted)setState(()=>_error=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  Future<void> _review(dynamic row,String decision)async{
    final isTeacher=_tab==0;
    final id=row['id'].toString();
    final noteController=TextEditingController();
    final note=await showDialog<String>(context:context,builder:(c)=>AlertDialog(
      title:Text(decision=='approved'?'تأكيد الموافقة':'تأكيد الرفض'),
      content:TextField(controller:noteController,maxLines:3,decoration:const InputDecoration(labelText:'ملاحظة للإدارة / سبب القرار')),
      actions:[
        TextButton(onPressed:()=>Navigator.pop(c,null),child:const Text('إلغاء')),
        FilledButton(onPressed:()=>Navigator.pop(c,noteController.text.trim()),child:const Text('تأكيد')),
      ],
    ));
    if(note==null)return;
    if(decision=='rejected'&&isTeacher&&note.isEmpty){
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content:Text('اكتب سبب رفض طلب المدرس.')));return;
    }
    setState(()=>_busy=true);
    try{
      final path=isTeacher?'/api/admin/platform/teacher-applications/'+id+'/review':'/api/admin/platform/teacher-content/submissions/'+id+'/review';
      final body=<String,dynamic>{'decision':decision,'note':note};
      if(!isTeacher&&decision=='approved'){
        body['price']=int.tryParse((row['price']??0).toString())??0;
        body['is_free']=row['is_free']??0;
      }
      await _api.post(path,body,token:widget.token);
      if(mounted)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(decision=='approved'?'تمت الموافقة بنجاح.':'تم الرفض.')));
      await _load();
    }catch(e){if(mounted)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(e.toString().replaceFirst('Exception: ',''))));}
    finally{if(mounted)setState(()=>_busy=false);}
  }
  @override void dispose(){_api.close();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:const Text('مراجعات الإدارة'),actions:[IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh))]),
    body:Column(children:[
      Padding(padding:const EdgeInsets.all(12),child:SegmentedButton<int>(
        segments:const [ButtonSegment(value:0,label:Text('طلبات المدرسين')),ButtonSegment(value:1,label:Text('محتوى المدرسين'))],
        selected:{_tab},onSelectionChanged:(s){setState(()=>_tab=s.first);_load();},
      )),
      if(_loading)const LinearProgressIndicator(),
      if(_error!=null)Padding(padding:const EdgeInsets.all(16),child:Text(_error!,textAlign:TextAlign.center)),
      Expanded(child:_rows.isEmpty&&!_loading?const Center(child:Text('لا توجد طلبات معلقة.')):ListView(padding:const EdgeInsets.all(12),children:[
        for(final row in _rows)Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text(_tab==0?(row['display_name']??'طلب مدرس').toString():(row['title']??'محتوى تعليمي').toString(),
            style:const TextStyle(fontSize:17,fontWeight:FontWeight.bold)),
          Text(_tab==0?'اسم الدخول: '+(row['username']??'').toString()+' • الهاتف: '+(row['phone']??'—').toString():
            (row['teacher_name']??'').toString()+' • '+(row['subject_name']??'').toString()+' • '+(row['grade']??'').toString()),
          if(_tab==0&&row['assignments'] is List)Text('الإسنادات: '+(row['assignments'] as List).map((x)=>(x['grade']??'').toString()+' / '+(x['subject']??'').toString()).join('، ')),
          if(_tab==1)Text('النوع: '+(row['content_type']??'').toString()+' • السعر: '+(row['price']??0).toString()+' جنيه'),
          if(_tab==0&&row['email']!=null)Text('البريد: '+row['email'].toString()),
          const SizedBox(height:10),
          Wrap(spacing:8,children:[
            FilledButton(onPressed:_busy?null:()=>_review(row,'approved'),child:const Text('موافقة')),
            OutlinedButton(onPressed:_busy?null:()=>_review(row,'rejected'),child:const Text('رفض')),
          ]),
        ]))),
      ])),
    ]),
  );
}
