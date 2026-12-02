'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createApp } = require('../server/app');

test('a newly registered account can sign out and sign back in with the same credentials',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-login-cycle-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;
  t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  async function post(route,body,cookie){return fetch(`${base}${route}`,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});}
  const credentials={name:'Login Cycle',email:'login-cycle@example.com',phone:'+919876543210',password:'known-login-password-123'};
  const registered=await post('/api/auth/register',credentials);assert.equal(registered.status,201,'registration succeeds and establishes the first session');
  const registrationCookie=registered.headers.get('set-cookie').split(';')[0],initialState=await fetch(`${base}/api/state`,{headers:{cookie:registrationCookie}});assert.equal(initialState.status,200);assert.deepEqual((await initialState.json()).products,[]);
  const logout=await post('/api/auth/logout',{},registrationCookie);assert.equal(logout.status,200);
  const signedOut=await fetch(`${base}/api/auth/me`,{headers:{cookie:registrationCookie}});assert.equal((await signedOut.json()).authenticated,false,'logout invalidates the server session');
  const login=await post('/api/auth/login',{email:'LOGIN-CYCLE@example.com',password:credentials.password});assert.equal(login.status,200,'the exact password used at registration works after logout');
  const loginCookie=login.headers.get('set-cookie').split(';')[0],me=await fetch(`${base}/api/auth/me`,{headers:{cookie:loginCookie}});assert.equal((await me.json()).user.email,credentials.email);
  const restoredState=await fetch(`${base}/api/state`,{headers:{cookie:loginCookie}});assert.equal(restoredState.status,200);assert.deepEqual((await restoredState.json()).products,[]);
});

