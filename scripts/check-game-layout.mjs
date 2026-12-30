import assert from 'node:assert/strict';
import path from 'node:path';
import sharp from 'sharp';

// Independent of the production geometry: simulate the centred OBS source,
// then check every pixel in its lower-right 288/1080 map for HUD opacity.
export async function checkGameLayout(page,dir) {
  const results=[];
  for (const feeds of [true,false]) for (const [sourceWidth,sourceHeight,outputWidth,mode,patch] of [
    [2880,1800,1920,'image','26.24'],
    [1920,1080,1920,'camera','16.24.848.5056'],
    [1920,1200,1280,'camera','国服 26.24 B'],
    [2560,1600,960,'image','26.24'],
    [1440,1080,1920,'image','26.24.848.5056'],
    [3440,1440,1920,'camera','26.24'],
    [3840,2160,1280,'image','26.24'],
  ]) {
    const outputHeight=outputWidth*9/16;
    const ratio=Math.min(outputWidth/sourceWidth,outputHeight/sourceHeight);
    const width=sourceWidth*ratio,height=sourceHeight*ratio;
    const x=(outputWidth-width)/2,y=(outputHeight-height)/2;
    const map=height*288/1080, title=sourceWidth+'x'+sourceHeight+'-'+outputWidth+'-'+mode+(feeds?'':'-feeds-off');
    await page.setViewportSize({width:outputWidth,height:outputHeight});
    await page.evaluate(({x,y,width,height,map,sourceWidth,sourceHeight,mode,patch,feeds})=>{
      const stage=document.querySelector('.fixture-stage');
      stage.style.background='#020408';
      document.querySelector('#mock-game')?.remove();
      const game=document.createElement('div');
      game.id='mock-game';
      Object.assign(game.style,{position:'absolute',left:x+'px',top:y+'px',width:width+'px',height:height+'px',
        background:'linear-gradient(140deg,#243f48,#0d252c 55%,#203934)'});
      const minimap=document.createElement('div');
      Object.assign(minimap.style,{width:map+'px',height:map+'px',position:'absolute',bottom:0,right:0,
        background:'linear-gradient(45deg,transparent 47%,#538fa5 47% 53%,transparent 53%),repeating-linear-gradient(135deg,#235244 0 16px,#295c49 16px 32px)',
        boxShadow:'inset 0 0 0 3px #dac681',color:'white',font:'bold '+(map*.065)+'px sans-serif',
        display:'grid',placeItems:'center'});
      minimap.textContent='小地图校验区';
      game.append(minimap);
      stage.prepend(game);
      const panel=side=>({mode,label:side==='blue'?'选手名字较长测试':'BlueRiver · Player 20',cameraDeviceId:'camera-'+side,
        imageUrl:'data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 190 301"><rect width="190" height="301" fill="'+(side==='red'?'#5a3141':'#274770')+'"/><circle cx="95" cy="110" r="43" fill="#ccdde4"/><circle cx="95" cy="252" r="88" fill="#ccdde4"/></svg>')});
      window.hudFixture.setState(s=>({...s,gameCaptureSize:{width:sourceWidth,height:sourceHeight},
        teams:s.teams.map((t,i)=>({...t,tag:i%2?'THUNDER':'PIG'})),
        overlay:{...s.overlay,patchVersion:patch,ticker:true,championTabs:sourceWidth!==2880,fullScoreboard:sourceWidth===3440,playerFeedsEnabled:feeds,playerFeedControl:{mode:'manual',activeIndex:0},
          playerFeedPairs:[{blue:panel('blue'),red:panel('red')}]}}));
    },{x,y,width,height,map,sourceWidth,sourceHeight,mode,patch,feeds});
    if(feeds)await page.locator('.lb-feed.red.is-'+mode).waitFor();else await page.locator('.lb-feed').first().waitFor({state:'detached'});
    await page.evaluate(async()=>{
      await document.fonts.ready;
      await Promise.all(Array.from(document.querySelectorAll('.lb-feed img'),img=>img.decode()));
      await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    });
    const boxes=await page.evaluate(()=>{
      const box=e=>{const {left,top,right,bottom,width,height}=e.getBoundingClientRect();return {left,top,right,bottom,width,height};};
      const one=selector=>{const e=document.querySelector(selector);return e&&box(e);};
      const texts=[...document.querySelectorAll('.lb-patch .fit-name>span,.lb-nameplate .fit-name>span,.lt-native-team .fit-name>span,.ba-global-team .fit-name>span,.lb-stat-column .fit-name>span,.lb-player-name.fit-name>span')];
      return {game:one('.cast-canvas'),patch:one('.lb-patch'),blue:one('.lb-feed.blue'),red:one('.lb-feed.red'),
        tabs:[...document.querySelectorAll('.ct-team')].map(box),
        roster:one('.lb-scoreboard'),ticker:one('.cast-ticker'),center:one('.ba-global-center'),timers:one('.neutral-timers'),
        texts:texts.map(e=>({value:e.textContent,rect:box(e),parent:box(e.parentElement)}))};
    });
    const near=(a,b)=>assert.ok(Math.abs(a-b)<1,title+' '+a+' should equal '+b);
    near(boxes.game.left,x);near(boxes.game.top,y);near(boxes.game.width,width);near(boxes.game.height,height);
    // The corner plate hides the native director panel: flush with both edges, at least 300 x 121 at 1080p, never see-through.
    near(boxes.patch.left,x);near(boxes.patch.bottom,y+height);
    assert.ok(boxes.patch.width>=height*300/1080-1&&boxes.patch.height>=height*121/1080-1,title+' patch covers the native panel');
    assert.ok(boxes.patch.right<=(boxes.blue??boxes.roster).left+1,title+' patch bounds');
    near(boxes.roster.bottom,y+height);
    // The game's own clock starts 77 px down at 1080p and has to stay readable.
    if(boxes.center)assert.ok(boxes.center.bottom<=y+height*76/1080,title+' native clock stays visible');
    if(feeds){
      near(boxes.blue.right,boxes.roster.left);near(boxes.red.left,boxes.roster.right);
      near(boxes.blue.top,boxes.roster.top);near(boxes.red.bottom,y+height);
    }else assert.equal(boxes.red??boxes.blue,null,title+' feeds stay hidden');
    assert.ok(boxes.ticker.bottom<=boxes.roster.top+1 && boxes.ticker.right<x+width-map,title+' ticker bounds');
    assert.ok(boxes.timers.left>=x&&boxes.timers.top>=y,title+' objective timers');
    assert.ok(boxes.texts.length>=(feeds?35:33),title+' text coverage');
    for(const {value,rect,parent} of boxes.texts) {
      assert.ok(rect.left>=parent.left-1&&rect.right<=parent.right+1&&rect.top>=parent.top-1&&rect.bottom<=parent.bottom+1,
        title+' text overflow: '+value+' '+JSON.stringify({rect,parent}));
    }
    if (sourceWidth!==2880) {
      assert.equal(boxes.tabs.length,2,title+' champion tabs');
      for (const panel of boxes.tabs) {
        assert.ok(panel.top>=y && panel.bottom<=y+height-map-18*height/1080+1,title+' champion tabs cross the lower corners '+panel.bottom+' vs '+(y+height-map));
        if (panel.left<x+1) assert.ok(panel.top>=boxes.timers.bottom-1,title+' tabs overlap neutral timers');
      }
    }
    const gap=x+width-map-(boxes.red??boxes.roster).right;
    assert.ok(gap>=height*18/1080-1,title+' minimap clearance');
    const clip={left:Math.ceil(x+width-map),top:Math.ceil(y+height-map)};
    await page.screenshot({path:path.join(dir,title+'.png')});
    // Check alpha directly rather than comparing dithered gradient colours.
    const hide=await page.addStyleTag({content:'html,body,#root,.fixture-stage{background:transparent!important}#mock-game{visibility:hidden}'});
    const overlay=await page.screenshot({omitBackground:true});
    await hide.evaluate(e=>e.remove());
    const area={...clip,width:Math.floor(x+width)-clip.left,height:Math.floor(y+height)-clip.top};
    const alpha=await sharp(overlay).ensureAlpha().extractChannel('alpha').raw().toBuffer();
    for(let line=area.top;line<area.top+area.height;line++){
      const offset=line*outputWidth+area.left;
      assert.ok(alpha.subarray(offset,offset+area.width).every(a=>a===0),title+' map opacity on line '+line);
    }
    const plate={left:Math.ceil(x),right:Math.floor(x+height*300/1080),top:Math.ceil(y+height-height*121/1080),bottom:Math.floor(y+height)};
    for(let line=plate.top;line<plate.bottom;line++)
      assert.ok(alpha.subarray(line*outputWidth+plate.left,line*outputWidth+plate.right).every(a=>a===255),title+' the native director panel shows through on line '+line);
    const {texts,...panels}=boxes;
    results.push({title,gap,panels,checkedTexts:texts.length});
  }
  return results;
}
