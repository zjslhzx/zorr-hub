import {proxy} from './proxy.js';

// Static files are served from dist/ first; only unmatched paths reach this Worker.
// Admin write routes are intentionally not proxied: management is local/direct only.
const ROUTES=new Map([
  ['/spawn/api/events',['/api/events',{query:true}]],
  ['/spawn/api/status',['/api/status']],
  ['/spawn/api/stream',['/api/stream',{stream:true}]],
  ['/spawn/api/history',['/api/history',{query:true}]],
  ['/spawn/api/stats',['/api/stats',{query:true}]],
  ['/spawn/api/export',['/api/export',{query:true,raw:true}]],
  ['/spawn/api/dead-letters',['/api/dead-letters',{query:true}]],
]);

export default {
  fetch(request,env){
    const route=ROUTES.get(new URL(request.url).pathname);
    if(!route)return new Response('Not found',{status:404});
    if(request.method!=='GET')return new Response('Method not allowed',{status:405,headers:{Allow:'GET'}});
    return proxy({request,env},...route);
  },
};