test('login throttling counts failed passwords per email and does not block other accounts or registration',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-login-throttle-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;
  t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  async function post(route,body){return fetch(`${base}${route}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});}
  const password='known-login-password-123';
  for(const [name,email] of [['Throttle A','throttle-a@example.com'],['Throttle B','throttle-b@example.com']]){const created=await post('/api/auth/register',{name,email,phone:'+919876543210',password});assert.equal(created.status,201);}
  for(let i=0;i<10;i++){const wrong=await post('/api/auth/login',{email:'throttle-a@example.com',password:`wrong-password-${i}`});assert.equal(wrong.status,401,'each incorrect password is counted against this account');}
  const blocked=await post('/api/auth/login',{email:'throttle-a@example.com',password});assert.equal(blocked.status,429,'only the repeatedly targeted email enters the short cooldown');
  const unrelated=await post('/api/auth/login',{email:'throttle-b@example.com',password});assert.equal(unrelated.status,200,'failures for another account do not block this account');
  const anotherRegistration=await post('/api/auth/register',{name:'Throttle C',email:'throttle-c@example.com',phone:'+919876543212',password});assert.equal(anotherRegistration.status,201,'sign-in failures do not block a new account registration');
});

test('local API supports accounts, vault records, private files, preferences and family sharing', async t => {
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-test-'));
  const app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));
  const address=app.address(),base=`http://127.0.0.1:${address.port}`;
  t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  async function register(name,email,phone='+919876543210'){const r=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name,email,phone,password:'vault-password-123'})});const body=await r.json();assert.equal(r.status,201);return{cookie:r.headers.get('set-cookie').split(';')[0],user:body.user};}
  const health=await fetch(`${base}/api/health`);assert.equal(health.status,200);assert.equal((await health.json()).architecture,'modular-local-v2');
  const privateState=await fetch(`${base}/api/state`);assert.equal(privateState.status,401,'vault data requires a signed-in account');
  const owner=await register('Owner','owner@example.com');
  const initial=await fetch(`${base}/api/state`,{headers:{cookie:owner.cookie}});const initialState=await initial.json();assert.equal(initialState.initialized,true,'registration creates an explicit empty Personal Vault');assert.deepEqual(initialState.products,[]);assert.deepEqual(initialState.documents,[]);assert.deepEqual(initialState.notifications,[]);
  const vault={products:[{id:123,name:'Laptop',brand:'Northwind',category:'Electronics',model:'NW-14X',serial:'SERIAL-ALPHA',imei:'123456789012345',price:200000,date:'2025-02-14',warranty:'2027-02-14',seller:'Example Store',notes:'Main work computer'}],documents:[{id:'d1',productId:123,name:'Laptop receipt',type:'Purchase invoice',date:'2025-02-14',fileKey:'doc-d1',fileName:'Laptop receipt.pdf'}],emi:[{id:'e1',productId:123,lender:'Example Bank',emi:10000,term:12,paid:2,balance:100000,next:'2026-12-30',nextTime:'09:00'}],insurance:[{id:'i1',productId:123,provider:'Example Cover',number:'POL-100',type:'Accidental cover',premium:1200,expiry:'2027-02-14'}],maintenance:[{id:'m1',productId:123,cost:500}],reminders:[30,15,7,0]};
  const saved=await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify(vault)});assert.equal(saved.status,200);
  const loaded=await fetch(`${base}/api/state`,{headers:{cookie:owner.cookie}});assert.deepEqual((await loaded.json()).maintenance.map(({id,productId,cost})=>({id,productId,cost})),vault.maintenance);
  const search=await fetch(`${base}/api/search?q=nw-14`,{headers:{cookie:owner.cookie}});assert.equal(search.status,200);const matches=(await search.json()).results;assert.equal(matches.length,1);assert.equal(matches[0].product.serial,'SERIAL-ALPHA');assert.equal(matches[0].financing[0].lender,'Example Bank');
  const serialSearch=await fetch(`${base}/api/search?q=serial-alpha`,{headers:{cookie:owner.cookie}});assert.equal((await serialSearch.json()).results.length,1);
  const searchOther=await register('Search Other','search-other@example.com');const privateSearch=await fetch(`${base}/api/search?q=nw-14`,{headers:{cookie:searchOther.cookie}});assert.equal((await privateSearch.json()).results.length,0,'search must stay within the signed-in vault');
  const bytes=Buffer.from('%PDF-1.4 MyVault test attachment');
  const spoofedImage=await fetch(`${base}/api/files/doc-spoof`,{method:'POST',headers:{cookie:owner.cookie,'content-type':'image/png'},body:Buffer.from('not a png')});assert.equal(spoofedImage.status,415,'uploaded image MIME must match its actual file signature');
  const upload=await fetch(`${base}/api/files/doc-d1`,{method:'POST',headers:{cookie:owner.cookie,'content-type':'application/pdf','x-file-name':encodeURIComponent('receipt.pdf')},body:bytes});assert.equal(upload.status,200);
  const download=await fetch(`${base}/api/files/doc-d1`,{headers:{cookie:owner.cookie}});assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);assert.match(download.headers.get('content-disposition'),/receipt\.pdf/);
  const originalDownload=await fetch(`${base}/api/files/doc-d1?download=1`,{headers:{cookie:owner.cookie}});assert.equal(originalDownload.status,200);assert.match(originalDownload.headers.get('content-disposition'),/^attachment/i);assert.equal(originalDownload.headers.get('content-type'),'application/pdf');assert.deepEqual(Buffer.from(await originalDownload.arrayBuffer()),bytes);
  const originalHead=await fetch(`${base}/api/files/doc-d1?download=1`,{method:'HEAD',headers:{cookie:owner.cookie}});assert.equal(originalHead.status,200);assert.match(originalHead.headers.get('content-disposition'),/^attachment/i);
  const pdf=await fetch(`${base}/api/products/123/details.pdf`,{headers:{cookie:owner.cookie}});assert.equal(pdf.status,200);assert.equal(pdf.headers.get('content-type'),'application/pdf');assert.match(pdf.headers.get('content-disposition'),/attachment; filename="MyVault_Laptop_Details\.pdf"/);const pdfBytes=Buffer.from(await pdf.arrayBuffer());assert.equal(pdfBytes.subarray(0,8).toString('ascii'),'%PDF-1.4');assert.ok(pdfBytes.includes(Buffer.from('SERIAL-ALPHA')));assert.ok(pdfBytes.includes(Buffer.from('Example Bank')));
  const other=await register('Other','other@example.com');const isolated=await fetch(`${base}/api/files/doc-d1`,{headers:{cookie:other.cookie}});assert.equal(isolated.status,404,'attachments must not leak across accounts');
  const profile=await fetch(`${base}/api/auth/profile`,{method:'PUT',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({name:'Owner Two',settings:{theme:'dark',warrantyReminders:[30,7],emailNotifications:true}})});assert.equal(profile.status,200);assert.equal((await profile.json()).user.settings.theme,'dark');
  const password=await fetch(`${base}/api/auth/password`,{method:'PUT',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({currentPassword:'vault-password-123',newPassword:'vault-password-456'})});assert.equal(password.status,200);owner.cookie=password.headers.get('set-cookie').split(';')[0];
  const invite=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({email:'member@example.com'})});assert.equal(invite.status,201);const invitation=(await invite.json()).invite;assert.equal(invitation.emailSent,false);assert.match(invitation.inviteUrl,/invite=/);
  const token=new URL(invitation.inviteUrl).searchParams.get('invite'),preview=await fetch(`${base}/api/family/invite/${token}`);assert.equal(preview.status,200);assert.equal((await preview.json()).invite.productCount,0,'the Family Vault starts separate from personal products');
  const duplicate=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({email:'MEMBER@example.com'})});assert.equal(duplicate.status,409,'active duplicate invites are blocked case-insensitively');
  const member=await register('Member','member@example.com');
  const accept=await fetch(`${base}/api/family/accept`,{method:'POST',headers:{cookie:member.cookie,'content-type':'application/json'},body:JSON.stringify({token})});assert.equal(accept.status,200);
  const memberEmpty=await fetch(`${base}/api/state`,{headers:{cookie:member.cookie}});assert.equal((await memberEmpty.json()).products.length,0,'joining must not expose the owner’s Personal Vault');
  const ownerPersonal=await fetch(`${base}/api/state`,{headers:{cookie:owner.cookie}});assert.equal((await ownerPersonal.json()).products[0].name,'Laptop','the owner keeps their private product');
  const share=await fetch(`${base}/api/family/products/123/share`,{method:'POST',headers:{cookie:owner.cookie}});assert.equal(share.status,201,'the owner explicitly shares a selected product');
  const sharedResponse=await fetch(`${base}/api/state`,{headers:{cookie:member.cookie}}),sharedState=await sharedResponse.json();assert.equal(sharedState.products.length,1);assert.equal(sharedState.products[0].name,'Laptop');assert.notEqual(sharedState.products[0].id,123,'the Family Vault copy has an independent record ID');
  const sharedFileKey=sharedState.documents[0].fileKey;assert.ok(sharedFileKey);const sharedFile=await fetch(`${base}/api/files/${encodeURIComponent(sharedFileKey)}`,{headers:{cookie:member.cookie}});assert.equal(sharedFile.status,200,'a member can download a file linked to a shared product');assert.deepEqual(Buffer.from(await sharedFile.arrayBuffer()),bytes);
  const editDenied=await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie:member.cookie,'content-type':'application/json'},body:JSON.stringify(sharedState)});assert.equal(editDenied.status,403,'family members start with view-only access');
  const family=await fetch(`${base}/api/family`,{headers:{cookie:owner.cookie}}),familyData=await family.json(),memberId=familyData.members[0].id;assert.equal(familyData.invites.find(x=>x.id===invitation.id).status,'Accepted');
  const deniedMemberInvite=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie:member.cookie,'content-type':'application/json'},body:JSON.stringify({email:'reject@example.com'})});assert.equal(deniedMemberInvite.status,403,'members need explicit invite permission');
  const allowInvites=await fetch(`${base}/api/family/members/${memberId}`,{method:'PATCH',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({canInvite:true,canEdit:true})});assert.equal(allowInvites.status,200);
  const editAllowed=await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie:member.cookie,'content-type':'application/json'},body:JSON.stringify(sharedState)});assert.equal(editAllowed.status,200,'the owner can grant edit permission for the Family Vault');
  const memberInvite=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie:member.cookie,'content-type':'application/json'},body:JSON.stringify({email:'reject@example.com'})});assert.equal(memberInvite.status,201,'authorized members may invite');const rejectedToken=new URL((await memberInvite.json()).invite.inviteUrl).searchParams.get('invite');
  const rejectedPreview=await fetch(`${base}/api/family/invite/${rejectedToken}`);assert.equal(rejectedPreview.status,200);assert.equal((await rejectedPreview.json()).invite.inviterName,'Member');
  const reject=await fetch(`${base}/api/family/reject`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:rejectedToken})});assert.equal(reject.status,200);
  const rejectedAgain=await fetch(`${base}/api/family/invite/${rejectedToken}`);assert.equal(rejectedAgain.status,410);assert.equal((await rejectedAgain.json()).status,'Rejected');
  const expiredInvite=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie:owner.cookie,'content-type':'application/json'},body:JSON.stringify({email:'expired@example.com'})});assert.equal(expiredInvite.status,201);const expired=(await expiredInvite.json()).invite,expiredToken=new URL(expired.inviteUrl).searchParams.get('invite'),ownerRecord=app.auth.users.find(x=>x.id===owner.user.id);ownerRecord.familyInvites.find(x=>x.id===expired.id).expiresAt=new Date(Date.now()-1000).toISOString();app.auth.persist();const expiredPreview=await fetch(`${base}/api/family/invite/${expiredToken}`);assert.equal(expiredPreview.status,410);assert.equal((await expiredPreview.json()).status,'Expired');
  const revoke=await fetch(`${base}/api/family/invites/${memberId}`,{method:'DELETE',headers:{cookie:owner.cookie}});assert.equal(revoke.status,200);
  const revokedState=await fetch(`${base}/api/state`,{headers:{cookie:member.cookie}});assert.equal((await revokedState.json()).products.length,0,'revoking a member must remove access to the shared vault');
  const privateFile=await fetch(`${base}/api/files/doc-d1`,{headers:{cookie:member.cookie}});assert.equal(privateFile.status,404,'a revoked member must not retain file access');
  const oldPassword=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'owner@example.com',password:'vault-password-123'})});assert.equal(oldPassword.status,401);
  const newPassword=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'OWNER@example.com',password:'vault-password-456'})});assert.equal(newPassword.status,200,'repeat login accepts case-insensitive email addresses');const repeatCookie=newPassword.headers.get('set-cookie').split(';')[0];
  const duplicateAccount=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Duplicate',email:'OWNER@EXAMPLE.COM',phone:'+919876543210',password:'vault-password-123'})});assert.equal(duplicateAccount.status,409);
  const restarted=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});await new Promise(resolve=>restarted.listen(0,'127.0.0.1',resolve));t.after(async()=>new Promise(resolve=>restarted.close(resolve)));const afterRestart=await fetch(`http://127.0.0.1:${restarted.address().port}/api/state`,{headers:{cookie:repeatCookie}});assert.equal(afterRestart.status,200,'the HttpOnly session remains valid after a server restart');
});

