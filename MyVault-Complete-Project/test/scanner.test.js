'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createProductScanner,classifyScanContent}=require('../server/services/product-scanner');
const {createApp}=require('../server/app');

test('scanner classifies barcodes, ISBNs, private identifiers, safe URLs and unsafe schemes',()=>{
  assert.deepEqual(classifyScanContent('  012345678905  '),{type:'barcode',value:'012345678905',identifier:'012345678905'});
  assert.equal(classifyScanContent('0306406152').type,'isbn');
  assert.equal(classifyScanContent('490154203237518').private,true);
  const url=classifyScanContent('https://shop.example/products/4006381333931');
  assert.equal(url.type,'url');assert.equal(url.destination.hostname,'shop.example');assert.equal(url.identifier,'4006381333931');
  assert.equal(classifyScanContent('javascript:alert(1)').type,'unsafe-url');
  assert.equal(classifyScanContent('SERIAL-ABC-123').type,'serial');
});

test('barcode lookup merges UPCitemdb and Open Food Facts with source and retrieval metadata',async()=>{
  const requests=[],scanner=createProductScanner({env:{},fetchImpl:async(url,options)=>{
    requests.push({url:String(url),headers:options.headers});
    if(String(url).includes('api.upcitemdb.com'))return new Response(JSON.stringify({items:[{title:'Sample Headphones',brand:'Northwind',model:'NW-1',ean:'4006381333931',description:'Wireless audio'}]}),{status:200});
    return new Response(JSON.stringify({status:1,code:'4006381333931',product:{product_name:'Sample Headphones',brands:'Northwind',categories:'Electronics',quantity:'250 g',image_front_url:'https://images.example/item.jpg'}}),{status:200});
  }});
  const result=await scanner.lookupIdentifier('4006381333931');
  assert.equal(result.matches.length,2);assert.equal(result.providers.length,2);assert.ok(result.matches.every(x=>x.source.url&&x.source.retrievedAt&&!x.source.verified));
  assert.ok(requests.some(x=>x.url.includes('/prod/trial/lookup')));assert.ok(requests.some(x=>x.url.includes('/api/v2/product/')));
  assert.equal(result.matches[0].price,undefined,'catalog or offer prices are not used as this user’s purchase price');
});

test('catalog text search combines barcode database and optional licensed web results',async()=>{
  const requests=[],scanner=createProductScanner({env:{GOOGLE_CSE_API_KEY:'private-key',GOOGLE_CSE_ID:'engine-id'},fetchImpl:async(url)=>{
    requests.push(String(url));
    if(String(url).includes('customsearch.googleapis.com'))return new Response(JSON.stringify({items:[{title:'Northwind Camera',snippet:'Model NW-C20',link:'https://maker.example/camera'}]}),{status:200});
    return new Response(JSON.stringify({items:[{title:'Northwind Camera',brand:'Northwind',model:'NW-C20',ean:'4006381333931'}]}),{status:200});
  }});
  const result=await scanner.searchCatalog('Northwind NW-C20');
  assert.equal(result.providers.length,2);assert.equal(result.matches.length,2);
  assert.equal(result.matches[0].source.provider,'UPCitemdb');assert.equal(result.matches[1].source.confidence,'low');
  assert.ok(result.matches.every(item=>item.source.verified===false&&item.source.retrievedAt));
  assert.ok(requests.some(url=>url.includes('/search?s=')));assert.ok(requests.some(url=>url.includes('customsearch.googleapis.com')));
  assert.equal(JSON.stringify(result).includes('private-key'),false,'provider credentials must not be returned to the browser');
});

test('private IMEI and serial values are never sent to public catalog providers',async()=>{
  let calls=0;const scanner=createProductScanner({env:{},fetchImpl:async()=>{calls++;throw new Error('should not be called');}});
  const imei=await scanner.lookupIdentifier('490154203237518'),serial=await scanner.lookupIdentifier('SERIAL-ABC-123');
  assert.equal(calls,0);assert.equal(imei.classification.type,'imei');assert.match(imei.message,/kept private/i);assert.equal(serial.classification.type,'serial');
});

test('photo identification uses the server-side vision key and returns explicit unverified provenance',async()=>{
  let sent;
  const identification={name:'Sample Camera',brand:'Northwind',category:'Camera',subcategory:'Mirrorless',model:'NW-C20',sku:'',barcode:'',serial:'',imei:'',description:'Black camera body',color:'Black',material:'',dimensions:'',weight:'',manufacturer:'',countryOfOrigin:'',technicalSpecifications:'',productFeatures:'',visibleText:'Northwind NW-C20',confidence:0.82};
  const scanner=createProductScanner({env:{OPENAI_API_KEY:'test-secret',MYVAULT_VISION_MODEL:'gpt-4o-mini'},fetchImpl:async(url,options)=>{
    sent={url:String(url),headers:options.headers,body:JSON.parse(options.body)};
    if(String(url).includes('/v1/responses'))return new Response(JSON.stringify({output_text:JSON.stringify(identification)}),{status:200});
    return new Response(JSON.stringify({items:[]}),{status:200});
  }});
  const result=await scanner.identifyPhoto(Buffer.from([0xff,0xd8,0xff,0x00,0x01]),'image/jpeg');
  assert.equal(sent.url,'https://api.openai.com/v1/responses');assert.equal(sent.headers.Authorization,'Bearer test-secret');assert.equal(sent.body.store,false);assert.match(sent.body.input[0].content[1].image_url,/^data:image\/jpeg;base64,/);assert.equal(sent.body.text.format.strict,true);
  assert.equal(result.identification.model,'NW-C20');assert.equal(result.source.verified,false);assert.equal(result.source.provider,'OpenAI Vision (gpt-4o-mini)');
  assert.equal(JSON.stringify(result).includes('test-secret'),false);
});

