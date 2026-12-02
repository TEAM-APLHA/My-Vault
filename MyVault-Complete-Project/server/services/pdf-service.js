'use strict';
const zlib=require('node:zlib');

const cleanText=value=>String(value??'').replace(/₹/g,'INR ').replace(/[–—]/g,'-').replace(/[“”]/g,'"').replace(/[‘’]/g,"'").replace(/•/g,' | ').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^\x20-\x7e]/g,'?').replace(/\s+/g,' ').trim();
const escapePdf=value=>cleanText(value).replace(/([\\()])/g,'\\$1');
const money=value=>`INR ${Number(value||0).toLocaleString('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2})}`;
function wrapText(value,max=86){
  const lines=[];for(const raw of String(value??'').split(/\r?\n/)){let line='';for(const word of cleanText(raw).split(' ')){if(!word)continue;if(line&&line.length+1+word.length>max){lines.push(line);line=word;}else line+=(line?' ':'')+word;}lines.push(line);}
  return lines.length?lines:[''];
}
function parseJpeg(bytes){
  if(bytes.length<4||bytes[0]!==0xff||bytes[1]!==0xd8)return null;let i=2;
  while(i+4<bytes.length){if(bytes[i]!==0xff){i++;continue;}while(bytes[i]===0xff)i++;const marker=bytes[i++];if(marker===0xd9||marker===0xda)break;if(marker===0x01||(marker>=0xd0&&marker<=0xd7))continue;const length=bytes.readUInt16BE(i);if(length<2||i+length>bytes.length)break;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){const height=bytes.readUInt16BE(i+3),width=bytes.readUInt16BE(i+5),components=bytes[i+7];if(width>0&&height>0)return{width,height,components:components===1?1:components===4?4:3,bytes,filter:'DCTDecode'};break;}i+=length;
  }return null;
}
function paeth(a,b,c){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
function parsePng(bytes){
  const signature=Buffer.from([137,80,78,71,13,10,26,10]);if(bytes.length<33||!bytes.subarray(0,8).equals(signature))return null;
  let width=0,height=0,bitDepth=0,colorType=-1,interlace=1,palette=null,transparency=null;const chunks=[];
  for(let at=8;at+12<=bytes.length;){const length=bytes.readUInt32BE(at),type=bytes.toString('ascii',at+4,at+8),start=at+8,end=start+length;if(end+4>bytes.length)return null;const data=bytes.subarray(start,end);if(type==='IHDR'){width=data.readUInt32BE(0);height=data.readUInt32BE(4);bitDepth=data[8];colorType=data[9];interlace=data[12];}else if(type==='IDAT')chunks.push(data);else if(type==='PLTE')palette=data;else if(type==='tRNS')transparency=data;at=end+4;if(type==='IEND')break;}
  const channels=({0:1,2:3,3:1,4:2,6:4})[colorType];if(!width||!height||width*height>5000000||bitDepth!==8||interlace!==0||!channels||!chunks.length)return null;
  if(colorType===3&&(!palette||palette.length%3))return null;
  const compressed=zlib.inflateSync(Buffer.concat(chunks)),stride=width*channels,expected=(stride+1)*height;if(compressed.length<expected)return null;
  const decoded=Buffer.alloc(stride*height),bpp=channels;
  for(let y=0;y<height;y++){const source=y*(stride+1),filter=compressed[source];if(filter>4)return null;for(let x=0;x<stride;x++){const raw=compressed[source+1+x],left=x>=bpp?decoded[y*stride+x-bpp]:0,up=y?decoded[(y-1)*stride+x]:0,upperLeft=y&&x>=bpp?decoded[(y-1)*stride+x-bpp]:0;const predict=filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):filter===4?paeth(left,up,upperLeft):0;decoded[y*stride+x]=(raw+predict)&255;}}
  const rgb=Buffer.alloc(width*height*3);for(let px=0;px<width*height;px++){let r,g,b,a=255,base=px*channels;
    if(colorType===0){r=g=b=decoded[base];}
    else if(colorType===2){r=decoded[base];g=decoded[base+1];b=decoded[base+2];}
    else if(colorType===3){const index=decoded[base],paletteAt=index*3;if(paletteAt+2>=palette.length)return null;r=palette[paletteAt];g=palette[paletteAt+1];b=palette[paletteAt+2];if(transparency&&index<transparency.length)a=transparency[index];}
    else if(colorType===4){r=g=b=decoded[base];a=decoded[base+1];}
    else{r=decoded[base];g=decoded[base+1];b=decoded[base+2];a=decoded[base+3];}
    const toWhite=c=>Math.round((c*a+255*(255-a))/255),out=px*3;rgb[out]=toWhite(r);rgb[out+1]=toWhite(g);rgb[out+2]=toWhite(b);
  }
  return{width,height,components:3,bytes:zlib.deflateSync(rgb),filter:'FlateDecode'};
}
function imageForPdf(bytes,mime){if(!Buffer.isBuffer(bytes))return null;if(mime==='image/jpeg'||mime==='image/jpg')return parseJpeg(bytes);if(mime==='image/png')return parsePng(bytes);return null;}
function productLines(product,{emi=[],insurance=[],documents=[],maintenance=[]}={}){
  const lines=[],field=(label,value)=>{if(value!==undefined&&value!==null&&String(value).trim()!=='')lines.push({text:`${label}: ${value}`});};
  const section=title=>lines.push({kind:'section',text:title});
  section('PRODUCT');field('Name',product.name);field('Brand',product.brand);field('Category',product.category);field('Subcategory',product.subcategory);field('Model',product.model);field('SKU',product.sku);field('Barcode',product.barcode);field('QR information',product.qrInfo);field('Serial number',product.serial||product.serialNumber);field('IMEI',product.imei);field('Condition',product.condition);field('Description',product.description);field('Product image',product.imageName||product.imageUrl);field('Technical specifications',product.technicalSpecifications);
  if(product.specifications&&typeof product.specifications==='object'&&Object.keys(product.specifications).length){section('TECHNICAL SPECIFICATIONS');for(const [key,value] of Object.entries(product.specifications))field(key,value);}
  if(product.productFeatures)field('Features',product.productFeatures);
  section('PURCHASE');field('Purchase date',product.date||product.purchaseDate);const purchasePrice=product.price??product.purchasePrice;field('Purchase price',purchasePrice===''?'':money(purchasePrice));field('Original price / MRP',product.originalPrice==null||product.originalPrice===''?'':money(product.originalPrice));field('Seller',product.seller);field('Seller website',product.sellerWebsite);field('Seller contact',product.sellerContact);field('Store location',product.storeLocation);field('Order ID',product.orderId);field('Invoice number',product.invoiceNumber||product.invoice);field('Payment method',product.paymentMethod);field('GST details',product.gstDetails);field('Transaction ID',product.transactionId);
  section('WARRANTY');field('Provider',product.warrantyProvider);field('Warranty start',product.warrantyStart);field('Warranty duration',product.warrantyDuration);field('Warranty expiry',product.warranty||product.warrantyExpiry);field('Warranty conditions',product.warrantyConditions);
  section('INSURANCE');if(insurance.length)insurance.forEach((x,i)=>{lines.push({text:`Policy ${i+1}`});field('Provider',x.provider);field('Policy number',x.number);field('Coverage',x.type);field('Premium',`${money(x.premium)} / ${x.frequency||'Yearly'}`);field('Policy start',x.startDate);field('Renewal / expiry',x.expiry);field('Document',x.fileName);});else lines.push({text:'No insurance policy saved for this product.'});
  section('EMI / FINANCING');if(emi.length)emi.forEach((x,i)=>{lines.push({text:`Plan ${i+1}`});field('Lender',x.lender);field('Purchase total',x.purchaseTotal==null?'':money(x.purchaseTotal));field('Down payment',x.downPayment==null?'':money(x.downPayment));field('Loan amount',x.loanAmount==null?'':money(x.loanAmount));field('Monthly installment',money(x.emi));field('Interest rate (APR)',x.apr==null?'':`${x.apr}%`);field('Installments',`${Number(x.paid||0)} paid of ${Number(x.term||0)}`);field('Remaining balance',money(x.balance));field('First due date',x.firstDue);field('Next payment',x.next);field('Payment due time (IST)',x.nextTime);field('Payment reference',x.reference);});else lines.push({text:'No EMI plan saved for this product.'});
  section('RELATED DOCUMENTS');if(documents.length)documents.forEach(doc=>{field(doc.type||'Document',doc.name);field('Date',doc.date);});else lines.push({text:'No related documents saved.'});
  const sourceFields=product.sourceFields&&typeof product.sourceFields==='object'?Object.entries(product.sourceFields):[];if(sourceFields.length){section('FIELD-BY-FIELD SOURCES');sourceFields.forEach(([key,source])=>{field('Field',key);field('Provider',source.provider);field('Source URL',source.url);field('Retrieved',source.retrievedAt);field('Confidence',source.confidence);field('Verification',source.verified?'User-confirmed':'Unverified suggestion');});}
  const sources=Array.isArray(product.sourceRefs)?product.sourceRefs:[];if(sources.length){section('PRODUCT INFORMATION SOURCES');sources.forEach((source,i)=>{lines.push({text:`Source ${i+1}: ${source.provider||'Source'}`});field('URL',source.url);field('Retrieved',source.retrievedAt);field('Confidence',source.confidence);field('Verification',source.verified?'User-confirmed':'Unverified; review before relying on this field');});}
  if(Array.isArray(product.scanHistory)&&product.scanHistory.length){section('SCAN HISTORY');product.scanHistory.slice(-10).forEach((entry,i)=>{field(`Scan ${i+1}`,`${entry.method||'Scanner'} · ${entry.scannedAt||''}`);field('Decoded value',entry.value);});}
  if(maintenance.length){section('MAINTENANCE');maintenance.forEach((x,i)=>{lines.push({text:`Service ${i+1}`});field('Date',x.date);field('Provider',x.provider);field('Cost',money(x.cost));field('Notes',x.notes);});}
  if(product.notes){section('NOTES');for(const text of wrapText(product.notes,86))lines.push({text});}
  return lines;
}
function createProductPdf(product,related={},imageAttachment=null){
  const logical=productLines(product,related),pages=[];let page=[];
  for(const item of logical){if(item.kind==='section'&&page.length>31){pages.push(page);page=[];}const pieces=wrapText(item.text,90);for(const text of pieces){if(page.length>=32){pages.push(page);page=[];}page.push({...item,text});}}
  if(page.length||!pages.length)pages.push(page);
  const objects=[null],add=value=>{objects.push(Buffer.isBuffer(value)?value:Buffer.from(value,'binary'));return objects.length-1;};
  const catalogId=add(''),pagesId=add(''),regularFontId=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),boldFontId=add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');
  const image=imageForPdf(imageAttachment?.bytes,imageAttachment?.mime),imageColorSpace=image?.components===1?'/DeviceGray':image?.components===4?'/DeviceCMYK':'/DeviceRGB',imageId=image?add(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace ${imageColorSpace} /BitsPerComponent 8 /Filter /${image.filter} /Length ${image.bytes.length} >>\nstream\n`,'ascii'),image.bytes,Buffer.from('\nendstream','ascii')])):0;
  const pageIds=[],contentIds=[];for(let i=0;i<pages.length;i++){pageIds.push(add(''));contentIds.push(add(''));}
  objects[catalogId]=Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`,'ascii');objects[pagesId]=Buffer.from(`<< /Type /Pages /Kids [${pageIds.map(id=>`${id} 0 R`).join(' ')}] /Count ${pages.length} >>`,'ascii');
  const pageStream=(items,pageIndex)=>{
    const ops=['q','1 1 1 rg','0 0 595 842 re f','Q','q','0.09 0.15 0.28 rg','0 742 595 100 re f','Q'];
    const text=(value,x,y,size,bold,color='0.12 0.17 0.27')=>ops.push(`BT /${bold?'F2':'F1'} ${size} Tf ${color} rg ${x} ${y} Td (${escapePdf(value)}) Tj ET`);
    text('MYVAULT  |  YOUR PERSONAL PRODUCT VAULT',42,812,8,true,'0.78 0.84 1');text('PRODUCT DETAILS',42,784,20,true,'1 1 1');text(cleanText(product.name||'Product'),42,760,11,false,'0.91 0.93 0.98');
    if(image&&pageIndex===0){const boxW=80,boxH=72,scale=Math.min(boxW/image.width,boxH/image.height),w=image.width*scale,h=image.height*scale,x=500-w,y=754+(boxH-h)/2;ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /Im0 Do Q`);}
    let y=716;for(const item of items){if(item.kind==='section'){y-=5;text(item.text.toUpperCase(),42,y,9,true,'0.27 0.34 0.55');y-=4;ops.push(`q 0.87 0.89 0.94 RG 42 ${y} m 553 ${y} l S Q`);y-=13;}else{text(item.text,48,y,9,false);y-=13;}}
    text(`Generated ${new Date().toISOString().slice(0,10)}  |  Page ${pageIndex+1} of ${pages.length}`,42,24,8,false,'0.45 0.49 0.57');
    return Buffer.from(ops.join('\n'),'ascii');
  };
  for(let i=0;i<pages.length;i++){
    const content=pageStream(pages[i],i);objects[contentIds[i]]=Buffer.concat([Buffer.from(`<< /Length ${content.length} >>\nstream\n`,'ascii'),content,Buffer.from('\nendstream','ascii')]);
    const xobject=image&&i===0?` /XObject << /Im0 ${imageId} 0 R >>`:'';
    objects[pageIds[i]]=Buffer.from(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${regularFontId} 0 R /F2 ${boldFontId} 0 R >>${xobject} >> /Contents ${contentIds[i]} 0 R >>`,'ascii');
  }
  const chunks=[Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n','binary')],offsets=[0];let offset=chunks[0].length;
  for(let i=1;i<objects.length;i++){const obj=Buffer.concat([Buffer.from(`${i} 0 obj\n`,'ascii'),objects[i],Buffer.from('\nendobj\n','ascii')]);offsets[i]=offset;chunks.push(obj);offset+=obj.length;}
  const xrefOffset=offset,xref=[`xref\n0 ${objects.length}\n0000000000 65535 f \n`];for(let i=1;i<objects.length;i++)xref.push(`${String(offsets[i]).padStart(10,'0')} 00000 n \n`);chunks.push(Buffer.from(xref.join('')+`trailer\n<< /Size ${objects.length} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,'ascii'));
  return Buffer.concat(chunks);
}
function safePdfFilename(name){const slug=cleanText(name).replace(/[^a-z0-9]+/gi,'_').replace(/^_+|_+$/g,'').slice(0,90)||'Product';return`MyVault_${slug}_Details.pdf`;}

module.exports={createProductPdf,safePdfFilename};