test('new profiles are empty and remain isolated when real accounts switch and refresh',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-accounts-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});
  await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));let base=`http://127.0.0.1:${app.address().port}`;
  t.after(async()=>{if(app.listening)await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  async function post(path,body,cookie){return fetch(`${base}${path}`,{method:'POST',headers:{'content-type':'application/json',...(cookie?{cookie}:{})},body:JSON.stringify(body)});}
  async function register(name,email,phone){const response=await post('/api/auth/register',{name,email,phone,password:'myvault-account-password-123'});assert.equal(response.status,201);const data=await response.json();return{cookie:response.headers.get('set-cookie').split(';')[0],user:data.user};}
  const missingPhone=await post('/api/auth/register',{name:'No Phone',email:'no-phone@example.com',password:'myvault-account-password-123'});assert.equal(missingPhone.status,400,'registration requires a valid phone number');
  const invalidPhone=await post('/api/auth/register',{name:'Bad Phone',email:'bad-phone@example.com',phone:'12-34',password:'myvault-account-password-123'});assert.equal(invalidPhone.status,400);
  const accountA=await register('Account A','account-a@example.com','98765 43210');assert.equal(accountA.user.phone,'+919876543210');
  const initialA=await fetch(`${base}/api/state`,{headers:{cookie:accountA.cookie}}),blankA=await initialA.json();for(const key of ['products','documents','emi','insurance','maintenance','notifications','activity'])assert.deepEqual(blankA[key],[],`Account A starts without ${key}`);
  const workspacesA=await fetch(`${base}/api/workspaces`,{headers:{cookie:accountA.cookie}}),workspaceListA=await workspacesA.json();assert.equal(workspaceListA.workspaces.filter(item=>item.type==='personal').length,1);const familyA=workspaceListA.workspaces.find(item=>item.type==='family');
  const productA=[{id:'a-1',name:'ALPHAONLY A item 1'},{id:'a-2',name:'ALPHAONLY A item 2'},{id:'a-3',name:'ALPHAONLY A item 3'}];
  const savedA=await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie:accountA.cookie,'content-type':'application/json'},body:JSON.stringify({products:productA,documents:[{id:'a-doc',name:'ALPHAONLY receipt',fileKey:'a-file'}],activity:[['＋','Added a private record','Today','blue']]})});assert.equal(savedA.status,200,'legacy activity entries remain saveable');
  const uploadedA=await fetch(`${base}/api/files/a-file`,{method:'POST',headers:{cookie:accountA.cookie,'content-type':'application/pdf','x-file-name':'private-receipt.pdf'},body:Buffer.from('%PDF-1.4 private account A attachment')});assert.equal(uploadedA.status,200);
  const afterSaveA=await fetch(`${base}/api/state`,{headers:{cookie:accountA.cookie}}),storedA=await afterSaveA.json();assert.equal(storedA.products[0].ownerId,accountA.user.id);assert.equal(storedA.products[0].workspaceId,accountA.user.id);
  const accountB=await register('Account B','account-b@example.com','+919876543211');const stolenWorkspace=await post('/api/workspaces/switch',{workspaceId:familyA.id},accountB.cookie);assert.equal(stolenWorkspace.status,403,'Account B cannot select Account A’s Family Vault');
  const blankB=await (await fetch(`${base}/api/state`,{headers:{cookie:accountB.cookie}})).json();assert.deepEqual(blankB.products,[]);assert.deepEqual(blankB.documents,[]);assert.deepEqual(blankB.notifications,[]);
  const productB=[{id:'b-1',name:'Account B item 1'},{id:'b-2',name:'Account B item 2'}];
  await fetch(`${base}/api/state`,{method:'PUT',headers:{cookie:accountB.cookie,'content-type':'application/json'},body:JSON.stringify({products:productB})});
  const loginA=await post('/api/auth/login',{email:'account-a@example.com',password:'myvault-account-password-123'});assert.equal(loginA.status,200);const switchedToA=loginA.headers.get('set-cookie').split(';')[0];assert.equal((await (await fetch(`${base}/api/state`,{headers:{cookie:switchedToA}})).json()).products.length,3);
  const loginB=await post('/api/auth/login',{email:'account-b@example.com',password:'myvault-account-password-123'});assert.equal(loginB.status,200);const switchedToB=loginB.headers.get('set-cookie').split(';')[0],stateB=await (await fetch(`${base}/api/state`,{headers:{cookie:switchedToB}})).json();assert.equal(stateB.products.length,2);assert.equal(stateB.documents.length,0);
  const privateProduct=await fetch(`${base}/api/products/a-1/details.pdf`,{headers:{cookie:switchedToB}});assert.equal(privateProduct.status,404,'Account B cannot request Account A product details by ID');
  const privateFile=await fetch(`${base}/api/files/a-file`,{headers:{cookie:switchedToB}});assert.equal(privateFile.status,404,'Account B cannot download Account A attachments');
  const privateCsv=await fetch(`${base}/api/products/a-1/details.csv`,{headers:{cookie:switchedToB}});assert.equal(privateCsv.status,404,'Account B cannot export Account A product details');
  const privateSearch=await fetch(`${base}/api/search?q=ALPHAONLY`,{headers:{cookie:switchedToB}});assert.deepEqual((await privateSearch.json()).results,[],'search only returns the active account’s records');
  const list=await fetch(`${base}/api/workspaces`,{headers:{cookie:switchedToB}}),workspaceData=await list.json(),familySpace=workspaceData.workspaces.find(item=>item.type==='family');
  const familySwitch=await post('/api/workspaces/switch',{workspaceId:familySpace.id},switchedToB);assert.equal(familySwitch.status,200);
  const me=await fetch(`${base}/api/auth/me`,{headers:{cookie:switchedToB}});assert.equal((await me.json()).activeWorkspaceId,familySpace.id,'the active workspace survives page refresh');
  const restarted=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..')}});await new Promise(resolve=>restarted.listen(0,'127.0.0.1',resolve));t.after(async()=>{if(restarted.listening)await new Promise(resolve=>restarted.close(resolve));});base=`http://127.0.0.1:${restarted.address().port}`;
  const afterRefresh=await fetch(`${base}/api/state`,{headers:{cookie:switchedToB}});assert.equal((await afterRefresh.json()).products.length,0,'refresh restores the selected Family Vault, which is independent and empty');
  const backToPersonal=await post('/api/workspaces/switch',{workspaceId:accountB.user.id},switchedToB);assert.equal(backToPersonal.status,200);const restoredPersonal=await fetch(`${base}/api/state`,{headers:{cookie:switchedToB}});assert.equal((await restoredPersonal.json()).products.length,2,'switching back restores Account B’s own records');
});