test('photo identification refuses to claim AI recognition when no provider key is configured',async()=>{
  const scanner=createProductScanner({env:{},fetchImpl:async()=>{throw new Error('not expected');}});
  await assert.rejects(scanner.identifyPhoto(Buffer.from('photo'),'image/jpeg'),error=>error.status===503&&error.code==='VISION_NOT_CONFIGURED');
});

test('photo identification rejects MIME spoofing before calling the vision provider',async()=>{
  let calls=0;const scanner=createProductScanner({env:{OPENAI_API_KEY:'test-secret'},fetchImpl:async()=>{calls++;throw new Error('not expected');}});
  await assert.rejects(scanner.identifyPhoto(Buffer.from('not a jpeg'),'image/jpeg'),error=>error.status===415);
  assert.equal(calls,0);
});

test('scanner API protects lookups, never fetches QR destinations, and exports scoped CSV details',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-scanner-')),remoteCalls=[];
  const app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')},scanner:{env:{},fetchImpl:async url=>{remoteCalls.push(String(url));return new Response(JSON.stringify({code:'NOT_FOUND',items:[]}),{status:404});}}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;
  t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  const unauthorized=await fetch(`${base}/api/scanner/status`);assert.equal(unauthorized.status,401);
  const registration=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Scanner User',email:'scanner@example.com',phone:'+919876543210',password:'scanner-password-123'})});assert.equal(registration.status,201);const cookie=registration.headers.get('set-cookie').split(';')[0];
  const status=await fetch(`${base}/api/scanner/status`,{headers:{cookie}});assert.equal((await status.json()).visionConfigured,false);
  const urlScan=await fetch(`${base}/api/scanner/lookup`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({code:'https://not-fetched.example/product/4006381333931'})});
  assert.equal(urlScan.status,200);const scanData=await urlScan.json();assert.equal(scanData.scanned.destination.hostname,'not-fetched.example');assert.match(scanData.qrWarning,/never opened/i);assert.ok(remoteCalls.every(url=>!url.startsWith('https://not-fetched.example/')));
  const unsafe=await fetch(`${base}/api/scanner/lookup`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({code:'javascript:alert(1)'})});assert.equal(unsafe.status,400);
  const ai=await fetch(`${base}/api/scanner/identify`,{method:'POST',headers:{cookie,'content-type':'image/jpeg'},body:Buffer.from('photo')});assert.equal(ai.status,503);assert.match((await ai.json()).error,/OPENAI_API_KEY/);
  const product={id:'=2+2',name:'=2+2',brand:'Northwind',category:'Electronics',model:'NW-1',barcode:'4006381333931',price:7500,sourceFields:{name:{provider:'UPCitemdb',retrievedAt:'2026-12-01T00:00:00Z'}},sourceRefs:[{provider:'UPCitemdb',url:'https://www.upcitemdb.com/',retrievedAt:'2026-12-01T00:00:00Z',confidence:'medium'}],specifications:{Color:'Black'}};
  const related={id:'plan-1',productId:'=2+2',lender:'SBI',emi:5000,balance:15000,term:4,paid:1,firstDue:'2026-12-02',next:'2027-01-02',nextTime:'09:00'};
  const policy={id:'policy-1',productId:'=2+2',provider:'Northwind Cover',number:'POL-123',premium:1200,expiry:'2027-12-01',fileKey:'policy-file',fileName:'policy.pdf'};
  const document={id:'doc-1',productId:'=2+2',name:'Invoice',type:'Invoice',date:'2026-12-01',fileName:'invoice.pdf'};
  const save=await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({products:[product],documents:[document],emi:[related],insurance:[policy],maintenance:[]})});assert.equal(save.status,200);
  const csv=await fetch(`${base}/api/products/%3D2%2B2/details.csv`,{headers:{cookie}});assert.equal(csv.status,200);assert.match(csv.headers.get('content-type'),/text\/csv/);assert.match(csv.headers.get('content-disposition'),/MyVault_2_2_Details\.csv/);const body=await csv.text();assert.match(body,/Specifications/);assert.match(body,/https:\/\/www\.upcitemdb\.com/);assert.match(body,/SBI/);assert.match(body,/Northwind Cover/);assert.match(body,/invoice\.pdf/);assert.ok(body.includes("'=2+2"),'formula-like values are neutralized for spreadsheet software');
});
