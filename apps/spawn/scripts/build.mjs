import {readFile,writeFile,mkdir,rm,copyFile,readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {build} from 'esbuild';

const root=fileURLToPath(new URL('../',import.meta.url));
const projectRoot=path.resolve(root,'../..');
const dist=path.join(projectRoot,'dist','spawn');
const assets=path.join(dist,'assets');
const shared=path.join(projectRoot,'shared');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex').slice(0,12);

const catalog=JSON.parse(await readFile(path.join(root,'data/catalog.json'),'utf8'));
let expected={mobs:179,petals:575};
try{
  const source=JSON.parse(await readFile(path.join(root,'data/assets-source.json'),'utf8'));
  if(source.expected)expected={...expected,...source.expected};
}catch{}
if(catalog.mobs.length!==expected.mobs || catalog.petals.length!==expected.petals)
  throw new Error(`Catalog does not match the audited snapshot (${catalog.mobs.length}/${catalog.petals.length}, expected ${expected.mobs}/${expected.petals}). Update data/assets-source.json after reviewing an asset update.`);

await rm(dist,{recursive:true,force:true});
await mkdir(assets,{recursive:true});
const put=async(name,ext,bytes)=>{const rel=`assets/${name}.${hash(bytes)}.${ext}`;await writeFile(path.join(dist,rel),bytes);return rel};
const font=await put('font','ttf',await readFile(path.join(root,'public/assets/fredoka-one.ttf')));
async function optimizeAtlas(sourcePath){
  const original=await readFile(sourcePath);
  try{
    const sharp=(await import('sharp')).default;
    const webp=await sharp(original).webp({quality:82,alphaQuality:90,effort:5}).toBuffer();
    return {ext:'webp',bytes:webp};
  }catch{
    return {ext:'png',bytes:original};
  }
}
const mob=await optimizeAtlas(path.join(root,'public/assets/mob-atlas.png'));
const petals=await optimizeAtlas(path.join(root,'public/assets/petal-atlas.png'));
const mobRel=await put('mobs',mob.ext,mob.bytes);
const petalRel=await put('petals',petals.ext,petals.bytes);
catalog.rendering.mobAtlas=mobRel;
catalog.rendering.petalAtlas=petalRel;
const data=await put('catalog','json',JSON.stringify(catalog));
const bundled=await build({entryPoints:[path.join(root,'src/app.js')],bundle:true,write:false,minify:true,format:'esm',target:['es2022'],define:{__CATALOG_URL__:JSON.stringify(data)}});
const app=await put('app','js',bundled.outputFiles[0].contents);
const theme=await readFile(path.join(shared,'theme.css'),'utf8');
const base=await readFile(path.join(root,'src/style.css'),'utf8');
let extra='';
try{extra=await readFile(path.join(root,'src/style-extra.css'),'utf8')}catch{}
const cssText=(theme+'\n'+base+'\n'+extra).replace('__FONT_URL__',font.slice('assets/'.length));
const css=await put('style','css',cssText);
const preload=`<link rel="preload" as="image" href="${petalRel}" type="image/${petals.ext}"><link rel="preload" as="image" href="${mobRel}" type="image/${mob.ext}">`;
const html=(await readFile(path.join(root,'src/index.html'),'utf8')).replace('__ATLAS_PRELOAD__',preload).replace('__STYLE_URL__',css).replace('__APP_URL__',app);
await writeFile(path.join(dist,'index.html'),html);
for(const file of ['sw.js','_headers'])await copyFile(path.join(root,`public/${file}`),path.join(dist,file));
const licenses=path.join(dist,'licenses');
await mkdir(licenses,{recursive:true});
for(const file of await readdir(path.join(root,'public/licenses')))
  await copyFile(path.join(root,`public/licenses/${file}`),path.join(licenses,file));
await copyFile(path.join(projectRoot,'THIRD_PARTY_NOTICES.md'),path.join(licenses,'THIRD_PARTY_NOTICES.md'));
await writeFile(path.join(dist,'manifest.json'),JSON.stringify({builtAt:new Date().toISOString(),mobs:catalog.mobs.length,petals:catalog.petals.length},null,2));
console.log(`Built ${catalog.mobs.length} mobs / ${catalog.petals.length} petals → ${dist}`);
