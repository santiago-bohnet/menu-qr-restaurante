import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync,readdirSync,existsSync} from "node:fs";
import {join} from "node:path";
import {Script} from "node:vm";

import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const read=name=>readFileSync(join(root,name),"utf8");
const files=readdirSync(root);

async function setupDelivery(rpc){
 const script=new Script(read("delivery-cliente.js").replace(/import\("https:[^"]+"\)/,"sdk"));
  let submit;
  const nodes=new Map();
  function getElementById(key){
   if(!nodes.has(key))nodes.set(key,{value:"12345678",addEventListener(_,fn){submit=fn},
    querySelector:()=>null,showModal(){this.open=true}});
   return nodes.get(key);
  }
  const context={location:{search:""},URLSearchParams,document:{getElementById},
   window:{BRASA_SUPABASE:{}},modoActual:"domicilio",carrito:{1:2},
   seleccionados:()=>[{id:1}],mostrarCarrito(){},
   sdk:{createClient:()=>({rpc})}};
  await script.runInNewContext(context);
  return {context,getElementById,submit};
}

test("Delivery conserva el carrito y permite cancelar el reenvío si se pierde la respuesta tras guardar",async()=>{
 const orders=[];
 const {context,getElementById,submit}=await setupDelivery(async(_,request)=>{
  orders.push(request);
  if(orders.length===1)throw new Error("offline");
  return {data:42};
 });
 const send=()=>submit({preventDefault(){},stopImmediatePropagation(){}});
 let prompts=0;
 context.window.confirm=()=>++prompts===2;
 await send();
 assert.match(getElementById("estado").textContent,/Consultá al restaurante/);
 await send();
 assert.equal(prompts,1);
 assert.equal(orders.length,1);
 assert.equal(context.carrito[1],2);
 assert.equal(getElementById("ver-pedido").disabled,false);
 assert.match(getElementById("estado").textContent,/No se reenvió/);
 await send();
 assert.equal(prompts,2);
 assert.equal(orders.length,2);
 assert.equal(context.carrito[1],undefined);
});

test("Delivery solo vacía el carrito con un número de solicitud válido",async()=>{
 for(const id of [true,[1],null,0,-1,1.5,"1e2","9007199254740992",42,"42"]){
  const {context,getElementById,submit}=await setupDelivery(async()=>({data:id}));
  await submit({preventDefault(){},stopImmediatePropagation(){}});
  const confirmed=id===42||id==="42";
  assert.equal(context.carrito[1],confirmed?undefined:2,JSON.stringify(id));
  assert.equal(Boolean(getElementById("dialogo").open),confirmed);
  assert.equal(getElementById("ver-pedido").disabled,false);
  assert.match(getElementById("estado").textContent,confirmed?/#42 enviada/:/Consultá al restaurante/);
 }
});

async function setupQrOrder(...qrErrors){
 const rows=[],nodes=new Map(),alerts=[];
 const el=id=>{
  if(!nodes.has(id))nodes.set(id,{value:"",textContent:""});
  return nodes.get(id);
 };
 const db={from:table=>({
  data:table==="orders"?rows.slice():[],
  select(){return this},
  eq(key,value){this.data=this.data.filter(row=>row[key]===value);return this},
  order(){return this},
  limit(n){this.data=this.data.slice(0,n);return this}
 })};
 class Notification{
  static permission="granted";
  constructor(title){alerts.push(title)}
 }
 const context={db,document:{getElementById:el,querySelectorAll:()=>[],dispatchEvent(){}},
  Notification,window:{Notification},CustomEvent,URLSearchParams,location:{search:""}};
 const waiter=read("pedidos-reales.js"),admin=read("admin-supabase.js");
 const mozo=new Script("(()=>{"+waiter.slice(waiter.indexOf("const box="),waiter.indexOf("box.addEventListener"))+"return refresh})()")
  .runInNewContext(context);
 const administrador=new Script(admin.slice(admin.indexOf("const el="),admin.indexOf("const {createClient}"))+
  admin.slice(admin.indexOf("let products="),admin.indexOf("async function change("))+"refresh")
  .runInNewContext(context);
 await mozo();
 await administrador();
 assert.equal(alerts.length,0);
 // Ejecutar el formulario de la carta con el mismo almacenamiento que ambos paneles.
 const html=read("index.html");
 const start=html.indexOf("(async function()",html.indexOf("/* Pedidos reales: QR"));
 assert.ok(start>=0);
 const source=html.slice(start,html.indexOf("</script>",start))
  .replace(/const \{createClient\}=await import\([^)]+\);/,"");
 let submit;
 el("formulario").addEventListener=(type,handler,capture)=>{
  assert.equal(type,"submit");
  assert.equal(capture,true);
  submit=handler;
 };
 const events=[];
 const client={
  document:context.document,URLSearchParams,CustomEvent,location:{search:"?token=qr-mesa-7"},
  window:{BRASA_SUPABASE:{},dispatchEvent:event=>events.push(event)},
  carrito:{15:2},seleccionados:()=>[{id:15}],mostrarCarrito(){},
  createClient:()=>({rpc:async(name,{p_token,p_items})=>{
   assert.equal(name,"place_qr_order");
   assert.equal(p_token,"qr-mesa-7");
   assert.deepEqual(Array.from(p_items,item=>({...item})),[{id:15,quantity:2}]);
   const qrError=qrErrors.shift();
   if(qrError?.connectionLost)return {status:0,data:null,error:{message:"Failed to fetch"}};
   if(qrError && !qrError.responseLost)return {data:null,error:qrError};
   const id=41+rows.length;
   const quantity=p_items[0].quantity;
   rows.push({id,kind:"local",status:"Nuevo",restaurant_tables:{number:7},
    order_items:[{product_name:"Asado",quantity}],subtotal:4500*quantity,created_at:"2026-01-01T12:00:00Z"});
   if(qrError?.responseLost){
    const status=qrError.status??0;
    if(status==="excepción")throw new TypeError("Failed to fetch");
    if(status===200)return {status,data:qrError.data,error:null};
    if(status===204)return {status,data:null,error:null};
    const message={502:"Bad Gateway",503:"Service Unavailable",504:"Gateway Timeout"}[status]??"Failed to fetch";
    return {status,data:null,error:{message}};
   }
   return {data:id};
  }})
 };
 el("dialogo").querySelector=()=>el("nota");
 el("dialogo").showModal=()=>{el("dialogo").open=true};
 await new Script(source).runInNewContext(client);
 const event={preventDefault(){},stopImmediatePropagation(){}};
 return {rows,el,alerts,events,client,mozo,administrador,send:()=>submit(event)};
}

test("QR vencido conserva el carrito y no genera pedidos ni avisos en los paneles",async()=>{
 const {rows,el,alerts,events,client,mozo,administrador,send}=await setupQrOrder({message:"QR vencido"});
 const panels=["orders","tabla-pedidos","tabla-delivery"];
 const before=panels.map(id=>el(id).innerHTML);
 await send();
 assert.match(el("estado").textContent,/No se pudo solicitar el pedido: QR vencido/);
 assert.deepEqual(client.carrito,{15:2});
 assert.equal(el("ver-pedido").disabled,false);
 assert.ok(!el("dialogo").open);
 assert.deepEqual(events,[]);
 assert.equal(rows.length,0);
 await mozo();
 await administrador();
 assert.deepEqual(panels.map(id=>el(id).innerHTML),before);
 assert.deepEqual(alerts,[]);
});

test("Reintentar tras un fallo temporal previo al registro muestra un solo pedido QR en ambos paneles",async()=>{
 const {rows,el,alerts,events,client,mozo,administrador,send}=await setupQrOrder({message:"Servicio temporalmente no disponible"});
 await send();
 assert.match(el("estado").textContent,/Servicio temporalmente no disponible/);
 assert.deepEqual(client.carrito,{15:2});
 assert.equal(el("ver-pedido").disabled,false);
 assert.equal(rows.length,0);
 assert.equal(events.length,0);
 await mozo();
 await administrador();
 assert.equal(alerts.length,0);

 await send();
 assert.equal(rows.length,1,el("estado").textContent);
 assert.deepEqual(Object.keys(client.carrito),[]);
 assert.deepEqual(events.map(e=>[e.type,e.detail.id]),[["brasa:pedido-creado",41]]);
 for(let refresh=0;refresh<2;refresh++){
  await mozo();
  await administrador();
  for(const id of ["orders","tabla-pedidos"]){
   assert.equal(el(id).innerHTML.match(/#41\b/g)?.length,1);
   assert.match(el(id).innerHTML,/2 × Asado/);
  }
  for(const id of ["badge-pedidos","admin-nuevos-pedidos"])assert.equal(el(id).textContent,1);
  assert.equal(alerts.length,1);
 }
});

test("QR sin conexión antes de guardar permite reenviar tras confirmar con el mozo",async()=>{
 const {rows,client,events,send}=await setupQrOrder({connectionLost:true});
 await send();
 assert.equal(rows.length,0);
 let consultas=0;
 client.window.confirm=()=>{consultas++;return true};
 await send();
 assert.equal(consultas,1);
 assert.deepEqual(rows.map(row=>row.id),[41]);
 assert.deepEqual(events.map(event=>event.detail.id),[41]);
 client.carrito={15:2};
 await send();
 assert.equal(consultas,1);
 assert.equal(rows.length,2);
});

for(const [status,data] of [[0],[204],[502],[503],[504],["excepción"],
 [200,"  "],[200,0],[200,-1],[200,1.5],[200,"41x"],[200,true],[200,[41]],[200,"9007199254740993"]]){
test(`QR sin confirmación tras guardar (estado ${status}, dato ${JSON.stringify(data)}) mantiene un único pedido si se cancela el reenvío`,async()=>{
 const {rows,el,events,client,mozo,administrador,send}=await setupQrOrder({responseLost:true,status,data});
 await send();
 assert.equal(rows.length,1);
 assert.deepEqual(client.carrito,{15:2});
 assert.equal(events.length,0);
 const warning=el("estado").textContent;
 await mozo();
 await administrador();
 for(const panel of ["orders","tabla-pedidos"])assert.match(el(panel).innerHTML,/#41\b/);

 const consultas=[];
 client.window.confirm=mensaje=>{consultas.push(mensaje);return false};
 await send();
 await send();
 assert.equal(consultas.length,2);
 assert.match(consultas[0],/mozo confirmó/i);
 assert.match(el("estado").textContent,/No se reenvió/);
 assert.deepEqual(client.carrito,{15:2});
 assert.equal(el("ver-pedido").disabled,false);
 assert.deepEqual(rows.map(row=>row.id),[41]);
 assert.deepEqual(events,[]);
 await mozo();
 await administrador();
 for(const panel of ["orders","tabla-pedidos"]){
  assert.equal(el(panel).innerHTML.match(/#41\b/g)?.length,1);
  assert.doesNotMatch(el(panel).innerHTML,/#42\b/);
 }
 assert.match(warning,/consultá al mozo.*duplicar/i);
 assert.doesNotMatch(warning,/Intentá nuevamente/i);
});
}

test("Pedido QR desde el cliente tras una carga vacía en mozo y administración",async()=>{
 const {rows,el,alerts,events,client,mozo,administrador,send}=await setupQrOrder();
 await Promise.all([send(),send()]);
 assert.equal(rows.length,1,el("estado").textContent);
 assert.equal(el("dialogo").open,true);
 assert.match(el("nota").textContent,/pedido #41/);
 assert.deepEqual(Object.keys(client.carrito),[]);
 assert.deepEqual(events.map(e=>[e.type,e.detail.id]),[["brasa:pedido-creado",41]]);
 rows.push({...rows[0],id:42,kind:"delivery",restaurant_tables:null});
 await mozo();
 await administrador();
 assert.equal(el("toast").textContent,"");
 assert.match(el("orders").innerHTML,/Pedido #41 · Mesa 7.*2 × Asado/);
 assert.match(el("tabla-pedidos").innerHTML,/#41<\/td><td>7<\/td>.*2 × Asado/);
 for(const id of ["orders","tabla-pedidos"])assert.doesNotMatch(el(id).innerHTML,/#42/);
 assert.match(el("tabla-delivery").innerHTML,/#42/);
 for(const id of ["badge-pedidos","admin-nuevos-pedidos"])assert.equal(el(id).textContent,1);
 assert.equal(alerts.length,1);
 await mozo();
 assert.equal(alerts.length,1);
});

test("Admin avisa una sola vez por cada delivery nuevo después de la carga inicial",async()=>{
 const source=read("admin-supabase.js");
 const refreshCode=source.slice(source.indexOf("async function refresh("),source.indexOf("async function change("));
 const rows=[{id:1,kind:"delivery",status:"Nuevo"}];
 const events=[];
 const db={from:table=>({
  select(){return this},
  eq(){return this},
  order(){return this},
  limit(){assert.equal(table,"orders");return {data:rows.slice()}}
 })};
 const refresh=new Script(`
  let products,tables,orders,bills,refreshing=false,mutating=false,deliveryBaseline=null;
  ${refreshCode}
  refresh
 `).runInNewContext({
  db,CustomEvent,render(){},say:message=>assert.fail(message),
  document:{dispatchEvent:event=>events.push([event.type,Array.from(event.detail.ids)])}
 });
 await refresh();
 assert.deepEqual(events,[]);
 rows.push({id:2,kind:"local",status:"Nuevo"},{id:3,kind:"delivery",status:"Confirmado"},
           {id:4,kind:"delivery",status:"Nuevo"},{id:5,kind:"delivery",status:"Nuevo"});
 await refresh();
 assert.deepEqual(events,[["brasa:new-delivery",[4,5]]]);
 await refresh();
 assert.equal(events.length,1);
});

for(const path of files.filter(name=>name.endsWith(".js"))){
 test("Sintaxis JavaScript: "+path,()=>{
  assert.doesNotThrow(()=>new Script(read(path),{filename:path}));
 });
}
for(const name of ["index.html","admin.html","mozo.html","login.html","mesas-online.html"]){
 test("Scripts locales presentes: "+name,()=>{
  const html=read(name);
  for(const match of html.matchAll(/<script[^>]*src=["']\.\/([^"']+)["']/g)){
   assert.ok(existsSync(join(root,match[1])),"Falta script "+match[1]);
  }
 });
}
for(const [page,modules] of [
 ["index.html",["catalogo-supabase.js","cuenta-cliente-real.js","seguimiento-real.js","push-cliente.js"]],
 ["admin.html",["admin-supabase.js"]],
 ["mozo.html",["mozo-supabase.js","qr-seguro.js","pedidos-reales.js","cuentas-mozo-real.js"]]
]){
 test("Elementos referenciados existen: "+page,()=>{
  const html=read(page),ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
  for(const file of [page,...modules]){
   for(const m of read(file).matchAll(/(?:getElementById\(|\$\(|el\()\s*["']([^"']+)["']/g)){
    if(m[1]==="qr-security-note")continue; // nota opcional
    assert.ok(ids.has(m[1]),file+" referencia #"+m[1]+" inexistente");
   }
  }
 });
}
test("Pedidos en mesa con QR y delivery público sin QR",()=>{
 const html=read("index.html");
 assert.match(html,/place_qr_order/);
 assert.doesNotMatch(html,/clavePanel|sincronizarCatalogo|menu-qr-ultimo-pedido-demo/);
 assert.match(html,/modoMuestra\s*=\s*parametrosQR.get\("vista"\)\s*===\s*"muestra"/);
 assert.match(html,/modoActual === "presencial" && !parametrosQR.has\("token"\)/);
 assert.match(read("delivery-cliente.js"),/place_delivery_order/);
});
test("Panel de administración sin demo y con imágenes reales",()=>{
 assert.doesNotMatch(read("admin-supabase.js"),/localStorage/);
 assert.match(read("admin-supabase.js"),/brasa-menu-images/);
 assert.match(read("admin-supabase.js"),/admin_renumber_table/);
});
test("Mozo muestra estado en el diálogo de QR",()=>{
 assert.match(read("qr-seguro.js"),/brasa:table-updated/);
 assert.match(read("mozo-supabase.js"),/brasa:table-updated/);
 assert.match(read("mozo-supabase.js"),/id,number,status,enabled,zone/);
});
test("Seguimiento recibe el evento de nuevos pedidos",()=>{
 assert.match(read("seguimiento-real.js"),/addEventListener\("brasa:pedido-creado"/);
 assert.doesNotMatch(read("seguimiento-real.js"),/HTMLDialogElement.prototype.showModal\s*=/);
});

test("Delivery público sin QR, separado del mozo y administrado",()=>{
 const html=read("index.html");
 const delivery=read("delivery-cliente.js");
 const admin=read("admin.html");
 const adminJs=read("admin-supabase.js");
 assert.match(html,/delivery-cliente\.js/);
 assert.match(delivery,/place_delivery_order/);
 assert.match(admin,/id="tabla-delivery"/);
 assert.match(adminJs,/data-delivery-order/);
 assert.match(read("pedidos-reales.js"),/eq\("kind","local"\)/);
});

test("Autorización conserva destino admin y permite cambio de cuenta",()=>{
 const guard=read("auth-guard.js"),login=read("login.html");
 assert.match(guard,/admin_required/);
 assert.match(guard,/encodeURIComponent\(next\)/);
 assert.match(login,/id="switch-account"/);
 assert.match(login,/auth\.signOut\(\)/);
 assert.match(login,/requested==="admin.html"&&data.role!=="admin"/);
});

test("Admin recibe avisos de delivery por push y mientras está abierto",()=>{
 const html=read("admin.html"),push=read("push-admin-delivery.js"),sw=read("sw.js"),admin=read("admin-supabase.js");
 assert.match(html,/id="activar-avisos-delivery"/);
 assert.match(html,/push-admin-delivery\.js/);
 assert.match(push,/register_staff_push/);
 assert.match(push,/Notification\.requestPermission/);
 assert.match(push,/brasa:new-delivery/);
 assert.match(sw,/delivery_order/);
 assert.match(sw,/admin\.html/);
 assert.match(admin,/brasa:new-delivery/);
});
