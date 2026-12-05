import 'package:flutter/material.dart';
import 'home_page.dart';
class ZMAcademyApp extends StatelessWidget {
 const ZMAcademyApp({super.key});
 @override Widget build(BuildContext context) => MaterialApp(
  title:'ZM Academy', debugShowCheckedModeBanner:false,
  theme:ThemeData(useMaterial3:true,brightness:Brightness.dark,scaffoldBackgroundColor:const Color(0xFF101010),
   colorScheme:ColorScheme.fromSeed(seedColor:const Color(0xFFD9A441),brightness:Brightness.dark),
   appBarTheme:const AppBarTheme(backgroundColor:Color(0xFF101010),foregroundColor:Colors.white,centerTitle:true)),
  home:const Directionality(textDirection:TextDirection.rtl,child:HomePage()));
}
