'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadLocalEnv() {
  const file=path.join(__dirname,'.env');
  if(!fs.existsSync(file))return;
  for(const line of fs.readFileSync(file,'utf8').split(/\r?\n/)){
    const match=line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if(!match||Object.hasOwn(process.env,match[1]))continue;
    let value=match[2];
    if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1);
    process.env[match[1]]=value;
  }
}

loadLocalEnv();
const { createApp } = require('./server/app');

function start(port) {
  const appUrl=process.env.MYVAULT_APP_URL||`http://localhost:${port}`;
  const app=createApp({config:{port,appUrl}});
  app.once('error',error=>{
    if(error.code==='EADDRINUSE'&&!process.env.PORT){
      console.warn(`Port ${port} is already in use; trying ${port+1}.`);
      return start(port+1);
    }
    console.error(`MyVault could not start on port ${port}: ${error.message}`);
    process.exitCode=1;
  });
  app.listen(port,'127.0.0.1',()=>{
    console.log(`MyVault is running at ${appUrl}`);
    console.log(`Account and vault data: ${app.config.dataDir}`);
    if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM) {
      console.log('Family invitations are created as shareable links; configure RESEND_API_KEY and RESEND_FROM for automatic email delivery.');
    }
  });
}

start(Number(process.env.PORT||8000));
