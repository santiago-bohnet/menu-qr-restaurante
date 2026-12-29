import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve,dirname} from "node:path";
const base=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const read=path=>readFileSync(resolve(base,path),"utf8");

// These contract tests are static; no production orders or Supabase calls are made.
test("Delivery collects client information and uses server-side RPC",()=>{
 const html=read("index.html"),client=read("delivery-cliente.js");
 for(const id of ["nombre-entrega","telefono-entrega","direccion","referencias-entrega","zona-envio","metodo-pago"])
   assert.match(html,new RegExp('id="'+id+'"'));
 assert.match(client,/db\.rpc\("place_delivery_order"/);
 assert.match(client,/p_zone:/);
 assert.match(client,/p_payment_method:/);
 assert.doesNotMatch(client,/service_role|secret_key/i);
});
test("Delivery does not claim to charge or calculate final delivery price",()=>{
 const client=read("delivery-cliente.js");
 assert.match(client,/restaurante debe confirmar el pedido, el costo de envío y el total final/);
 assert.match(client,/No se realizó ningún cobro/);
});
test("Delivery zones implementation remains gated by reviewed backend permissions",()=>{
 const plan=read("docs/delivery-zones-contract.md");
 assert.match(plan,/administrador/);
 assert.match(plan,/RLS/);
 assert.match(plan,/sin cobros online/i);
});

function deliveryHarness({loadSdk, search="", mode="domicilio"}){
 const fields={
  "nombre-entrega":{value:"Ana Pérez"},
  "telefono-entrega":{value:"299 555 1234"},
  direccion:{value:"Calle Falsa 123"},
  "referencias-entrega":{value:""},
  "zona-envio":{value:"centro"},
  "metodo-pago":{value:"efectivo"},
  aclaraciones:{value:""},
  estado:{},
  "ver-pedido":{},
  "titulo-dialogo":{},
  mensaje:{},
  copiar:{},
  "seguimiento-pedido":{},
  "estado-copia":{},
  dialogo:{querySelector:()=>null,showModal(){this.open=true;}},
 };
 let submit;
 fields.formulario={addEventListener(type,handler,capture){
  assert.equal(type,"submit");
  assert.equal(capture,true);
  submit=handler;
 }};
 const context={
  URLSearchParams,location:{search},modoActual:mode,carrito:{42:2},
  window:{BRASA_SUPABASE:{}},
  document:{getElementById:id=>fields[id]},
  seleccionados:()=>[{id:42}],mostrarCarrito(){},loadSdk,
 };
 const source=read("delivery-cliente.js").replace(
  'import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm")',
  "loadSdk()"
 );
 runInNewContext(source,context);
 const event={
  preventDefault(){this.prevented=true;},
  stopImmediatePropagation(){this.stopped=true;},
 };
 return {submit,event,fields,context};
}

test("Delivery captures the first submit during SDK load and sends only once",async()=>{
 let resolveSdk;
 const sdk=new Promise(resolve=>{resolveSdk=resolve;});
 const {submit,event,fields,context}=deliveryHarness({loadSdk:()=>sdk});
 const first=submit(event);
 assert.equal(event.prevented,true);
 assert.equal(event.stopped,true);
 assert.equal(fields["ver-pedido"].disabled,true);
 await submit(event);
 context.carrito[42]=3;
 fields.direccion.value="Otra dirección 50";
 let calls=0;
 resolveSdk({createClient:()=>({async rpc(name,request){
  calls++;
  assert.equal(name,"place_delivery_order");
  assert.equal(request.p_items[0].quantity,2);
  assert.equal(request.p_address,"Calle Falsa 123");
  return {data:7};
 }})});
 await first;
 assert.equal(calls,1);
 assert.match(fields["estado-copia"].textContent,/Solicitud #7 registrada/);
});

test("Delivery retains the basket after an SDK failure and releases the submit guard",async()=>{
 const {submit,event,fields,context}=deliveryHarness({
  loadSdk:async()=>{throw Error("SDK unavailable");},
 });
 await submit(event);
 assert.match(fields.estado.textContent,/No se pudo confirmar/);
 assert.equal(context.carrito[42],2);
 fields["nombre-entrega"].value="";
 await submit(event);
 assert.match(fields.estado.textContent,/Completá nombre/);
});

test("Delivery leaves QR orders and the public sample to their respective flows",async()=>{
 const loadSdk=()=>assert.fail("The delivery SDK should not load");
 for(const search of ["?token=qr","?vista=muestra"]){
  assert.equal(deliveryHarness({loadSdk,search}).submit,undefined);
 }
 const {submit,event}=deliveryHarness({loadSdk,mode:"presencial"});
 await submit(event);
 assert.equal(event.prevented,undefined);
});
