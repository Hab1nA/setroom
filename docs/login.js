'use strict';
const loginForm=document.querySelector('#login-form');
const TOKEN_KEY='setroom_token';
const API_BASE=String((window.SETROOM_CONFIG||{}).apiBase||'').replace(/\/+$/,'');
loginForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const button=event.target.querySelector('button'),error=document.querySelector('#login-error');
  button.disabled=true;error.textContent='';
  try {
    const remember=!!(event.target.elements.remember && event.target.elements.remember.checked);
    const response=await fetch(API_BASE+'/api/login',{method:'POST',headers:{'Content-Type':'application/json','X-App-Token':'setroom-web'},body:JSON.stringify({password:event.target.elements.password.value,remember})});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error || '登录未完成');
    localStorage.setItem(TOKEN_KEY,result.token);
    location.replace('./');
  } catch(e) {error.textContent=e.message==='Failed to fetch'?'暂时无法连接，请检查网络后重试。':e.message;}
  finally {button.disabled=false;}
});
