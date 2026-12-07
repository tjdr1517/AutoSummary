const {app,nativeImage}=require('electron')
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript'),sharp=require('sharp')
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'message-alpha-'))
let selected=[]
function load(file){const module={exports:{}};const code=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;vm.runInNewContext(code,{module,exports:module.exports,require:id=>id==='electron'?{nativeImage,dialog:{showOpenDialog:async()=>({canceled:false,filePaths:selected})}}:id.startsWith('.')?load(path.resolve(path.dirname(file),id+'.ts')):require(id),Buffer,TextEncoder,Date,console});return module.exports}
app.whenReady().then(async()=>{
 let status=0
 try{
  const fixture=path.join(temp,'transparent.png')
  await sharp(Buffer.from([0,0,0,0,0,0,0,128,0,0,0,255]),{raw:{width:3,height:1,channels:4}}).png().toFile(fixture)
  selected=[fixture,...process.argv.slice(2)]
  const service=load(path.resolve(__dirname,'../src/main/services/message-compose-assets.ts'))
  const chosen=await service.chooseMessageAssets(null,'image')
  for(let index=0;index<chosen.length;index++){
   const asset=chosen[index];assert.ok(asset.dataUrl.startsWith('data:image/png;base64,'))
   assert.equal(service.messageImage(asset.id),asset.dataUrl)
   const original=await sharp(selected[index]).ensureAlpha().raw().toBuffer()
   const actual=await sharp(Buffer.from(asset.dataUrl.split(',')[1],'base64')).ensureAlpha().raw().toBuffer()
   assert.equal(actual.length,original.length)
   for(let offset=3;offset<original.length;offset+=4)assert.equal(actual[offset],original[offset],`Alpha changed at pixel ${offset/4}`)
  }
  service.discardMessageAssets(chosen.map(asset=>asset.id))
  console.log(`PASS: PNG transparency preserved for ${chosen.length} images, including fully transparent and semi-transparent pixels`)
 }catch(error){status=1;console.error(error)}
 finally{fs.unlinkSync(path.join(temp,'transparent.png'));fs.rmdirSync(temp);app.exit(status)}
})
