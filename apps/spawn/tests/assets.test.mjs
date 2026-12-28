import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const catalog=JSON.parse(await readFile(new URL('../data/catalog.json',import.meta.url)));

function atlasLayout(cells,columns,cellSize){
  return {width:columns*cellSize,height:Math.ceil(cells/columns)*cellSize};
}

test('audited catalog covers every mob and petal without duplicates',()=>{
  const rendering=catalog.rendering;
  assert.equal(rendering.cellSize,128);
  assert.equal(rendering.mobCells,179);
  assert.equal(rendering.petalCells,607);
  assert.equal(catalog.mobs.length,179);
  assert.equal(catalog.petals.length,575);

  assert.deepEqual(catalog.mobs.map(m=>m.iconIndex).sort((a,b)=>a-b),[...Array(179).keys()]);
  assert.equal(new Set(catalog.mobs.map(m=>m.slug)).size,179);
  assert.equal(new Set(catalog.mobs.map(m=>m.name)).size,179);
  for(const mob of catalog.mobs)assert.ok(mob.iconIndex>=0&&mob.iconIndex<rendering.mobCells,mob.slug);

  const used=new Set();
  for(const petal of catalog.petals){
    assert.equal(petal.iconIndices.length,8,petal.slug);
    for(const index of petal.iconIndices){
      assert.ok(Number.isInteger(index)&&index>=0&&index<rendering.petalCells,petal.slug);
      used.add(index);
    }
  }
  assert.equal(used.size,rendering.petalCells);
});

test('generated atlases match the catalog layout and cover every frame',async()=>{
  const rendering=catalog.rendering;
  const layout={
    mobs:atlasLayout(rendering.mobCells,rendering.mobColumns,rendering.cellSize),
    petals:atlasLayout(rendering.petalCells,rendering.petalColumns,rendering.cellSize),
  };
  for(const [kind,name] of [['mobs','mob'],['petals','petal']]){
    const png=await readFile(new URL(`../public/assets/${name}-atlas.png`,import.meta.url));
    assert.equal(png.subarray(1,4).toString(),'PNG');
    assert.equal(png.readUInt32BE(16),layout[kind].width,`${name} width`);
    assert.equal(png.readUInt32BE(20),layout[kind].height,`${name} height`);
    assert.ok(layout[kind].width*layout[kind].height>=rendering[`${name}Cells`]*rendering.cellSize**2);
  }
});
