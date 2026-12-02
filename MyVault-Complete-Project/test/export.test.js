'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('browser ZIP export writes readable UTF-8 entries', async () => {
  const source=fs.readFileSync(path.join(__dirname,'..','myvault-upgrade.js'),'utf8');
  const line=source.split(/\r?\n/).find(value=>value.includes('function zipArchive(entries)'));
  const functionSource=line?.match(/function zipArchive\(entries\)\{.*?return new Blob\(\[\.\.\.locals,directory,end\],\{type:'application\/zip'\}\);\}/)?.[0];
  assert.ok(functionSource,'ZIP exporter is present');
  const zipArchive=vm.runInNewContext(`(${functionSource})`,{Blob,TextEncoder,Uint8Array,Uint32Array,Date});
  const bytes=new Uint8Array(await (zipArchive([{name:'details.json',data:new TextEncoder().encode('{"name":"MyVault"}')},{name:'attachments/रसीद.pdf',data:new TextEncoder().encode('receipt')}])).arrayBuffer());
  const view=new DataView(bytes.buffer),u16=at=>view.getUint16(at,true),u32=at=>view.getUint32(at,true);
  assert.equal(u32(0),0x04034b50,'first local ZIP record signature');
  let end=bytes.length-22;while(end>=0&&u32(end)!==0x06054b50)end--;
  assert.ok(end>=0,'end of central directory record exists');assert.equal(u16(end+10),2,'two exported files');
  const centralOffset=u32(end+16);assert.equal(u32(centralOffset),0x02014b50);
  assert.equal(u16(centralOffset+8),0x0800,'UTF-8 filenames are enabled');
  const nameLength=u16(centralOffset+28),name=new TextDecoder().decode(bytes.slice(centralOffset+46,centralOffset+46+nameLength));
  assert.equal(name,'details.json');
  const next=centralOffset+46+nameLength;assert.equal(u32(next),0x02014b50);
  const nextNameLength=u16(next+28),secondName=new TextDecoder().decode(bytes.slice(next+46,next+46+nextNameLength));
  assert.equal(secondName,'attachments/रसीद.pdf');
});
