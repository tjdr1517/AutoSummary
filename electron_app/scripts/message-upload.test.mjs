import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync, readFileSync, statSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import vm from 'node:vm'
import ts from 'typescript'
const require=createRequire(import.meta.url), {KISA_SEED_CBC}=require('kisa-seed')
const key=Buffer.from('      1197667669'),iv=Buffer.from('0123456789012345')
const num=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b},wide=s=>Buffer.from(s+'\0','utf16le')
function frame(cmd,payload=Buffer.alloc(0)){const p=Buffer.concat([num(cmd),Buffer.alloc(12),payload]),e=Buffer.from(KISA_SEED_CBC.SEED_CBC_Encrypt(key,iv,p,0,p.length));return Buffer.concat([num(e.length),e])}
async function server(handle){const sockets=new Set();const server=net.createServer(socket=>{sockets.add(socket);socket.on('error',()=>{});socket.on('close',()=>sockets.delete(socket));socket.write(frame(1));let buffer=Buffer.alloc(0);socket.on('data',chunk=>{buffer=Buffer.concat([buffer,chunk]);while(buffer.length>=4&&buffer.length>=buffer.readUInt32BE()+4){const n=buffer.readUInt32BE(),p=Buffer.from(KISA_SEED_CBC.SEED_CBC_Decrypt(key,iv,buffer.subarray(4,n+4),0,n));buffer=buffer.subarray(n+4);handle(socket,p.readUInt32BE(),p.subarray(16))}})});server.listen(0,'127.0.0.1');await once(server,'listening');return {port:server.address().port,close:()=>{for(const socket of sockets)socket.destroy();server.close()}}}
function uploader(port){const module={exports:{}};const source=readFileSync(new URL('../src/main/services/message-upload.ts',import.meta.url),'utf8');vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module,exports:module.exports,require:id=>id==='node:net'?{Socket:class extends net.Socket {connect(p,host){return super.connect(p===55055?port:p,host)}}}:require(id),Buffer,setTimeout,clearTimeout});return module.exports.uploadMessageFiles}

test('upload uses native metadata order and preserves multiple files including chunked and empty files',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'message-upload-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const content=[Buffer.from('first'),Buffer.alloc(90000,42),Buffer.alloc(0)],files=content.map((data,i)=>{const path=join(dir,`file${i}.txt`);writeFileSync(path,data);return {path,name:i===0?'수정한 이름.txt':`file${i}.txt`,size:data.length,modified:statSync(path).mtimeMs}})
 let selected=-1,finished=0,totalRequest,metadata,accessList;const received=files.map(()=>[]),commands=[]
 const fsd=await server((socket,cmd,payload)=>{commands.push(cmd);if(cmd===0x201)accessList=payload;if(cmd===0x202)metadata=payload;if(cmd===0x203)selected=payload.readUInt32BE();if(cmd===0x204){assert.equal(payload.readUInt32BE(),payload.length-4);received[selected].push(payload.subarray(4))}if(cmd===0x205)finished++;socket.write(frame(cmd))});t.after(fsd.close)
 const fdd=await server((socket,cmd,payload)=>{if(cmd===0x101){totalRequest=payload;socket.write(frame(cmd,Buffer.concat([wide('127.0.0.1'),num(fsd.port),wide('test_session')]))) }else socket.write(frame(cmd))});t.after(fdd.close)
 const progress=[]
 const recipients=Array.from({length:117},(_,i)=>({MemberID:'recipient-'+(100+i)}))
 const result=await uploader(fdd.port)('127.0.0.1',{MemberID:'sender',MemberName:'Sender'},recipients,files,()=>{},update=>progress.push(update))
 const routing=Buffer.concat([wide('test_session'),wide('sender'),wide('Sender'),num(recipients.length),...recipients.map(r=>wide(r.MemberID))])
 assert.equal(commands.filter(c=>c===0x201).length,1)
 assert.deepEqual(accessList.subarray(0,routing.length),routing)
 assert.equal(accessList.readBigUInt64BE(routing.length),90005n)
 assert.deepEqual(progress.map(update=>update.sent),[0,5,5,32773,65541,90005,90005])
 assert.ok(progress.every(update=>update.total===90005))
 assert.equal(progress.at(-1).name,files[2].name)
 assert.equal(totalRequest.readUInt32BE(),90005);assert.equal(totalRequest.readUInt32BE(4),0)
 assert.equal(commands.filter(c=>c===0x202).length,1);assert.equal(metadata.readUInt32BE(),0);assert.equal(metadata.readUInt32BE(4),5)
 assert.equal(finished,3);received.forEach((parts,i)=>assert.deepEqual(Buffer.concat(parts),content[i]))
 assert.ok(metadata.subarray(8).subarray(0,wide(files[0].name).length).equals(wide(files[0].name)))
 assert.ok(result.filePath.includes('|수정한 이름.txt|119|'))
 assert.deepEqual(Array.from(result.sources, s=>s.sha256),content.map(data=>createHash('sha256').update(data).digest('hex')))
 assert.deepEqual(Array.from(result.sources, s=>s.path),files.map(file=>file.path))
 assert.ok(received[1].length>1);assert.equal(result.sessionId,`test_session@127.0.0.1:${fsd.port}`)
 assert.ok(result.filePath.startsWith('|3|90005;5;90000;0|'));assert.ok(result.filePath.includes('|file2.txt|119|'))
})
test('upload stops when file server rejects authentication',async t=>{
 const fdd=await server((socket)=>socket.write(frame(0x999)));t.after(fdd.close)
 await assert.rejects(uploader(fdd.port)('127.0.0.1',{MemberID:'sender',MemberName:'Sender'},[],[],()=>{}),/거부/)
})
