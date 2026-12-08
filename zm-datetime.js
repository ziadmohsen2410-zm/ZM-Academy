/* ZM Academy: show every stored UTC timestamp in Cairo time.
   Stored values are not changed. Only what the page displays is converted.
   Format: DD/MM/YYYY HH:mm (24-hour), Africa/Cairo. */
(function(){
  'use strict';
  var TZ='Africa/Cairo';
  var parts=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  var RE=/\b(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|\+00:00)?(?!\d)/g;
  function toDate(v){
    if(v instanceof Date)return v;
    var s=String(v==null?'':v).trim();
    var m=/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|\+00:00)?$/.exec(s);
    if(m)return new Date(Date.UTC(+m[1],+m[2]-1,+m[3],+m[4],+m[5],+(m[6]||0)));
    var d=new Date(s);return isNaN(d.getTime())?null:d;
  }
  function fmt(v,fallback){
    var d=toDate(v);if(!d)return fallback==null?'-':fallback;
    var o={};parts.formatToParts(d).forEach(function(p){o[p.type]=p.value});
    return '\u2066'+o.day+'/'+o.month+'/'+o.year+' '+o.hour+':'+o.minute+'\u2069';
  }
  var noted=false;
  function note(){
    if(noted||!document.body)return;noted=true;
    var n=document.createElement('div');n.setAttribute('data-zm-tz-note','1');
    n.style.cssText='text-align:center;font-size:11px;opacity:.65;padding:6px 10px 74px';
    n.textContent='كل الأوقات المعروضة بتوقيت القاهرة (نظام 24 ساعة).';
    document.body.appendChild(n);
  }
  function convertText(node){
    var t=node.nodeValue;if(!t||t.length<15||t.length>400)return;
    RE.lastIndex=0;if(!RE.test(t))return;
    RE.lastIndex=0;
    var out=t.replace(RE,function(all,y,mo,d,h,mi,s,z){
      // Only treat as UTC when it carries a Z or is a database style stamp with seconds.
      if(!z&&s===undefined)return all;
      return fmt(new Date(Date.UTC(+y,+mo-1,+d,+h,+mi,+(s||0))),all);
    });
    if(out!==t){node.nodeValue=out;note();}
  }
  var SKIP={SCRIPT:1,STYLE:1,TEXTAREA:1,INPUT:1,NOSCRIPT:1};
  function walk(root){
    if(!root)return;
    if(root.nodeType===3){if(!root.parentNode||!SKIP[root.parentNode.nodeName])convertText(root);return;}
    if(root.nodeType!==1||SKIP[root.nodeName]||root.hasAttribute&&root.hasAttribute('data-zm-tz-note'))return;
    var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,{acceptNode:function(n){var p=n.parentNode;return p&&!SKIP[p.nodeName]?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_REJECT}});
    var n,list=[];while((n=w.nextNode()))list.push(n);
    list.forEach(convertText);
  }
  window.ZMDate={fmt:fmt,toDate:toDate,timeZone:TZ};
  function start(){
    walk(document.body);
    var queue=[],scheduled=false;
    new MutationObserver(function(ms){
      ms.forEach(function(m){
        if(m.type==='characterData')queue.push(m.target);
        else m.addedNodes.forEach(function(a){queue.push(a)});
      });
      if(!scheduled){scheduled=true;requestAnimationFrame(function(){scheduled=false;var q=queue;queue=[];q.forEach(walk)})}
    }).observe(document.body,{childList:true,subtree:true,characterData:true});
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
