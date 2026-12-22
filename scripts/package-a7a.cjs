const {createRequire}=require('module');
const path=require('path');
const fs=require('fs');
const cp=require('child_process');
const req=createRequire(path.resolve('package.json'));
const asar=req('@electron/asar');
const rcedit=path.join(path.dirname(req.resolve('electron-winstaller/package.json')),'vendor/rcedit.exe');
(async()=>{
 const root=process.cwd();
 const oldDir=path.resolve(root,'out/Etcher-win32-x64');
 const target=path.resolve(root,process.env.A7A_PACKAGE_DIR || 'out/A7A-Programmer-win32-x64');
 const stage=path.resolve(root,'../.build-tools/a7a-package-stage');
 if(!target.startsWith(path.resolve(root,'out')+path.sep)) throw Error('Unsafe target');
 if(!fs.existsSync(oldDir)) throw Error('Missing Electron runtime base: '+oldDir);
 fs.rmSync(target,{recursive:true,force:true});
 fs.rmSync(stage,{recursive:true,force:true});
 fs.mkdirSync(target,{recursive:true});
 fs.mkdirSync(stage,{recursive:true});
 for(const name of fs.readdirSync(oldDir)){
   if(name==='resources'||name==='Etcher.exe'||name==='Squirrel.exe') continue;
   fs.cpSync(path.join(oldDir,name),path.join(target,name),{recursive:true});
 }
 const exePath=path.join(target,'A7A Programmer.exe');
 fs.copyFileSync(path.join(oldDir,'Etcher.exe'),exePath);
 const pkg=JSON.parse(fs.readFileSync('package.json','utf8'));
 Object.assign(pkg,{name:'a7a-programmer',displayName:'A7A Programmer',productName:'A7A Programmer',version:'0.7.1',main:'.webpack/main',description:'A7A eMMC programmer',productDescription:'A7A USB3 storage programmer'});
 fs.writeFileSync(path.join(stage,'package.json'),JSON.stringify(pkg,null,2)+'\n');
 copyFiltered(path.resolve(root,'.webpack/main'),path.join(stage,'.webpack/main'));
 copyFiltered(path.resolve(root,'.webpack/renderer'),path.join(stage,'.webpack/renderer'));
 const resources=path.join(target,'resources'); fs.mkdirSync(resources,{recursive:true});
 await asar.createPackageWithOptions(stage,path.join(resources,'app.asar'),{unpack:'**/*.{node,dll}',unpackDir:'**/native_modules'});
 fs.cpSync(path.resolve(root,'driver'),path.join(resources,'driver'),{recursive:true});
 fs.cpSync(path.resolve(root,'native/usb'),path.join(resources,'usb'),{recursive:true});
 fs.copyFileSync(path.resolve(root,'assets/a7a/icon.png'),path.join(resources,'a7a-icon.png'));
 const args=[exePath,'--set-icon',path.resolve(root,'assets/a7a/icon.ico'),'--set-file-version','0.7.1','--set-product-version','0.7.1','--set-version-string','ProductName','A7A Programmer','--set-version-string','FileDescription','A7A Programmer','--set-version-string','CompanyName','A7A Lab','--set-version-string','OriginalFilename','A7A Programmer.exe'];
 const r=cp.spawnSync(rcedit,args,{encoding:'utf8'});
 if(r.status!==0) throw Error('rcedit failed: '+r.stderr+' '+r.stdout);
 console.log('Packaged:',exePath);
 console.log('ASAR bytes:',fs.statSync(path.join(resources,'app.asar')).size);
 console.log('USB prebuild bytes:',fs.statSync(path.join(resources,'usb/prebuilds/win32-x64/node.napi.node')).size);
})().catch(e=>{console.error(e);process.exit(1)});
function copyFiltered(src,dst){fs.cpSync(src,dst,{recursive:true,filter:(p)=>!p.endsWith('.map')});}