test('password reset sends a one-use expiring Resend link and accepts a new password',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-reset-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..'),appUrl:'https://myvault.example'}});await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  const originalFetch=globalThis.fetch,old={key:process.env.RESEND_API_KEY,from:process.env.RESEND_FROM};process.env.RESEND_API_KEY='re_test_key';process.env.RESEND_FROM='MyVault <myvault@example.com>';let sentPayload;
  globalThis.fetch=async(url,options)=>{if(String(url).startsWith('http://127.0.0.1:'))return originalFetch(url,options);assert.equal(url,'https://api.resend.com/emails');sentPayload=JSON.parse(options.body);return new Response(JSON.stringify({id:'email_test'}),{status:200,headers:{'content-type':'application/json'}});};
  try{
    const register=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Reset User',email:'reset@example.com',phone:'+919876543210',password:'before-reset-123'})});assert.equal(register.status,201);
    const forgot=await fetch(`${base}/api/auth/password/forgot`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'RESET@example.com'})});assert.equal(forgot.status,200);assert.match(sentPayload.html,/reset=/);const token=decodeURIComponent(sentPayload.html.match(/reset=([^"&]+)/)[1]);
    const reset=await fetch(`${base}/api/auth/password/reset`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,password:'after-reset-456'})});assert.equal(reset.status,200);
    const reused=await fetch(`${base}/api/auth/password/reset`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token,password:'after-reset-789'})});assert.equal(reused.status,400,'a reset token can only be used once');
    const secondRequest=await fetch(`${base}/api/auth/password/forgot`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'reset@example.com'})});assert.equal(secondRequest.status,200);const expiredToken=decodeURIComponent(sentPayload.html.match(/reset=([^"&]+)/)[1]),resetUser=app.auth.users.find(x=>x.email==='reset@example.com');resetUser.passwordResetTokens[0].expiresAt=new Date(Date.now()-1000).toISOString();app.auth.persist();const expired=await fetch(`${base}/api/auth/password/reset`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({token:expiredToken,password:'another-password-123'})});assert.equal(expired.status,400,'expired reset links cannot be used');
    const login=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'reset@example.com',password:'after-reset-456'})});assert.equal(login.status,200);
  }finally{globalThis.fetch=originalFetch;if(old.key===undefined)delete process.env.RESEND_API_KEY;else process.env.RESEND_API_KEY=old.key;if(old.from===undefined)delete process.env.RESEND_FROM;else process.env.RESEND_FROM=old.from;}
});

