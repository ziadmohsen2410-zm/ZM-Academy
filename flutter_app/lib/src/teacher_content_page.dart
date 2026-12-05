import 'dart:convert';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'api_client.dart';

class TeacherContentPage extends StatefulWidget {
  const TeacherContentPage({super.key,required this.token});
  final String token;
  @override State<TeacherContentPage> createState()=>_TeacherContentPageState();
}
class _TeacherContentPageState extends State<TeacherContentPage>{
  final _api=ApiClient();final _title=TextEditingController();final _url=TextEditingController();final _price=TextEditingController(text:'10');
  List<dynamic> _subjects=[],_submissions=[];String? _subjectId;String _type='link';PlatformFile? _pickedFile;bool _free=false,_loading=true,_sending=false;String? _message;
  @override void initState(){super.initState();_load();}
  Future<void> _load()async{
    setState(()=>_loading=true);
    try{
      final results=await Future.wait([
        _api.get('/api/admin/platform/teacher-portal/subjects',token:widget.token),
        _api.get('/api/admin/platform/teacher-portal/content',token:widget.token),
      ]);
      if(!mounted)return;
      setState((){
        _subjects=results[0]['subjects'] is List?results[0]['subjects'] as List:[];
        _submissions=results[1]['submissions'] is List?results[1]['submissions'] as List:[];
        if(_subjectId==null&&_subjects.isNotEmpty)_subjectId=_subjects.first['id'].toString();
      });
    }catch(e){if(mounted)setState(()=>_message=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_loading=false);}
  }
  dynamic get _selectedSubject{
    for(final s in _subjects){if(s['id'].toString()==_subjectId)return s;}return null;
  }
  Future<void> _pickFile() async {
    final result = await FilePicker.platform.pickFiles(
      type: _type == 'pdf' ? FileType.custom : FileType.image,
      allowedExtensions: _type == 'pdf' ? ['pdf'] : null,
      withData: true,
    );
    if (result == null || result.files.isEmpty) return;
    final file = result.files.single;
    if (file.size < 1 || file.size > 50 * 1024 * 1024 || file.bytes == null) {
      setState(() => _message = 'تعذر قراءة الملف أو أن حجمه أكبر من 50 ميجابايت.');
      return;
    }
    setState(() { _pickedFile = file; _message = null; });
  }

