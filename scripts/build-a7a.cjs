const {createRequire}=require('module');const path=require('path');const req=createRequire(path.resolve('package.json'));
req('ts-node/register/transpile-only');
(async()=>{
 const forge=req(path.resolve('forge.config.ts')).default;
 const plugin=forge.plugins.find(p=>p.name==='webpack');
 const Generator=req('@electron-forge/plugin-webpack/dist/WebpackConfig').default;
 const generator=new Generator(plugin.config,process.cwd(),true,3000);
 const webpack=req('webpack');
 const configs=[await generator.getMainConfig(),...(await generator.getRendererConfig(plugin.config.renderer))];
 for(const config of configs){
   await new Promise((resolve,reject)=>{const compiler=webpack(config);compiler.run((err,stats)=>{if(err)return reject(err);console.log(stats.toString({all:false,errors:true,warnings:true,timings:true,assets:true}));compiler.close(()=>{if(stats.hasErrors())reject(Error('Webpack failed'));else resolve();});});});
 }
})().catch(e=>{console.error(e);process.exit(1)});