test('password reset reports missing real email configuration without claiming delivery',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-unconfigured-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..'),appUrl:'https://myvault.example'}});await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  const oldKey=process.env.RESEND_API_KEY,oldFrom=process.env.RESEND_FROM;delete process.env.RESEND_API_KEY;delete process.env.RESEND_FROM;
  try{for(const email of ['known@example.com','unknown@example.com']){const response=await fetch(`${base}/api/auth/password/forgot`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email})});assert.equal(response.status,503);assert.match((await response.json()).error,/not configured/i);}}
  finally{if(oldKey===undefined)delete process.env.RESEND_API_KEY;else process.env.RESEND_API_KEY=oldKey;if(oldFrom===undefined)delete process.env.RESEND_FROM;else process.env.RESEND_FROM=oldFrom;}
});

test('email and SMS invitations call their configured delivery providers',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'myvault-delivery-')),app=createApp({config:{dataDir,rootDir:path.resolve(__dirname,'..'),appUrl:'https://myvault.example'}});await new Promise(resolve=>app.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${app.address().port}`;t.after(async()=>{await new Promise(resolve=>app.close(resolve));fs.rmSync(dataDir,{recursive:true,force:true});});
  const keys=['RESEND_API_KEY','RESEND_FROM','TWILIO_ACCOUNT_SID','TWILIO_AUTH_TOKEN','TWILIO_FROM_NUMBER'],old=Object.fromEntries(keys.map(k=>[k,process.env[k]]));Object.assign(process.env,{RESEND_API_KEY:'re_test_key',RESEND_FROM:'MyVault <myvault@example.com>',TWILIO_ACCOUNT_SID:'AC00000000000000000000000000000000',TWILIO_AUTH_TOKEN:'test_token',TWILIO_FROM_NUMBER:'+15551234567'});const originalFetch=globalThis.fetch,calls=[];
  globalThis.fetch=async(url,options)=>{if(String(url).startsWith('http://127.0.0.1:'))return originalFetch(url,options);calls.push({url:String(url),body:String(options.body)});return new Response(JSON.stringify({id:'provider_test'}),{status:201,headers:{'content-type':'application/json'}});};
  try{
    const registration=await fetch(`${base}/api/auth/register`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:'Owner',email:'owner@example.com',phone:'+919876543210',password:'owner-password-123'})}),cookie=registration.headers.get('set-cookie').split(';')[0];
    const email=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({channel:'email',contact:'friend@example.com'})});assert.equal((await email.json()).invite.emailSent,true);
    const sms=await fetch(`${base}/api/family/invites`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify({channel:'sms',contact:'+919876543210'})});assert.equal((await sms.json()).invite.smsSent,true);
    assert.equal(calls.length,2);assert.match(calls[0].url,/api\.resend\.com\/emails/);assert.match(calls[0].body,/friend@example\.com/);assert.match(calls[1].url,/api\.twilio\.com/);assert.match(calls[1].body,/To=%2B919876543210/);
  }finally{globalThis.fetch=originalFetch;for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];}}
});
