import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captureSize, gameLayout, relativeRect } from '../shared/game-layout';

test('native 16:9 keeps the reference roster and camera slots at any resolution', () => {
  const original = gameLayout();
  assert.deepEqual(original.blue, { x: 306, y: 779.28, width: 190, height: 300.72 });
  assert.deepEqual(original.roster, { x: 496, y: 779.28, width: 928, height: 300.72 });
  assert.equal(original.red.x, 1424);
  for (const width of [1280, 1920, 2560, 3840]) assert.deepEqual(gameLayout({width,height:width*9/16}), original);
  assert.equal(captureSize(1,1), undefined);
  assert.equal(captureSize(Infinity,1080), undefined);
  assert.equal(captureSize(1920,NaN), undefined);
  assert.equal(captureSize('2880',1800), undefined);
  assert.deepEqual(gameLayout({width:0,height:0}), original);
});

test('2880×1800 capture protects both lower corners inside the active texture', () => {
  const view = gameLayout({width:2880,height:1800});
  assert.deepEqual(view.game,{x:96,y:0,width:1728,height:1080});
  assert.equal(view.patch.x,108);
  assert.equal(view.patch.x + view.patch.width,390);
  assert.equal(view.blue.x,402);
  assert.equal(view.red.x + view.red.width,1518);
  assert.equal(view.game.width + view.game.x - view.red.x - view.red.width - 288,18);
});

test('all supported aspect ratios keep panels together and the minimap clear', () => {
  for (let width=1080; width<=4320; width+=3) {
    const {game,patch,blue,red,roster,strip,native}=gameLayout({width,height:1080});
    const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<1e-6,`${a} != ${b}, source width ${width}`);
    near(blue.x+blue.width,roster.x);
    near(roster.x+roster.width,red.x);
    near(blue.x+red.x+red.width,1920);
    near(blue.y+blue.height,game.y+game.height);
    assert.ok(patch.x>game.x && patch.x+patch.width<blue.x && patch.y+patch.height<game.y+game.height);
    assert.ok(red.x+red.width<game.x+game.width-288*native);
    for(const item of [blue,roster,red]){
      const box=relativeRect(item,strip);
      near(strip.x+parseFloat(box.left)*strip.width/100,item.x);
      near(strip.y+parseFloat(box.top)*strip.height/100,item.y);
      near(parseFloat(box.width)*strip.width/100,item.width);
    }
  }
});
