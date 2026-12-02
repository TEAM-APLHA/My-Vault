'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const zlib=require('node:zlib');
const {createProductPdf,safePdfFilename}=require('../server/services/pdf-service');

test('product details export is a valid structured PDF with readable product and finance information',()=>{
  const pdf=createProductPdf({name:'Samsung Galaxy S24',brand:'Samsung',category:'Smartphones',model:'SM-S921B',serial:'SERIAL-24',imei:'123456789012345',price:55000,date:'2026-01-14',warranty:'2027-01-14'},{emi:[{lender:'SBI',emi:5000,term:12,paid:2,balance:50000,next:'2026-12-30',nextTime:'09:00'}],insurance:[{provider:'Example Insure',number:'POL-5',type:'Damage',premium:2500,expiry:'2027-01-14'}],documents:[{name:'Samsung invoice.pdf',type:'Invoice',date:'2026-01-14'}]});
  assert.equal(pdf.subarray(0,8).toString('ascii'),'%PDF-1.4');assert.ok(pdf.includes(Buffer.from('Samsung Galaxy S24')));assert.ok(pdf.includes(Buffer.from('SERIAL-24')));assert.ok(pdf.includes(Buffer.from('SBI')));assert.ok(pdf.includes(Buffer.from('POL-5')));assert.ok(pdf.includes(Buffer.from('xref')));
  const text=pdf.toString('ascii'),match=text.match(/startxref\n(\d+)\n%%EOF/);assert.ok(match,'PDF includes a valid startxref pointer');const xrefOffset=Number(match[1]);assert.equal(text.slice(xrefOffset,xrefOffset+4),'xref');
  const xref=text.slice(xrefOffset).match(/xref\n0 (\d+)\n([\s\S]*?)trailer/);assert.ok(xref);const objectCount=Number(xref[1]);const offsets=xref[2].trimEnd().split(/\r?\n/).slice(1);assert.equal(offsets.length,objectCount-1);for(let id=1;id<objectCount;id++){const offset=Number(offsets[id-1].slice(0,10));assert.equal(text.slice(offset,offset+`${id} 0 obj`.length),`${id} 0 obj`);}
  assert.equal(safePdfFilename('Samsung Galaxy S24 Ultra'),'MyVault_Samsung_Galaxy_S24_Ultra_Details.pdf');
});

test('PDF embeds a stored PNG product photo',()=>{
  const chunk=(type,data)=>{const head=Buffer.alloc(8);head.writeUInt32BE(data.length,0);head.write(type,4,'ascii');return Buffer.concat([head,data,Buffer.alloc(4)]);};
  const header=Buffer.alloc(13);header.writeUInt32BE(1,0);header.writeUInt32BE(1,4);header[8]=8;header[9]=6;
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(Buffer.from([0,255,32,32,255]))),chunk('IEND',Buffer.alloc(0))]);
  const pdf=createProductPdf({name:'Phone'}, {}, {bytes:png,mime:'image/png'});assert.ok(pdf.includes(Buffer.from('/Subtype /Image')));assert.ok(pdf.includes(Buffer.from('/Filter /FlateDecode')));assert.ok(pdf.includes(Buffer.from('/Im0 Do')));
});
