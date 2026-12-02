'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { createJsonStore } = require('./repositories/json-store');
const { createAuthService } = require('./services/auth-service');
const { createProductPdf, safePdfFilename } = require('./services/pdf-service');
const { createProductScanner, IMAGE_LIMIT_BYTES } = require('./services/product-scanner');

const MIME = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon' };

function createApp(options = {}) {
  const settings = { ...config, ...options.config };
  const store = options.store || createJsonStore(settings);
  const auth = createAuthService(store, settings);
  const productScanner = createProductScanner(options.scanner || {});
  const users = auth.users;
  const send = (res,status,body,headers={}) => { res.writeHead(status,{ 'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers }); res.end(JSON.stringify(body)); };
  const readJson = (req, limit=settings.maxJsonBytes) => new Promise((resolve,reject)=>{
    let size=0, chunks=[]; req.on('data',chunk=>{size+=chunk.length;if(size>limit){reject(Object.assign(new Error('Request is too large.'),{status:413}));req.destroy();return;}chunks.push(chunk);});
    req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'));}catch{reject(Object.assign(new Error('Request body must be valid JSON.'),{status:400}));}});req.on('error',reject);
  });
  const readBytes = (req, limit) => new Promise((resolve,reject)=>{
    let size=0,chunks=[];req.on('data',chunk=>{size+=chunk.length;if(size>limit){reject(Object.assign(new Error('File exceeds the 12 MB limit.'),{status:413}));req.destroy();return;}chunks.push(chunk);});
    req.on('end',()=>resolve(Buffer.concat(chunks)));req.on('error',reject);
  });
  function familyOwnerForWorkspace(workspaceId) { return users.find(user=>String(user.familyWorkspaceId||'')===String(workspaceId||''))||null; }
  function ensureFamilyWorkspace(owner) {
    if(!owner.familyWorkspaceId){owner.familyWorkspaceId=crypto.randomUUID();auth.persist();}
    const familyState=store.readVault(owner.familyWorkspaceId);
    if(!familyState.initialized)store.writeVault(owner.familyWorkspaceId,{products:[],documents:[],emi:[],insurance:[],maintenance:[],activity:[],reminders:[30,15,7,0]});
    return owner.familyWorkspaceId;
  }
  function selectedWorkspaceId(user,req) {
    const requested=auth.activeWorkspaceId(req)||user.id;
    if(requested===user.id)return user.id;
    const owner=familyOwnerForWorkspace(requested),authorized=owner&&(owner.id===user.id||(owner.familyMembers||[]).some(member=>member.userId===user.id));
    if(authorized)return requested;
    auth.setActiveWorkspace(req,user.id);return user.id;
  }
  function workspacePermissions(user,req) {
    const id=selectedWorkspaceId(user,req);
    if(id===user.id)return {id,type:'personal',owner:true,canEdit:true,canInvite:false};
    const owner=familyOwnerForWorkspace(id);
    if(!owner)return {id:user.id,type:'personal',owner:true,canEdit:true,canInvite:false};
    if(owner.id===user.id)return {id,type:'family',owner:true,canEdit:true,canInvite:true};
    const member=(owner.familyMembers||[]).find(item=>item.userId===user.id);
    return {id,type:'family',owner:false,canEdit:Boolean(member?.permissions?.edit||member?.canEdit),canInvite:Boolean(member?.permissions?.invite||member?.canInvite)};
  }
  const ownerId = (user,req) => selectedWorkspaceId(user,req);
  function availableWorkspaces(user) {
    const workspaces=[{id:user.id,type:'personal',name:'Personal Vault',ownerName:user.name,ownerEmail:user.email}];
    const ownFamilyId=ensureFamilyWorkspace(user);
    workspaces.push({id:ownFamilyId,type:'family',name:`${user.name}’s Family Vault`,ownerName:user.name,ownerEmail:user.email,role:'owner',canEdit:true,canInvite:true});
    for(const owner of users){if(owner.id===user.id||(owner.familyMembers||[]).every(member=>member.userId!==user.id))continue;const id=ensureFamilyWorkspace(owner),member=owner.familyMembers.find(item=>item.userId===user.id);workspaces.push({id,type:'family',name:`${owner.name}’s Family Vault`,ownerName:owner.name,ownerEmail:owner.email,role:'member',canEdit:Boolean(member?.permissions?.edit||member?.canEdit),canInvite:Boolean(member?.permissions?.invite||member?.canInvite)});}
    return workspaces;
  }
  function activeWorkspaceInfo(user,req) { const id=selectedWorkspaceId(user,req);return availableWorkspaces(user).find(workspace=>workspace.id===id)||{id:user.id,type:'personal',name:'Personal Vault',ownerName:user.name,ownerEmail:user.email}; }
  const scannerAttempts = new Map();
  const scannerLimited = userId => {
    const now = Date.now(), recent = (scannerAttempts.get(userId) || []).filter(at => now - at < 60000);
    if (recent.length >= 12) return true;
    recent.push(now); scannerAttempts.set(userId, recent); return false;
  };
  const validKey = value => /^[a-zA-Z0-9_-]{1,100}$/.test(value);
  const fileContentMatches = (bytes,type) => {
    if(type==='application/pdf')return bytes.length>=5&&bytes.subarray(0,5).toString('ascii')==='%PDF-';
    if(type==='image/jpeg')return bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
    if(type==='image/png')return bytes.length>=8&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    if(type==='image/webp')return bytes.length>=12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP';
    return false;
  };
  const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length<=254;
  const normalizePhone = value => {
    const phone=String(value||'').replace(/[\s().-]/g,'');
    return /^\+[1-9]\d{7,14}$/.test(phone)?phone:'';
  };
  function hasShareableInviteUrl() {
    try {
      const url=new URL(settings.appUrl);
      return url.protocol==='https:'&&!['localhost','127.0.0.1','::1','0.0.0.0'].includes(url.hostname.toLowerCase())&&!url.hostname.toLowerCase().endsWith('.local');
    } catch { return false; }
  }

  async function sendInviteEmail(email, link, ownerName) {
    if (!hasShareableInviteUrl()) return { sent:false, reason:'The invite link points to this computer. Set MYVAULT_APP_URL to your public HTTPS MyVault address before sending it.' };
    if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM) return { sent:false, reason:'Email delivery is not configured. Add RESEND_API_KEY and RESEND_FROM to .env.' };
    try {
      const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({from:process.env.RESEND_FROM,to:[email],subject:`${ownerName} invited you to MyVault`,html:`<p>${escapeHtml(ownerName)} invited you to join their MyVault family vault.</p><p><a href="${escapeHtml(link)}">Join family vault</a></p><p>Open the link, then sign in or create a MyVault account. This one-use invitation expires in 7 days.</p>`})});
      if(!response.ok)return {sent:false,reason:`Email provider returned status ${response.status}. The invite link is still available to copy.`};
      return {sent:true};
    } catch { return {sent:false,reason:'The email provider could not be reached. The invite link is still available to copy.'}; }
  }
  async function sendInviteSms(phone,link,ownerName) {
    const sid=process.env.TWILIO_ACCOUNT_SID,token=process.env.TWILIO_AUTH_TOKEN,from=normalizePhone(process.env.TWILIO_FROM_NUMBER);
    if(!hasShareableInviteUrl())return {sent:false,reason:'The invite link points to this computer. Set MYVAULT_APP_URL to your public HTTPS MyVault address before sending it.'};
    if(!sid||!token||!from)return {sent:false,reason:'SMS delivery is not configured. Add TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_FROM_NUMBER to .env.'};
    try {
      const form=new URLSearchParams({To:phone,From:from,Body:`${ownerName} invited you to join their MyVault family vault. Open this one-use link, then sign in or create an account: ${link} (expires in 7 days).`});
      const response=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`,{method:'POST',headers:{Authorization:`Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,'Content-Type':'application/x-www-form-urlencoded'},body:form,signal:AbortSignal.timeout(10000)});
      const result=await response.json().catch(()=>({}));
      if(!response.ok)return {sent:false,reason:result.message||`SMS provider returned status ${response.status}. The invite link is still available to copy.`};
      return {sent:true};
    } catch { return {sent:false,reason:'The SMS provider could not be reached. The invite link is still available to copy.'}; }
  }
  async function sendPasswordResetEmail(email,link,name) {
    if(!hasShareableInviteUrl())return{sent:false,reason:'Password reset email needs a public HTTPS MYVAULT_APP_URL.'};
    if(!process.env.RESEND_API_KEY||!process.env.RESEND_FROM)return{sent:false,reason:'Password reset email is not configured. Add RESEND_API_KEY and RESEND_FROM to .env.'};
    try{
      const response=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),body:JSON.stringify({from:process.env.RESEND_FROM,to:[email],subject:'Reset your MyVault password',html:`<p>Hello ${escapeHtml(name)},</p><p>Use the link below to reset your MyVault password. It expires in 30 minutes and can be used once.</p><p><a href="${escapeHtml(link)}">Reset password</a></p><p>If you did not request this, you can ignore this message.</p>`})});
      if(!response.ok)return{sent:false,reason:`Email provider returned status ${response.status}.`};return{sent:true};
    }catch{return{sent:false,reason:'The email provider could not be reached.'};}
  }
  const escapeHtml = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  async function handleApi(req,res,url) {
    const p=url.pathname;
    if(req.method==='GET'&&p==='/api/health')return send(res,200,{ok:true,service:'MyVault local API',architecture:'modular-local-v2'});
    if(req.method==='GET'&&p==='/api/scanner/status'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to use the product scanner.'});
      return send(res,200,{visionConfigured:productScanner.visionConfigured(),visionModel:productScanner.visionConfigured()?(process.env.MYVAULT_VISION_MODEL||'gpt-4o-mini'):null,productCodeSources:['UPCitemdb','Open Food Facts'],webSearchConfigured:Boolean(process.env.GOOGLE_CSE_API_KEY&&process.env.GOOGLE_CSE_ID)});
    }
    if(req.method==='POST'&&p==='/api/scanner/lookup'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to look up a product code.'});
      if(scannerLimited(user.id))return send(res,429,{error:'Scanner lookup is busy. Wait a minute and try again.'});
      const body=await readJson(req),code=String(body.code||'').trim();if(!code||code.length>2048)return send(res,400,{error:'Enter a barcode, QR value, model number, serial number, or IMEI under 2048 characters.'});
      const scanned=productScanner.classifyScanContent(code);if(scanned.type==='unsafe-url')return send(res,400,{error:'This QR value uses an unsafe link scheme and was not opened.'});
      const lookup=await productScanner.lookupIdentifier(scanned.type==='url'?(scanned.identifier||''):code);
      return send(res,200,{...lookup,scanned,qrWarning:scanned.type==='url'?'The QR destination was inspected but never opened. Only a product identifier embedded in its URL was searched.':''});
    }
    if(req.method==='POST'&&p==='/api/scanner/search'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to search product catalogs.'});
      if(scannerLimited(user.id))return send(res,429,{error:'Scanner search is busy. Wait a minute and try again.'});
      const body=await readJson(req),query=String(body.query||'').trim();if(query.length<2||query.length>160)return send(res,400,{error:'Enter a product name between 2 and 160 characters.'});
      return send(res,200,await productScanner.searchCatalog(query));
    }
    if(req.method==='POST'&&p==='/api/scanner/identify'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to identify a product photo.'});
      if(scannerLimited(user.id))return send(res,429,{error:'AI scanning is busy. Wait a minute and try again.'});
      const mime=String(req.headers['content-type']||'').split(';')[0].toLowerCase();if(!['image/jpeg','image/png','image/webp'].includes(mime))return send(res,415,{error:'Upload a JPG, PNG or WebP product photo.'});
      const bytes=await readBytes(req,IMAGE_LIMIT_BYTES);if(!bytes.length)return send(res,400,{error:'The uploaded product photo is empty.'});
      const result=await productScanner.identifyPhoto(bytes,mime);return send(res,200,result);
    }
    if(req.method==='GET'&&p==='/api/auth/me'){const user=auth.currentUser(req);return send(res,200,user?{authenticated:true,user:auth.publicUser(user),activeWorkspaceId:selectedWorkspaceId(user,req)}:{authenticated:false});}
    if(req.method==='POST'&&['/api/auth/register','/api/auth/login'].includes(p)){
      const result=await auth.registerOrLogin(req,res,p,await readJson(req));return send(res,result.status,result.body);
    }
    if(req.method==='POST'&&p==='/api/auth/password/forgot'){
      if(auth.limited(req))return send(res,429,{error:'Too many reset attempts. Wait a minute and try again.'});
      const body=await readJson(req),email=String(body.email||'').trim().toLowerCase();if(!validEmail(email))return send(res,400,{error:'Enter a valid email address.'});
      if(!process.env.RESEND_API_KEY||!process.env.RESEND_FROM||!hasShareableInviteUrl())return send(res,503,{error:'Password reset email is not configured. Set RESEND_API_KEY, RESEND_FROM and a public HTTPS MYVAULT_APP_URL in .env.'});
      const genericMessage='If an account exists and email delivery succeeds, a reset link will arrive shortly. If no email arrives, contact the vault administrator.';const reset=auth.createPasswordReset(email);if(!reset)return send(res,200,{ok:true,message:genericMessage});
      const link=`${settings.appUrl.replace(/\/$/,'')}/?reset=${encodeURIComponent(reset.token)}`,delivery=await sendPasswordResetEmail(email,link,reset.user.name);
      if(!delivery.sent){auth.cancelPasswordReset(reset.user.id,reset.token);console.error('MyVault password reset email delivery failed:',delivery.reason);}
      return send(res,200,{ok:true,message:genericMessage});
    }
    if(req.method==='POST'&&p==='/api/auth/password/reset'){
      const body=await readJson(req),result=await auth.resetPassword(String(body.token||''),String(body.password||''));return send(res,result.status,result.body);
    }
    if(req.method==='POST'&&p==='/api/auth/logout'){const result=auth.logout(req,res);return send(res,result.status,result.body);}
    if(req.method==='PUT'&&['/api/auth/profile','/api/auth/password'].includes(p)){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to update your account.'});const body=await readJson(req);
      const result=p.endsWith('/profile')?await auth.updateProfile(user,body):await auth.changePassword(user,body,req,res);return send(res,result.status,result.body);
    }
    if(p==='/api/state'&&(req.method==='GET'||req.method==='PUT')){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to access your vault.'});const id=ownerId(user,req);
      if(req.method==='GET')return send(res,200,{...store.readVault(id),workspaceId:id});
      if(!workspacePermissions(user,req).canEdit)return send(res,403,{error:'The owner has given your account view-only access to this Family Vault.'});
      const body=await readJson(req);for(const key of ['products','documents','emi','insurance','maintenance'])if(body[key]!==undefined&&(!Array.isArray(body[key])||body[key].length>5000||body[key].some(item=>!item||typeof item!=='object'||Array.isArray(item))))return send(res,400,{error:`${key} must be a list of records.`});
      if(body.activity!==undefined&&(!Array.isArray(body.activity)||body.activity.length>5000||body.activity.some(item=>!Array.isArray(item)&&(!item||typeof item!=='object'))))return send(res,400,{error:'activity must be a list of activity entries.'});
      if(body.notifications!==undefined&&(!Array.isArray(body.notifications)||body.notifications.length>5000||body.notifications.some(item=>!item||typeof item!=='object'||Array.isArray(item))))return send(res,400,{error:'notifications must be a list of records.'});
      const state=store.writeVault(id,body);return send(res,200,{ok:true,updatedAt:state.updatedAt,workspaceId:id});
    }
    if(req.method==='GET'&&p==='/api/workspaces'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to view your workspaces.'});
      const workspaces=availableWorkspaces(user);return send(res,200,{workspaces,activeWorkspaceId:selectedWorkspaceId(user,req)});
    }
    if(req.method==='POST'&&p==='/api/workspaces/switch'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to switch workspaces.'});
      const body=await readJson(req),workspaceId=String(body.workspaceId||'');
      const workspace=availableWorkspaces(user).find(item=>item.id===workspaceId);if(!workspace)return send(res,403,{error:'This account does not have access to that workspace.'});
      auth.setActiveWorkspace(req,workspace.id);return send(res,200,{ok:true,activeWorkspaceId:workspace.id,workspace});
    }
    if(p==='/api/search'&&req.method==='GET'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to search your vault.'});
      const query=String(url.searchParams.get('q')||'').trim().slice(0,120).toLocaleLowerCase('en-IN');
      if(query.length<2)return send(res,200,{query,results:[]});
      const terms=query.split(/\s+/).filter(Boolean),state=store.readVault(ownerId(user,req));
      const related=(records,product)=>records.filter(item=>String(item.productId||'')===String(product.id));
      const fields=value=>['id','name','brand','model','category','barcode','serial','serialNumber','imei','seller','sellerContact','purchaseDate','date','price','purchasePrice','warranty','warrantyStart','warrantyDuration','warrantyExpiry','expiry','invoice','invoiceNumber','paymentMethod','transactionId','condition','storeLocation','notes','description','location','fileName','provider','lender','type','number','reference','status'].map(key=>value?.[key]).filter(v=>v!==undefined&&v!==null).join(' ').toLocaleLowerCase('en-IN');
      const results=(state.products||[]).map(product=>{
        const emi=related(state.emi||[],product),insurance=related(state.insurance||[],product),maintenance=related(state.maintenance||[],product);
        const docs=(state.documents||[]).filter(doc=>String(doc.productId||'')===String(product.id)||String(doc.name||'').toLocaleLowerCase('en-IN').includes(String(product.name||'').toLocaleLowerCase('en-IN')));
        const searchable=[fields(product),...emi.map(fields),...insurance.map(fields),...maintenance.map(fields),...docs.map(fields)].join(' ');
        if(!terms.every(term=>searchable.includes(term)))return null;
        const primary=fields(product),score=terms.reduce((sum,term)=>sum+(primary.includes(term)?3:1),0);
        return {product,financing:emi,insurance,maintenance,documents:docs.map(({name,type,date,productId})=>({name,type,date,productId})),score};
      }).filter(Boolean).sort((a,b)=>b.score-a.score||String(a.product.name||'').localeCompare(String(b.product.name||''),'en-IN')).slice(0,20);
      return send(res,200,{query,results});
    }
    const productPdfMatch=p.match(/^\/api\/products\/([^/]+)\/details\.pdf$/);
    if(productPdfMatch&&req.method==='GET'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to download product details.'});
      let productId;try{productId=decodeURIComponent(productPdfMatch[1]);}catch{return send(res,400,{error:'Invalid product ID.'});}
      const vaultId=ownerId(user,req),state=store.readVault(vaultId),product=(state.products||[]).find(item=>String(item.id)===productId);
      if(!product)return send(res,404,{error:'Product not found in this vault.'});
      const related={emi:(state.emi||[]).filter(x=>String(x.productId)===productId),insurance:(state.insurance||[]).filter(x=>String(x.productId)===productId),maintenance:(state.maintenance||[]).filter(x=>String(x.productId)===productId),documents:(state.documents||[]).filter(x=>String(x.productId||'')===productId||(product.name&&String(x.name||'').toLocaleLowerCase('en-IN').includes(String(product.name).toLocaleLowerCase('en-IN'))))};
      const storedImage=product.imageKey&&validKey(String(product.imageKey))?store.readFile(vaultId,String(product.imageKey)):null;
      const pdf=createProductPdf(product,related,storedImage?{bytes:storedImage.bytes,mime:storedImage.metadata.type}:null),filename=safePdfFilename(product.name);
      res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':pdf.length,'Content-Disposition':`attachment; filename="${filename}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});return res.end(pdf);
    }
    const productCsvMatch=p.match(/^\/api\/products\/([^/]+)\/details\.csv$/);
    if(productCsvMatch&&req.method==='GET'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to download product details.'});
      let productId;try{productId=decodeURIComponent(productCsvMatch[1]);}catch{return send(res,400,{error:'Invalid product ID.'});}
      const vaultId=ownerId(user,req),state=store.readVault(vaultId),product=(state.products||[]).find(item=>String(item.id)===productId);if(!product)return send(res,404,{error:'Product not found in this vault.'});
      const rows=[['Section','Field','Value','Source','Retrieved at']],cell=value=>{let text=String(value??'');if(/^[\s]*[=+@\-\t\r]/.test(text))text="'"+text;return `"${text.replace(/"/g,'""')}"`;},add=(section,key,value,provenance)=>{if(value===undefined||value===null||String(value)==='')return;const meta=provenance||product.sourceFields?.[key]||{};rows.push([section,key,value,meta.provider||'User record',meta.retrievedAt||'']);};
      for(const key of ['name','brand','category','subcategory','model','sku','barcode','barcodeFormat','qrInfo','serial','imei','description','technicalSpecifications','productFeatures','imageUrl','condition'])add('Product',key,product[key]);
      for(const [key,value] of Object.entries(product.specifications||{}))add('Specifications',key,value);
      for(const [key,source] of Object.entries(product.sourceFields||{}))add('Field source',key,JSON.stringify(source),source);
      for(const key of ['price','originalPrice','purchaseDate','date','seller','sellerWebsite','orderId','invoiceNumber','paymentMethod','gstDetails','transactionId'])add('Purchase',key,product[key]);
      for(const key of ['warrantyProvider','warrantyDuration','warrantyStart','warranty','warrantyExpiry','warrantyConditions'])add('Warranty',key,product[key]);
      for(const [index,item] of (state.insurance||[]).filter(x=>String(x.productId)===productId).entries())for(const [key,value] of Object.entries(item))if(!['id','productId','fileKey'].includes(key))add(`Insurance ${index+1}`,key,value);
      for(const [index,item] of (state.emi||[]).filter(x=>String(x.productId)===productId).entries())for(const [key,value] of Object.entries(item))if(!['id','productId'].includes(key))add(`EMI ${index+1}`,key,value);
      for(const [index,item] of (state.documents||[]).filter(x=>String(x.productId||'')===productId).entries())for(const key of ['name','label','category','type','date','fileName'])add(`Document ${index+1}`,key,item[key]);
      for(const [index,item] of Object.entries(product.specificationSources||{}))add('Field source',index,JSON.stringify(item),item);
      for(const [index,source] of (product.sourceRefs||[]).entries())add('Source reference',String(index+1),source.url,source);
      const csv='\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n'),filename=safePdfFilename(product.name).replace(/\.pdf$/i,'.csv');
      res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Length':Buffer.byteLength(csv),'Content-Disposition':`attachment; filename="${filename}"`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});return res.end(csv);
    }
    if(p.startsWith('/api/files/')){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to access attachments.'});const key=decodeURIComponent(p.slice('/api/files/'.length));if(!validKey(key))return send(res,400,{error:'Invalid attachment key.'});const id=ownerId(user,req);
      if(req.method==='POST'){
        if(!workspacePermissions(user,req).canEdit)return send(res,403,{error:'The owner has given your account view-only access to this Family Vault.'});
        const type=String(req.headers['content-type']||'application/octet-stream').split(';')[0].toLowerCase();
        if(!['application/pdf','image/jpeg','image/png','image/webp'].includes(type))return send(res,415,{error:'Attach a PDF, JPG, PNG, or WebP file.'});
        const bytes=await readBytes(req,settings.maxFileBytes);if(!bytes.length)return send(res,400,{error:'The uploaded file is empty.'});
        if(!fileContentMatches(bytes,type))return send(res,415,{error:'The file contents do not match the selected PDF or image type.'});
        let fileName='attachment';try{fileName=decodeURIComponent(String(req.headers['x-file-name']||'attachment')).replace(/[\\/\0]/g,'_').slice(0,180)||'attachment';}catch{}
        const metadata={key,fileName,type,size:bytes.length,updatedAt:new Date().toISOString()};store.writeFile(id,key,bytes,metadata);return send(res,200,{ok:true,file:metadata});
      }
      if(req.method==='GET'||req.method==='HEAD'){
        const file=store.readFile(id,key);if(!file)return send(res,404,{error:'Attachment not found.'});
        const name=String(file.metadata.fileName||'attachment').replace(/["\\\r\n]/g,'_'),fallback=name.replace(/[^\x20-\x7e]/g,'_');const disposition=url.searchParams.get('download')==='1'?'attachment':'inline';res.writeHead(200,{'Content-Type':file.metadata.type||'application/octet-stream','Content-Length':file.bytes.length,'Content-Disposition':`${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});return req.method==='HEAD'?res.end():res.end(file.bytes);
      }
      if(req.method==='DELETE'){if(!workspacePermissions(user,req).canEdit)return send(res,403,{error:'The owner has given your account view-only access to this Family Vault.'});store.deleteFile(id,key);return send(res,200,{ok:true});}
      return send(res,405,{error:'Method not allowed.'});
    }
    const invitePreviewMatch=p.match(/^\/api\/family\/invite\/([^/]+)$/);
    if(invitePreviewMatch&&req.method==='GET'){
      let token;try{token=decodeURIComponent(invitePreviewMatch[1]);}catch{return send(res,400,{error:'This invitation link is invalid.'});}
      if(token.length<30||token.length>100)return send(res,400,{error:'This invitation link is invalid.'});
      const hash=crypto.createHash('sha256').update(token).digest('hex'),owner=users.find(u=>(u.familyInvites||[]).some(i=>i.tokenHash===hash)),invite=owner?.familyInvites.find(i=>i.tokenHash===hash);
      if(!owner||!invite)return send(res,404,{error:'This invitation link is invalid.'});
      const status=invite.acceptedAt?'Accepted':invite.rejectedAt?'Rejected':invite.cancelledAt?'Cancelled':Date.parse(invite.expiresAt)<=Date.now()?'Expired':'Pending';
      if(status!=='Pending')return send(res,410,{status,error:`This invitation is ${status.toLowerCase()}.`});
      const inviter=users.find(x=>x.id===invite.invitedBy)||owner,vault=store.readVault(ensureFamilyWorkspace(owner));
      return send(res,200,{invite:{status,inviterName:inviter.name,vaultName:`${owner.name}’s Family Vault`,productCount:(vault.products||[]).length,expiresAt:invite.expiresAt,deliveryMethod:invite.contactType}});
    }
    const shareProductMatch=p.match(/^\/api\/family\/products\/([^/]+)\/share$/);
    if(shareProductMatch&&req.method==='POST'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to share a product.'});if(ownerId(user,req)!==user.id)return send(res,403,{error:'Switch to your Personal Vault before sharing a product.'});
      let productId;try{productId=decodeURIComponent(shareProductMatch[1]);}catch{return send(res,400,{error:'Invalid product ID.'});}
      const personal=store.readVault(user.id),source=(personal.products||[]).find(item=>String(item.id)===productId);if(!source)return send(res,404,{error:'Product not found in your Personal Vault.'});
      const familyId=ensureFamilyWorkspace(user),family=store.readVault(familyId);if((family.products||[]).some(item=>String(item.sourceProductId||'')===productId))return send(res,409,{error:'This product has already been shared to your Family Vault.'});
      const copiedFiles=[];
      const copyFile=key=>{if(!key||!validKey(String(key)))return '';const file=store.readFile(user.id,String(key));if(!file)return '';const nextKey=`shared-${crypto.randomUUID()}`;store.writeFile(familyId,nextKey,file.bytes,{...file.metadata,key:nextKey});copiedFiles.push(nextKey);return nextKey;};
      try{
        const shared=JSON.parse(JSON.stringify(source));shared.id=`family-${crypto.randomUUID()}`;shared.ownerId=familyId;shared.workspaceId=familyId;shared.sourceProductId=productId;shared.sharedAt=new Date().toISOString();shared.sharedBy=user.id;
        if(shared.imageKey){const next=copyFile(shared.imageKey);if(next)shared.imageKey=next;else delete shared.imageKey;}
        const related=(items)=>items.filter(item=>String(item.productId||'')===productId||(items===personal.documents&&String(item.name||'').toLocaleLowerCase('en-IN').includes(String(source.name||'').toLocaleLowerCase('en-IN')))).map(item=>{const copy=JSON.parse(JSON.stringify(item));copy.id=`family-${crypto.randomUUID()}`;copy.productId=shared.id;copy.ownerId=familyId;copy.workspaceId=familyId;if(copy.fileKey){const next=copyFile(copy.fileKey);if(next)copy.fileKey=next;else{delete copy.fileKey;delete copy.fileName;}}return copy;});
        const plans=related(personal.emi||[]),policies=related(personal.insurance||[]),maintenance=related(personal.maintenance||[]),documents=related(personal.documents||[]);
        const nextFamily={...family,products:[...(family.products||[]),shared],emi:[...(family.emi||[]),...plans],insurance:[...(family.insurance||[]),...policies],maintenance:[...(family.maintenance||[]),...maintenance],documents:[...(family.documents||[]),...documents],activity:[...(family.activity||[]),['↗',`${source.name} shared to the Family Vault`,new Date().toLocaleDateString('en-IN'),'blue']]};
        store.writeVault(familyId,nextFamily);return send(res,201,{ok:true,workspaceId:familyId,product:shared});
      }catch(error){for(const key of copiedFiles)try{store.deleteFile(familyId,key);}catch{}return send(res,500,{error:'The product could not be shared. Your Personal Vault was not changed.'});}
    }
    if(p==='/api/family'&&req.method==='GET'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to view the family vault.'});
      const activeId=selectedWorkspaceId(user,req),activeOwner=activeId===user.id?user:familyOwnerForWorkspace(activeId),owner=activeOwner||user;
      if(owner.id!==user.id){const membership=(owner.familyMembers||[]).find(item=>item.userId===user.id);return send(res,200,{role:'member',ownerName:owner.name,ownerEmail:owner.email,workspaceId:owner.familyWorkspaceId,active:activeId===owner.familyWorkspaceId,canEdit:Boolean(membership?.permissions?.edit||membership?.canEdit),canInvite:Boolean(activeId===owner.familyWorkspaceId&&(membership?.permissions?.invite||membership?.canInvite)),members:[],invites:[]});}
      const familyId=ensureFamilyWorkspace(owner),members=(owner.familyMembers||[]).map(m=>({id:m.userId,name:users.find(u=>u.id===m.userId)?.name||m.email,email:m.email,phone:m.phone,joinedAt:m.joinedAt,canInvite:Boolean(m.permissions?.invite||m.canInvite),canEdit:Boolean(m.permissions?.edit||m.canEdit)}));
      const invites=(owner.familyInvites||[]).map(x=>({id:x.id,email:x.email,phone:x.phone,contactType:x.contactType,contact:x.email||x.phone,createdAt:x.createdAt,expiresAt:x.expiresAt,deliveryStatus:x.deliveryStatus,status:x.acceptedAt?'Accepted':x.rejectedAt?'Rejected':x.cancelledAt?'Cancelled':Date.parse(x.expiresAt)<=Date.now()?'Expired':'Pending',inviterName:users.find(member=>member.id===x.invitedBy)?.name||owner.name}));
      return send(res,200,{role:'owner',ownerName:owner.name,workspaceId:familyId,active:activeId===familyId,members,invites,emailDeliveryConfigured:Boolean(process.env.RESEND_API_KEY&&process.env.RESEND_FROM&&hasShareableInviteUrl()),smsDeliveryConfigured:Boolean(process.env.TWILIO_ACCOUNT_SID&&process.env.TWILIO_AUTH_TOKEN&&normalizePhone(process.env.TWILIO_FROM_NUMBER)&&hasShareableInviteUrl())});
    }
    if(p==='/api/family/invites'&&req.method==='POST'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to invite a family member.'});const activeId=selectedWorkspaceId(user,req),owner=activeId===user.id?user:familyOwnerForWorkspace(activeId),membership=owner?.familyMembers?.find(m=>m.userId===user.id),authorized=Boolean(owner&&(user.id===owner.id&&[user.id,user.familyWorkspaceId].includes(activeId)||membership&&(membership.permissions?.invite||membership.canInvite)&&activeId===owner.familyWorkspaceId));if(!authorized)return send(res,403,{error:'Switch to an authorized Family Vault or ask its owner for invite permission.'});ensureFamilyWorkspace(owner);
      const body=await readJson(req),contactType=String(body.channel||body.contactType||'email')==='sms'?'sms':'email',rawContact=String(body.contact||body.email||body.phone||'').trim();
      const email=contactType==='email'?rawContact.toLowerCase():'',phone=contactType==='sms'?normalizePhone(rawContact):'';
      if(contactType==='email'&&!validEmail(email))return send(res,400,{error:'Enter a valid email address.'});
      if(contactType==='sms'&&!phone)return send(res,400,{error:'Enter a phone number in international format, for example +91 98765 43210.'});
      if(email&&email===String(user.email||'').toLowerCase())return send(res,400,{error:'You cannot invite your own account.'});
      const existing=(owner.familyMembers||[]).some(m=>email?String(m.email||'').toLowerCase()===email:phone&&m.phone===phone),pending=(owner.familyInvites||[]).find(i=>(email?String(i.email||'').toLowerCase()===email:i.phone===phone)&&!i.acceptedAt&&!i.rejectedAt&&!i.cancelledAt&&Date.parse(i.expiresAt)>Date.now());
      if(existing)return send(res,409,{error:'That person is already in your family vault.'});
      if(pending)return send(res,409,{error:'There is already an active invitation for that contact.'});
      const token=crypto.randomBytes(32).toString('base64url'),now=Date.now(),invite={id:crypto.randomUUID(),contactType,...(email?{email}:{phone}),invitedBy:user.id,tokenHash:crypto.createHash('sha256').update(token).digest('hex'),createdAt:new Date(now).toISOString(),expiresAt:new Date(now+7*86400000).toISOString(),deliveryStatus:'pending'};
      owner.familyInvites=owner.familyInvites||[];owner.familyInvites.push(invite);auth.persist();const link=`${settings.appUrl.replace(/\/$/,'')}/invite?invite=${encodeURIComponent(token)}`;
      const delivery=contactType==='email'?await sendInviteEmail(email,link,user.name):await sendInviteSms(phone,link,user.name);
      invite.deliveryStatus=delivery.sent?(contactType==='email'?'sent':'sms-sent'):'link-ready';auth.persist();
      return send(res,201,{ok:true,invite:{id:invite.id,email,phone,contactType,contact:email||phone,inviteUrl:link,expiresAt:invite.expiresAt,emailSent:contactType==='email'&&delivery.sent,smsSent:contactType==='sms'&&delivery.sent,deliveryStatus:invite.deliveryStatus,message:delivery.reason||(contactType==='email'?'Invitation email sent.':'Invitation SMS sent.')}});
    }
    if(p==='/api/family/accept'&&req.method==='POST'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in first to accept the family invitation.'});const body=await readJson(req),token=String(body.token||'');if(token.length<30||token.length>100)return send(res,400,{error:'This invite link is invalid.'});
      const hash=crypto.createHash('sha256').update(token).digest('hex');const owner=users.find(u=>(u.familyInvites||[]).some(i=>i.tokenHash===hash));const invite=owner?.familyInvites.find(i=>i.tokenHash===hash);
      if(!owner||!invite||invite.acceptedAt||invite.rejectedAt||invite.cancelledAt||Date.parse(invite.expiresAt)<=Date.now())return send(res,410,{error:'This family invitation has expired, been rejected, or was already used.'});if(invite.email&&String(user.email||'').toLowerCase()!==String(invite.email).toLowerCase())return send(res,403,{error:`Sign in with ${invite.email} to accept this invitation.`});if(user.id===owner.id)return send(res,400,{error:'The vault owner cannot accept their own invite.'});if((owner.familyMembers||[]).some(member=>member.userId===user.id))return send(res,409,{error:'This account already has access to this Family Vault.'});
       const workspaceId=ensureFamilyWorkspace(owner);invite.acceptedAt=new Date().toISOString();invite.acceptedBy=user.id;owner.familyMembers=owner.familyMembers||[];owner.familyMembers.push({userId:user.id,email:user.email,...(invite.phone?{phone:invite.phone}:{}),joinedAt:invite.acceptedAt,permissions:{invite:false,edit:false}});auth.persist();auth.setActiveWorkspace(req,workspaceId);return send(res,200,{ok:true,workspaceId,ownerName:owner.name});
    }
    if(p==='/api/family/reject'&&req.method==='POST'){
      const body=await readJson(req),token=String(body.token||'');if(token.length<30||token.length>100)return send(res,400,{error:'This invite link is invalid.'});
      const hash=crypto.createHash('sha256').update(token).digest('hex'),owner=users.find(u=>(u.familyInvites||[]).some(i=>i.tokenHash===hash)),invite=owner?.familyInvites.find(i=>i.tokenHash===hash);
      if(!owner||!invite)return send(res,404,{error:'This invite link is invalid.'});if(invite.acceptedAt)return send(res,409,{error:'This invitation has already been accepted.'});if(invite.rejectedAt||invite.cancelledAt)return send(res,410,{error:'This invitation has already been declined or cancelled.'});if(Date.parse(invite.expiresAt)<=Date.now())return send(res,410,{error:'This invitation has expired.'});
      invite.rejectedAt=new Date().toISOString();const rejectingUser=auth.currentUser(req);if(rejectingUser)invite.rejectedBy=rejectingUser.id;auth.persist();return send(res,200,{ok:true,status:'Rejected'});
    }
    const memberPermissionMatch=p.match(/^\/api\/family\/members\/([a-f0-9-]+)$/i);
    if(memberPermissionMatch&&req.method==='PATCH'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to manage family permissions.'});const activeId=selectedWorkspaceId(user,req),owner=activeId===user.id?user:familyOwnerForWorkspace(activeId);if(!owner||owner.id!==user.id)return send(res,403,{error:'Only the Family Vault owner can change member permissions.'});
       const member=(owner.familyMembers||[]).find(m=>m.userId===memberPermissionMatch[1]);if(!member)return send(res,404,{error:'Family member not found.'});const body=await readJson(req);if(body.canInvite!==undefined&&typeof body.canInvite!=='boolean'||body.canEdit!==undefined&&typeof body.canEdit!=='boolean'||body.canInvite===undefined&&body.canEdit===undefined)return send(res,400,{error:'Set canInvite or canEdit to true or false.'});
       member.permissions={...(member.permissions||{}),...(body.canInvite===undefined?{}:{invite:body.canInvite}),...(body.canEdit===undefined?{}:{edit:body.canEdit})};if(body.canInvite!==undefined)member.canInvite=body.canInvite;if(body.canEdit!==undefined)member.canEdit=body.canEdit;auth.persist();return send(res,200,{ok:true,member:{id:member.userId,canInvite:Boolean(member.permissions.invite),canEdit:Boolean(member.permissions.edit)}});
    }
    const inviteMatch=p.match(/^\/api\/family\/invites\/([a-f0-9-]+)$/i);
    if(inviteMatch&&req.method==='DELETE'){
      const user=auth.currentUser(req);if(!user)return send(res,401,{error:'Sign in to manage family access.'});const activeId=selectedWorkspaceId(user,req),owner=activeId===user.id?user:familyOwnerForWorkspace(activeId);if(!owner||owner.id!==user.id)return send(res,403,{error:'Only the Family Vault owner can manage invitations.'});const id=inviteMatch[1],invite=(owner.familyInvites||[]).find(i=>i.id===id),member=(owner.familyMembers||[]).find(m=>m.userId===id);if(invite){if(!invite.acceptedAt&&!invite.rejectedAt&&!invite.cancelledAt)invite.cancelledAt=new Date().toISOString();auth.persist();return send(res,200,{ok:true});}if(member){const removedUser=users.find(x=>x.id===member.userId);if(removedUser?.workspaceOwnerId===owner.id)delete removedUser.workspaceOwnerId;owner.familyMembers=owner.familyMembers.filter(m=>m.userId!==id);auth.persist();return send(res,200,{ok:true});}return send(res,404,{error:'Family member or invitation not found.'});
    }
    return send(res,404,{error:'API route not found.'});
  }

  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
    if(url.pathname.startsWith('/api/')){try{return await handleApi(req,res,url);}catch(error){if(!res.headersSent)return send(res,error.status||400,{error:error.message||'The request could not be completed.'});res.destroy();return;}}
    if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end('Method not allowed');}
    let pathname;try{pathname=decodeURIComponent(url.pathname);}catch{res.writeHead(400);return res.end('Bad request');}
    if(pathname==='/'||pathname==='/invite')pathname='/index.html';
    const file=path.resolve(settings.rootDir,`.${pathname}`);if(!file.startsWith(`${settings.rootDir}${path.sep}`)){res.writeHead(403);return res.end('Forbidden');}
    fs.readFile(file,(error,data)=>{if(error){res.writeHead(error.code==='ENOENT'?404:500);return res.end('Not found');}res.writeHead(200,{'Content-Type':MIME[path.extname(file).toLowerCase()]||'application/octet-stream','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'});if(req.method==='HEAD')return res.end();res.end(data);});
  });
  return Object.assign(server,{config:settings,store,auth});
}

module.exports = { createApp };
