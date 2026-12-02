'use strict';
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const scrypt = promisify(crypto.scrypt);
const PASSWORD_HASH_BYTES = 64;
const SESSION_COOKIE = 'myvault_session';

function createAuthService(store, config) {
  const sessions = new Map((store.sessions?.() || []).filter(x=>x?.tokenHash&&x?.userId&&Date.parse(x.expiresAt)>Date.now()).map(x=>[x.tokenHash,x]));
  const attempts = new Map();
  const failedLogins = new Map();
  const loginWindowMs = 60_000;
  const maxFailedLogins = 10;
  const users = store.accounts();
  function persist() { store.saveAccounts(users); }
  function persistSessions() { store.saveSessions([...sessions.values()]); }
  function publicUser(user) { return { id: user.id, name: user.name, email: user.email, phone: user.phone || '', settings: user.settings || { ...config.defaultSettings } }; }
  function tokenFrom(req) { return (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1) || ''; }
  function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }
  function currentSession(req) {
    const token=tokenFrom(req);if(!token)return null;
    const hash=tokenHash(token),session=sessions.get(hash);
    if(!session)return null;
    if(Date.parse(session.expiresAt)<=Date.now()){sessions.delete(hash);persistSessions();return null;}
    return session;
  }
  function currentUser(req) { const session=currentSession(req);return session?users.find(user=>user.id===session.userId)||null:null; }
  function activeWorkspaceId(req) { const session=currentSession(req);return session?.activeWorkspaceId||session?.userId||null; }
  function setActiveWorkspace(req,workspaceId) { const session=currentSession(req);if(!session)return false;session.activeWorkspaceId=String(workspaceId||session.userId);persistSessions();return true; }
  function newSession(user,res,req,activeWorkspace=user.id) {
    const token=crypto.randomBytes(32).toString('base64url'),expiresAt=new Date(Date.now()+config.sessionMs).toISOString();
    sessions.set(tokenHash(token),{tokenHash:tokenHash(token),userId:user.id,activeWorkspaceId:activeWorkspace,expiresAt});persistSessions();
    const secure=config.appUrl?.startsWith('https://')||Boolean(req?.socket?.encrypted);
    res.setHeader('Set-Cookie',`${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(config.sessionMs/1000)}${secure?'; Secure':''}`);
  }
  function limited(req) {
    const ip=req.socket.remoteAddress||'local',now=Date.now(),values=(attempts.get(ip)||[]).filter(t=>now-t<60000);
    if(values.length>=10)return true;
    values.push(now);attempts.set(ip,values);return false;
  }
  function loginKey(req,email) {
    const ip=req.socket.remoteAddress||'local',emailHash=crypto.createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');
    return `${ip}:${emailHash}`;
  }
  function loginLimited(req,email) {
    const now=Date.now();
    for(const [key,values] of failedLogins){const recent=values.filter(time=>now-time<loginWindowMs);if(recent.length)failedLogins.set(key,recent);else failedLogins.delete(key);}
    return (failedLogins.get(loginKey(req,email))||[]).length>=maxFailedLogins;
  }
  function recordLoginFailure(req,email) {
    const key=loginKey(req,email),values=failedLogins.get(key)||[];values.push(Date.now());failedLogins.set(key,values);
    if(failedLogins.size>10_000){const oldest=[...failedLogins.entries()].sort((a,b)=>(a[1].at(-1)||0)-(b[1].at(-1)||0)).slice(0,failedLogins.size-10_000);for(const [expiredKey] of oldest)failedLogins.delete(expiredKey);}
  }
  function clearLoginFailures(req,email) { failedLogins.delete(loginKey(req,email)); }
  async function hashPassword(password,salt=crypto.randomBytes(16).toString('hex')) {
    return {salt,hash:(await scrypt(password,salt,PASSWORD_HASH_BYTES,{N:1<<14,r:8,p:1,maxmem:64*1024*1024})).toString('hex'),passwordHashScheme:'scrypt-v1'};
  }
  function normalizePhone(value) {
    const phone=String(value||'').trim().replace(/[\s().-]/g,'');
    if(/^\d{10}$/.test(phone))return `+91${phone}`;
    return /^\+[1-9]\d{7,14}$/.test(phone)?phone:'';
  }
  async function verifyPassword(user,password) {
    if(!user?.salt||!user?.hash||!/^[a-f0-9]{128}$/i.test(String(user.hash)))return false;
    const actual=await scrypt(password,String(user.salt),PASSWORD_HASH_BYTES,{N:1<<14,r:8,p:1,maxmem:64*1024*1024});
    const expected=Buffer.from(user.hash,'hex');return actual.length===expected.length&&crypto.timingSafeEqual(actual,expected);
  }
  async function registerOrLogin(req,res,path,body) {
    const email=String(body.email||'').trim().toLowerCase(),password=String(body.password||'');
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)return{status:400,body:{error:'Enter a valid email address.'}};
    if(path.endsWith('/register')){
      const name=String(body.name||'').trim();
      if(name.length<2||name.length>80)return{status:400,body:{error:'Name must be 2 to 80 characters.'}};
      const phoneInput=String(body.phone||'').trim(),phone=normalizePhone(phoneInput);
      if(!phone)return{status:400,body:{error:'Enter a valid phone number, such as 98765 43210 or +91 98765 43210.'}};
      if(password.length<10||password.length>200)return{status:400,body:{error:'Password must be at least 10 characters.'}};
      if(users.some(u=>String(u.email||'').trim().toLowerCase()===email))return{status:409,body:{error:'An account with this email already exists. Try signing in.'}};
      const credentials=await hashPassword(password),user={id:crypto.randomUUID(),name,email,phone,...credentials,settings:{...config.defaultSettings},createdAt:new Date().toISOString()};
      users.push(user);persist();
      store.writeVault(user.id,{products:[],documents:[],emi:[],insurance:[],maintenance:[],notifications:[],activity:[],reminders:[30,15,7,0]});
      newSession(user,res,req);return{status:201,body:{authenticated:true,user:publicUser(user)}};
    }
    if(loginLimited(req,email))return{status:429,body:{error:'Too many incorrect passwords for this email. Wait a minute and try again.'}};
    const user=users.find(u=>String(u.email||'').trim().toLowerCase()===email);
    let valid=false;try{valid=await verifyPassword(user,password);}catch{}
    if(!valid){recordLoginFailure(req,email);return{status:401,body:{error:'Email or password is incorrect.'}};}
    clearLoginFailures(req,email);
    if(user.email!==email){user.email=email;persist();}
    newSession(user,res,req);return{status:200,body:{authenticated:true,user:publicUser(user)}};
  }
  async function updateProfile(user,body) {
    const name=String(body.name??user.name).trim();if(name.length<2||name.length>80)return{status:400,body:{error:'Name must be 2 to 80 characters.'}};
    const settings=body.settings||user.settings||{};user.name=name;
    user.settings={currency:'INR',theme:settings.theme==='dark'?'dark':'light',warrantyReminders:Array.isArray(settings.warrantyReminders)?[...new Set(settings.warrantyReminders.map(Number).filter(n=>[30,15,7,0].includes(n)))].sort((a,b)=>b-a):[30,15,7,0],emailNotifications:Boolean(settings.emailNotifications)};
    persist();return{status:200,body:{user:publicUser(user)}};
  }
  async function changePassword(user,body,req,res) {
    const current=String(body.currentPassword||''),next=String(body.newPassword||'');let valid=false;try{valid=await verifyPassword(user,current);}catch{}
    if(!valid)return{status:401,body:{error:'Current password is incorrect.'}};
    if(next.length<10||next.length>200)return{status:400,body:{error:'New password must be at least 10 characters.'}};
    Object.assign(user,await hashPassword(next));persist();
    for(const [key,session] of sessions)if(session.userId===user.id)sessions.delete(key);
    newSession(user,res,req);return{status:200,body:{ok:true}};
  }
  function createPasswordReset(email) {
    const user=users.find(u=>String(u.email||'').trim().toLowerCase()===String(email||'').trim().toLowerCase());
    if(!user)return null;
    const token=crypto.randomBytes(32).toString('base64url'),now=Date.now();
    user.passwordResetTokens=(user.passwordResetTokens||[]).filter(x=>!x.usedAt&&Date.parse(x.expiresAt)>now);
    user.passwordResetTokens.push({tokenHash:tokenHash(token),createdAt:new Date(now).toISOString(),expiresAt:new Date(now+30*60*1000).toISOString()});persist();
    return{user,token};
  }
  function cancelPasswordReset(userId,token) {
    const user=users.find(x=>x.id===userId);if(!user)return;
    const hash=tokenHash(token);user.passwordResetTokens=(user.passwordResetTokens||[]).filter(x=>x.tokenHash!==hash);persist();
  }
  async function resetPassword(token,password) {
    const next=String(password||'');if(next.length<10||next.length>200)return{status:400,body:{error:'Password must be 10 to 200 characters.'}};
    if(String(token||'').length<30||String(token).length>100)return{status:400,body:{error:'This password reset link is invalid or expired.'}};
    const hash=tokenHash(String(token)),user=users.find(x=>(x.passwordResetTokens||[]).some(r=>r.tokenHash===hash&&!r.usedAt&&Date.parse(r.expiresAt)>Date.now()));
    if(!user)return{status:400,body:{error:'This password reset link is invalid or expired. Request a new one.'}};
    Object.assign(user,await hashPassword(next));user.passwordResetTokens=(user.passwordResetTokens||[]).filter(x=>x.tokenHash!==hash);persist();
    for(const [key,session] of sessions)if(session.userId===user.id)sessions.delete(key);
    persistSessions();return{status:200,body:{ok:true}};
  }
  function logout(req,res) { const token=tokenFrom(req);if(token)sessions.delete(tokenHash(token));persistSessions();res.setHeader('Set-Cookie',`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${config.appUrl?.startsWith('https://')?'; Secure':''}`);return{status:200,body:{ok:true}}; }
  return {users,currentUser,currentSession,activeWorkspaceId,setActiveWorkspace,publicUser,registerOrLogin,updateProfile,changePassword,createPasswordReset,cancelPasswordReset,resetPassword,logout,limited,persist};
}

module.exports={createAuthService};
