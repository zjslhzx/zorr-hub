import {test} from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveApiRoot,saveApiConfig,getStoredApiBase,getStoredApiToken,apiRoot,apiFetch,apiEventSource,
} from '../../../shared/api-config.mjs';

function memoryStorage(){
  const map=new Map();
  return {
    getItem:key=>map.has(key)?map.get(key):null,
    setItem:(key,value)=>map.set(key,String(value)),
    removeItem:key=>map.delete(key),
    clear:()=>map.clear(),
  };
}

test('resolveApiRoot normalizes backend roots and API roots',()=>{
  assert.equal(resolveApiRoot(''),'');
  assert.equal(resolveApiRoot('  '),'');
  assert.equal(resolveApiRoot('https://abc.trycloudflare.com'),'https://abc.trycloudflare.com/spawn/api');
  assert.equal(resolveApiRoot('https://abc.trycloudflare.com/'),'https://abc.trycloudflare.com/spawn/api');
  assert.equal(resolveApiRoot('abc.trycloudflare.com'),'https://abc.trycloudflare.com/spawn/api');
  assert.equal(resolveApiRoot('https://abc.trycloudflare.com/spawn/api'),'https://abc.trycloudflare.com/spawn/api');
  assert.equal(resolveApiRoot('http://127.0.0.1:8090/api/'),'http://127.0.0.1:8090/api');
});

test('local storage config feeds apiRoot fetch auth and stream token',async()=>{
  globalThis.localStorage=memoryStorage();
  globalThis.location={href:'https://zorr-hub.traesite.cn/spawn/'};
  assert.equal(getStoredApiBase(),'');
  assert.equal(getStoredApiToken(),'');
  assert.equal(apiRoot('api'),'https://zorr-hub.traesite.cn/spawn/api');

  saveApiConfig('https://tunnel.trycloudflare.com',' tok123 ');
  assert.equal(getStoredApiBase(),'https://tunnel.trycloudflare.com/spawn/api');
  assert.equal(getStoredApiToken(),'tok123');
  assert.equal(apiRoot('api'),'https://tunnel.trycloudflare.com/spawn/api');

  const calls=[];
  globalThis.fetch=async(url,options)=>{
    calls.push({url,options});
    return {ok:true,status:200};
  };
  await apiFetch('/status?x=1');
  assert.equal(calls[0].url,'https://tunnel.trycloudflare.com/spawn/api/status?x=1');
  assert.equal(calls[0].options.headers.get('Authorization'),'Bearer tok123');
  assert.equal(calls[0].options.cache,'no-store');

  let streamUrl='';
  globalThis.EventSource=class{constructor(url){streamUrl=url;}};
  apiEventSource('/stream');
  assert.equal(streamUrl,'https://tunnel.trycloudflare.com/spawn/api/stream?token=tok123');

  saveApiConfig('','');
  assert.equal(getStoredApiBase(),'');
  assert.equal(getStoredApiToken(),'');
  globalThis.location={href:'https://zorr-hub.traesite.cn/'};
  assert.equal(apiRoot('./spawn/api'),'https://zorr-hub.traesite.cn/spawn/api');
  delete globalThis.localStorage;
  delete globalThis.location;
  delete globalThis.fetch;
  delete globalThis.EventSource;
});
