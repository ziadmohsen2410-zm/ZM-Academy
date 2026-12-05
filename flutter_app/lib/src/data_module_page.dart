import 'package:flutter/material.dart';
import 'api_client.dart';
class DataModulePage extends StatefulWidget {
  const DataModulePage({super.key,required this.title,required this.path,required this.listKey,required this.token});
  final String title,path,listKey,token;
  @override State<DataModulePage> createState()=>_DataModulePageState();
}
class _DataModulePageState extends State<DataModulePage>{
  final _api=ApiClient();bool _loading=true;String? _error;List<dynamic> _items=[];Map<String,dynamic> _summary={};
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState((){_loading=true;_error=null;});
    try{
      final d=await _api.get(widget.path,token:widget.token);final v=d[widget.listKey];
      final list=v is List?v:_firstList(d);final summary=v is Map?Map<String,dynamic>.from(v):<String,dynamic>{};
      if(mounted)setState((){_items=list;_summary=summary;});
    }catch(e){if(mounted)setState(()=>_error=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  List<dynamic> _firstList(Map<String,dynamic>d){for(final e in d.entries){if(e.value is List)return e.value as List;}return[];}
  String _label(dynamic x){if(x is! Map)return x.toString();for(final k in ['title','name','display_name','subject','message','body','exam_title']){final v=x[k];if(v!=null&&v.toString().trim().isNotEmpty)return v.toString();}return 'عنصر من الأكاديمية';}
  String _subtitle(dynamic x){if(x is! Map)return'';final p=<String>[];for(final k in ['description','grade','status','created_at','starts_at','duration_minutes','price']){final v=x[k];if(v!=null&&v.toString().isNotEmpty)p.add(v.toString()+(k=='price'?' جنيه':k=='duration_minutes'?' دقيقة':''));}return p.join(' • ');}
  Future<void> _markRead(dynamic item)async{
    if(item is! Map||item['id']==null)return;
    final id=item['id'].toString();
    final path=widget.path.startsWith('/api/parent/')?'/api/parent/notifications/'+id+'/read':'/api/student/platform/notifications/'+id+'/read';
    try{await _api.post(path,{},token:widget.token);await _load();}
    catch(e){if(mounted)ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(e.toString().replaceFirst('Exception: ',''))));}
  }
  @override void dispose(){_api.close();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:Text(widget.title),actions:[IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh))]),
    body:_loading?const Center(child:CircularProgressIndicator()):_error!=null?Center(child:Padding(padding:const EdgeInsets.all(24),child:Column(mainAxisSize:MainAxisSize.min,children:[
      Text(_error!,textAlign:TextAlign.center),const SizedBox(height:12),FilledButton(onPressed:_load,child:const Text('إعادة المحاولة'))
    ]))):_items.isEmpty&&_summary.isEmpty?Center(child:Text('لا توجد بيانات متاحة في قسم '+widget.title+' حاليًا.')):
    ListView(padding:const EdgeInsets.all(16),children:[
      if(_summary.isNotEmpty)Card(child:Padding(padding:const EdgeInsets.all(16),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:
        _summary.entries.map((e)=>Padding(padding:const EdgeInsets.symmetric(vertical:4),child:Text(e.key+': '+e.value.toString())).toList()))),
      ..._items.map((item)=>Card(child:ListTile(
        leading:const Icon(Icons.article_outlined,color:Color(0xFFD9A441)),
        title:Text(_label(item)),subtitle:Text(_subtitle(item)),
        trailing:widget.path.contains('notifications')&&item is Map&&item['is_read']!=1?TextButton(onPressed:()=>_markRead(item),child:const Text('تحديد كمقروء')):null,
        onTap:widget.path.contains('notifications')?()=>_markRead(item):null,
      ))),
    ]));
}
