import {build} from 'esbuild';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';

const reopen=process.argv.includes('--reopen');
const attachment=reopen || process.argv.includes('--attachment');
const bundle=await build({
  write:false,bundle:true,define:{REOPEN:JSON.stringify(reopen),'process.env.NODE_ENV':'"production"'},
  plugins:[{name:'synthetic-auth',setup(b){
    b.onResolve({filter:/auth\/(AuthProvider|supabase)$/},args=>({path:args.path,namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:
      "const session={access_token:'synthetic'}; export const useAuth=()=>({session,user:{role:'supervisor'}}); export const getSupabaseClient=()=>window.syntheticStorage;"}));
  }}],
  stdin:{resolveDir:process.cwd(),loader:'jsx',contents:attachment ? `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {DepartureNoticesPanel} from './src/components/hr/DepartureNoticesPanel';
    const saves=[], uploads=[], records=[];
    window.syntheticStorage={storage:{from:bucket=>({
      upload:async (path,file)=>{
        uploads.push({bucket,path,name:file.name});
        return {error:null};
      }
    })}};
    const ok=data=>Response.json({success:true,data});
    window.fetch=async (path,opts)=>{
      const body=opts.body && JSON.parse(opts.body);
      if(path.startsWith('/api/resources-directory?'))
        return ok({page:1,total:1,rows:[{id:'staff',full_name:'Demo',legajo:'1'}]});
      if(path==='/api/staff-departure-notices'){
        if(!body)return ok(saves.length?[{...saves[0],id:'draft',status:'BORRADOR',staff_member_name:'Demo'}]:[]);
        saves.push(body);
        return ok({id:'draft'});
      }
      if(path==='/api/staff-departure-documents?notice_id=draft')
        return Response.json({success:true,data:[],pending:records[0]});
      if(path==='/api/staff-departure-documents'){
        records.push(body);
        return records.length===1?Response.json({success:false},{status:503}):ok({});
      }
      throw Error('unexpected request');
    };
    const root=document.querySelector('main');
    let phase=0;
    const watch=new MutationObserver(()=>{
      const button=text=>Array.from(root.querySelectorAll('button')).find(b=>b.textContent===text);
      const save=button('Guardar borrador');
      const file=root.querySelector('input[type=file]');
      const select=root.querySelector('select');
      if(!save || save.disabled || select.options.length!==2)return;
      if(phase===0){
        phase=1;
        select.value='staff';
        select.dispatchEvent(new Event('change',{bubbles:true}));
        const date=root.querySelector('input[type=date]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(date,'2026-12-15');
        date.dispatchEvent(new Event('input',{bubbles:true}));
        const dt=new DataTransfer();
        dt.items.add(new File(['test'],'demo.pdf',{type:'application/pdf'}));
        file.files=dt.files;
        file.dispatchEvent(new Event('change',{bubbles:true}));
        setTimeout(()=>save.click(),0);
      }else if(phase===1 && root.textContent.includes('Volvé a guardar el borrador') &&
          file.disabled && button('Enviar aviso').disabled && records.length===1 && uploads.length===1){
        if(REOPEN){
          phase=3;
          app.unmount();
          app=createRoot(root);
          app.render(<DepartureNoticesPanel/>);
        }else{phase=2;save.click();}
      }else if(phase===3 && root.querySelector('article button')){
        phase=4;
        root.querySelector('article button').click();
      }else if(phase===4 && root.textContent.includes('Carga recuperada: demo.pdf') && !file.files.length){
        phase=2;
        save.click();
      }else if(phase===2 && root.textContent.includes('Borrador guardado.') &&
          root.textContent.includes('Adjunto guardado: demo.pdf') && !file.disabled &&
          !root.textContent.includes('Volvé a guardar') && saves.length===2 &&
          !saves[0].id && saves[1].id==='draft' &&
          saves.every(s=>s.action==='save' && s.staff_member_id==='staff' && s.reported_departure_date==='2026-12-15') &&
          uploads.length===1 && uploads[0].bucket==='rrhh-legajos' && uploads[0].name==='demo.pdf' &&
          records.length===2 && records.every(r=>r.notice_id==='draft' && r.storage_path===uploads[0].path)){
        document.body.dataset.result='passed';
        watch.disconnect();
      }
    });
    watch.observe(root,{childList:true,subtree:true,attributes:true,characterData:true});
    let app=createRoot(root); app.render(<DepartureNoticesPanel/>);
  ` : `
    import React from 'react';
    import {createRoot} from 'react-dom/client';
    import {DepartureNoticesPanel} from './src/components/hr/DepartureNoticesPanel';
    const pages=[];
    window.fetch=async path=>{
      if(path==='/api/staff-departure-notices')return Response.json({success:true,data:[]});
      if(!path.startsWith('/api/resources-directory?'))throw Error('unexpected request');
      const page=Number(new URL(path,location.href).searchParams.get('page'));
      pages.push(page);
      if(pages.length===2)return Response.json({success:false},{status:503});
      const rows=Array.from({length:page===1?100:1},(_,i)=>{
        const id=String((page-1)*100+i);
        return {id,full_name:(pages.length===1?'old':'new')+id};
      });
      return Response.json({success:true,data:{page,total:101,rows}});
    };
    const root=document.querySelector('main');
    let clicked=false;
    const observe=new MutationObserver(()=>{
      const alert=root.querySelector('[role=alert]');
      const select=root.querySelector('select');
      if(!select)return;
      const options=Array.from(select.options);
      if(!clicked && alert){
        const retry=alert.querySelector('button');
        if(!alert.textContent.includes('No se pudo cargar la nómina completa') ||
           retry?.textContent!=='Reintentar'|| options.length!==1 || options[0].value!=='')return;
        clicked=true;
        retry.click();
      }else if(clicked && !alert && pages.join()==='1,2,1,2' && options.length===102 &&
        options.slice(1).every((o,i)=>o.value===String(i)&&o.textContent==='new'+i)){
        document.body.dataset.result='passed';
        observe.disconnect();
      }
    });
    observe.observe(root,{childList:true,subtree:true});
    createRoot(root).render(<DepartureNoticesPanel/>);
  `}
});
import {mkdirSync} from 'node:fs';
mkdirSync('tmp',{recursive:true});
const dir=mkdtempSync(resolve('tmp/avisos-dom-'));
console.log(dir);
const file=join(dir,'index.html');
writeFileSync(file,'<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src '+ "'none'; script-src 'unsafe-inline'"+'"><body><main></main><script>'+bundle.outputFiles[0].text.replaceAll('</script','<\\/script')+'</script>');
const run=spawnSync(process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',[
 '--headless','--no-first-run','--disable-background-networking','--disable-sync','--disable-extensions','--disable-component-update','--host-resolver-rules=MAP * ~NOTFOUND','--user-data-dir='+join(dir,'profile'),'--virtual-time-budget=4000','--dump-dom',pathToFileURL(file).href
],{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:5000000});
if(run.error)throw run.error;
if(!run.stdout.includes('<body data-result="passed">'))console.error(run.status,run.signal,run.stderr.slice(-350),run.stdout.slice(0,400));
assert.ok(run.stdout.includes('<body data-result="passed">'));
console.log(attachment?'PASS: 2 saves, 503 then successful registration, same draft and path, 1 upload':'PASS: alert, empty selector, retry click, 101 refreshed options');