  Future<void> _submit()async{
    final subject=_selectedSubject;
    if(subject==null){setState(()=>_message='لا توجد مادة مسندة لحسابك.');return;}
    if(_title.text.trim().isEmpty){setState(()=>_message='اكتب عنوان المحتوى.');return;}
    final isFile = _type == 'pdf' || _type == 'image';
    if (isFile && _pickedFile?.bytes == null) { setState(()=>_message='اختر الملف المطلوب أولًا.'); return; }
    if (!isFile && _url.text.trim().isEmpty) { setState(()=>_message='أدخل رابط المحتوى.'); return; }
    final price=_free?0:(int.tryParse(_price.text.trim())??-1);
    if(price<0||price>1000000||(!_free&&price<1)){setState(()=>_message='أدخل سعرًا صحيحًا أو اختر مجاني.');return;}
    if (!isFile) {
      final parsedUrl=Uri.tryParse(_url.text.trim());
      if(parsedUrl==null||!parsedUrl.isAbsolute||parsedUrl.scheme!='https'){setState(()=>_message='الرابط يجب أن يبدأ بـ https://');return;}
    }
    setState(()=>_sending=true);
    try{
      final req=http.MultipartRequest('POST',Uri.parse(ApiClient.baseUrl+'/api/admin/platform/teacher-portal/content'));
      req.headers['Authorization']='Bearer '+widget.token;
      req.fields.addAll({
        'subject_id':subject['id'].toString(),'grade':subject['grade'].toString(),
        'title':_title.text.trim(),'content_type':_type,
        'external_url':isFile ? '' : _url.text.trim(),
        'price':price.toString(),'is_free':_free?'1':'0',
      });
      if (isFile) {
        req.files.add(http.MultipartFile.fromBytes('file', _pickedFile!.bytes!, filename: _pickedFile!.name));
      }
      final streamed=await req.send().timeout(const Duration(seconds:60));
      final response=await http.Response.fromStream(streamed);
      final data=jsonDecode(response.body);
      if(response.statusCode<200||response.statusCode>=300||data['success']!=true)throw Exception(data['error']??'تعذر إرسال المحتوى.');
      _title.clear();_url.clear();
      if (mounted) setState(() => _pickedFile = null);
      if(mounted)setState(()=>_message='تم إرسال المحتوى إلى الإدارة للمراجعة، ولن يظهر للطلاب قبل الموافقة.');
      await _load();
    }catch(e){if(mounted)setState(()=>_message=e.toString().replaceFirst('Exception: ',''));}
    finally{if(mounted)setState(()=>_sending=false);}
  }
  @override void dispose(){_title.dispose();_url.dispose();_price.dispose();_api.close();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(
    appBar:AppBar(title:const Text('محتوى المدرس'),actions:[IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh))]),
    body:_loading?const Center(child:CircularProgressIndicator()):ListView(padding:const EdgeInsets.all(16),children:[
      Card(child:Padding(padding:const EdgeInsets.all(16),child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        const Text('إرسال محتوى جديد',style:TextStyle(fontSize:18,fontWeight:FontWeight.bold)),
        const SizedBox(height:12),
        if(_subjects.isEmpty)const Text('لا توجد مواد مسندة إلى حسابك حتى الآن.')
        else DropdownButtonFormField<String>(value:_subjectId,decoration:const InputDecoration(labelText:'المادة والصف'),
          items:_subjects.map((s)=>DropdownMenuItem<String>(value:s['id'].toString(),child:Text(s['name'].toString()+' • '+s['grade'].toString()))).toList(),
          onChanged:(v)=>setState(()=>_subjectId=v)),
        const SizedBox(height:10),
        TextField(controller:_title,decoration:const InputDecoration(labelText:'عنوان المحتوى',border:OutlineInputBorder())),
        const SizedBox(height:10),
        DropdownButtonFormField<String>(value:_type,decoration:const InputDecoration(labelText:'نوع المحتوى'),
          items:const [
            DropdownMenuItem(value:'pdf',child:Text('ملف PDF')),
            DropdownMenuItem(value:'image',child:Text('صورة تعليمية')),
            DropdownMenuItem(value:'video',child:Text('فيديو برابط')),
            DropdownMenuItem(value:'link',child:Text('رابط تعليمي')),
          ],
          onChanged:(v)=>setState(()=>{_type=v??'link',_pickedFile=null,_url.clear()})),
        const SizedBox(height:10),
        if (_type == 'pdf' || _type == 'image')
          OutlinedButton.icon(
            onPressed: _sending ? null : _pickFile,
            icon: const Icon(Icons.attach_file),
            label: Text(_pickedFile?.name ?? (_type == 'pdf' ? 'اختيار ملف PDF (حتى 50 MB)' : 'اختيار صورة (حتى 50 MB)')),
          )
        else
          TextField(controller:_url,keyboardType:TextInputType.url,decoration:const InputDecoration(labelText:'الرابط الآمن HTTPS',border:OutlineInputBorder())),
        CheckboxListTile(value:_free,onChanged:(v)=>setState(()=>_free=v??false),title:const Text('محتوى مجاني'),contentPadding:EdgeInsets.zero),
        if(!_free)TextField(controller:_price,keyboardType:TextInputType.number,decoration:const InputDecoration(labelText:'السعر بالجنيه',border:OutlineInputBorder())),
        const SizedBox(height:10),
        FilledButton(onPressed:_sending||_subjects.isEmpty?null:_submit,child:_sending?const CircularProgressIndicator():const Text('إرسال للمراجعة')),
        if(_message!=null)Padding(padding:const EdgeInsets.only(top:10),child:Text(_message!,textAlign:TextAlign.center)),
      ]))),
      const Padding(padding:EdgeInsets.symmetric(vertical:12),child:Text('المحتوى المرسل',style:TextStyle(fontSize:18,fontWeight:FontWeight.bold))),
      if(_submissions.isEmpty)const Text('لم ترسل محتوى بعد.'),
      for(final item in _submissions)Card(child:ListTile(
        title:Text((item['title']??'محتوى').toString()),
        subtitle:Text((item['subject_name']??'').toString()+' • '+(item['status']??'').toString()+(item['review_note']==null?'':' • '+item['review_note'].toString())),
        leading:const Icon(Icons.article_outlined,color:Color(0xFFD9A441)),
      )),
    ]),
  );
}
