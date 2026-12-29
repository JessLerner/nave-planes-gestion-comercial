// NAVE.Plan: parser puro, sin red ni persistencia. Coordenadas normalizadas,
// origen superior izquierdo, basadas en la línea base del texto.
const circulo = {
  solicitud:[.75,.99,.065,.079], modelo:[.59,.99,.15,.17],
  titular:[.03,.98,.281,.300], domicilio:[.03,.98,.319,.338],
  localidad:[.03,.39,.357,.376], provincia:[.39,.70,.357,.376],
  codigoPostal:[.70,.99,.357,.376], nacimiento:[.03,.32,.395,.414],
  dni:[.32,.66,.395,.414], cuilCuit:[.47,.70,.435,.453],
  condicionIva:[.70,.99,.435,.453], celular:[.03,.34,.475,.493],
  telefonoParticular:[.34,.65,.475,.493], telefonoLaboral:[.65,.99,.475,.493],
  email:[.03,.99,.514,.532], planContrato:[.23,.48,.225,.248],
  concesionario:[.03,.72,.683,.701]
};
const stellantis = {
  solicitud:[.72,.99,.065,.080], modelo:[.59,.99,.145,.162],
  titular:[.02,.98,.287,.304], domicilio:[.02,.98,.314,.331],
  localidad:[.02,.39,.341,.357], provincia:[.39,.70,.341,.357],
  codigoPostal:[.70,.99,.341,.357], nacimiento:[.02,.23,.381,.398],
  dni:[.23,.53,.376,.392], cuilCuit:[.47,.70,.437,.453],
  celular:[.02,.33,.503,.520], telefonoParticular:[.33,.67,.503,.520],
  telefonoLaboral:[.67,.99,.503,.520], email:[.02,.99,.532,.549],
  planContrato:[.25,.38,.234,.249], concesionario:[.02,.78,.675,.692]
};
const norm = s => s.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().replace(/[^A-Z0-9]/g,'');
export function extraerCampos(marca, items) {
  const m = norm(marca);
  if(m==='RENAULT') return {estado:'manual',datos:{}};
  const c = ['PEUGEOT','CITROEN'].includes(m);
  if(!c && !['JEEP','FIAT','LEAPMOTOR'].includes(m)) return {estado:'formato_no_soportado',datos:{}};
  const texto = norm(items.map(i=>i.texto).join(' '));
  if(!texto.includes('AUTOMOTORMARCA'+m+'CEROKILOMETRO') || !texto.includes('DATOSPERSONALES') || !texto.includes('DATOSCOTITULAR')) return {estado:'formato_no_reconocido',datos:{}};
  const zona = ([x1,x2,y1,y2]) => items.filter(i=>i.x>=x1 && i.x<x2 && i.y>=y1 && i.y<y2);
  const leer = r => zona(r).sort((a,b)=>Math.abs(a.y-b.y)<.003?a.x-b.x:a.y-b.y).map(i=>i.texto.trim()).filter(Boolean).join(' ').replace(/\s+/g,' ').trim();
  const datos = {};
  for(const [k,r] of Object.entries(c?circulo:stellantis)) { const v=leer(r); if(v) datos[k]=v; }
  if(!c) {
    const opciones = zona([.70,.99,.423,.480]);
    const marcas = opciones.filter(i=>i.texto.trim()==='X');
    if(marcas.length===1) {
      const opcion=opciones.find(i=>i.x>marcas[0].x && Math.abs(i.y-marcas[0].y)<.003 && /^(CONSUMIDOR FINAL|RESPONSABLE INSCRIPTO|MONOTRIBUTO|EXENTO)$/i.test(i.texto.trim()));
      if(opcion) datos.condicionIva=opcion.texto.trim();
    }
  }
  if(datos.nacimiento) {
    const p=datos.nacimiento.match(/\d+/g)||[];
    if(p.length===3 && p[2].length===4) {
      const [d,m,y]=p.map(Number); const date=new Date(Date.UTC(y,m-1,d));
      if(date.getUTCFullYear()===y && date.getUTCMonth()===m-1 && date.getUTCDate()===d) datos.nacimiento=date.toISOString().slice(0,10); else delete datos.nacimiento;
    } else delete datos.nacimiento;
  }
  const validaciones={solicitud:/^\d{6,10}$/,dni:/^\d{7,8}$/,cuilCuit:/^\d{2}-?\d{8}-?\d$/,email:/^[^\s@]+@[^\s@]+\.[^\s@]+$/,codigoPostal:/^[A-Z]?\d{4}[A-Z]{0,3}$/i};
  for(const [k,re] of Object.entries(validaciones)) if(datos[k]&&!re.test(datos[k])) delete datos[k];
  const ratio=datos.planContrato?.match(/\b(\d{2})\s*[Xx/]\s*(\d{2})\b/);
  if(ratio && +ratio[1]+ +ratio[2]===100) datos.financiacion=ratio[1]+'/'+ratio[2];
  const requeridos=['solicitud','modelo','titular','domicilio','localidad','provincia','codigoPostal','nacimiento','dni','cuilCuit','condicionIva','celular','email','financiacion'];
  const faltantes=requeridos.filter(k=>!datos[k]);
  return {estado:!Object.keys(datos).length?'sin_datos':faltantes.length?'parcial':'completa',datos,faltantes};
}
// Inyectar getDocument de PDF.js configurado por la aplicación (worker local).
export async function extraerContrato(marca, bytes, getDocument) {
  if(norm(marca)==='RENAULT') return {estado:'manual',datos:{}};
  const tarea=getDocument({data:new Uint8Array(bytes),isEvalSupported:false});
  try {
    const pdf=await tarea.promise;
    const pagina=await pdf.getPage(1);
    const v=pagina.getViewport({scale:1});
    const contenido=await pagina.getTextContent();
    const items=contenido.items.filter(i=>'str' in i && i.str.trim()).map(i=>{
      const [x,y]=v.convertToViewportPoint(i.transform[4],i.transform[5]);
      return {texto:i.str,x:x/v.width,y:y/v.height};
    });
    if (!items.length) return {estado:'sin_capa_texto',datos:{}};
    return extraerCampos(marca,items);
  } finally { await tarea.destroy(); }
}
