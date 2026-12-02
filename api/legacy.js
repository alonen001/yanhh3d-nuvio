const UA='Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36';
const {Readable,Transform}=require('stream');

function hostAllowed(value,kind){
  try{
    const u=new URL(value),h=u.hostname.toLowerCase();
    if(u.protocol!=='https:')return false;
    if(kind==='player')return h==='rptcdn.site'||h.endsWith('.rptcdn.site')||h==='streamrpt.xyz'||h.endsWith('.streamrpt.xyz')||h==='streamrpt1.site'||h.endsWith('.streamrpt1.site')||h==='streamrpt2.site'||h.endsWith('.streamrpt2.site');
    return h==='m.defifa.com'||h.endsWith('.defifa.com')||/^sf\d+-ads-format-sign\.tiktokcdn\.com$/i.test(h)||/^p\d{1,3}-ad-site-sign-sg\.tiktokcdn\.com$/i.test(h);
  }catch(_){return false}
}

function endpoint(req,segment){
  const protocol=String(req.headers['x-forwarded-proto']||req.protocol||'https').split(',')[0];
  const host=String(req.headers['x-forwarded-host']||req.headers.host).split(',')[0];
  return protocol+'://'+host+'/api/legacy/segment/'+Buffer.from(segment).toString('base64url')+'.ts';
}

function tsUnwrapper(){
  let pending=Buffer.alloc(0),found=false;
  return new Transform({
    transform(chunk,_encoding,done){
      try{
        pending=Buffer.concat([pending,chunk]);
        if(!found){
          let start=-1;
          for(let i=0;i+188*5<pending.length;i++){
            let valid=true;
            for(let n=0;n<6;n++)if(pending[i+n*188]!==0x47){valid=false;break}
            if(valid){start=i;break}
          }
          if(start<0){if(pending.length>1024*1024)throw Error('MPEG-TS payload not found');return done()}
          pending=pending.subarray(start);found=true;
        }
        const packets=Math.floor(pending.length/188);
        const emitPackets=Math.max(0,packets-6);
        if(emitPackets){const length=emitPackets*188;this.push(pending.subarray(0,length));pending=pending.subarray(length)}
        done();
      }catch(e){done(e)}
    },
    flush(done){
      try{
        if(!found)throw Error('MPEG-TS payload not found');
        let end=0;while(end+188<=pending.length&&pending[end]===0x47)end+=188;
        if(end)this.push(pending.subarray(0,end));
        done();
      }catch(e){done(e)}
    }
  });
}

module.exports=async(req,res)=>{
  try{
    const pathMatch=String(req.path||'').match(/^\/segment\/([A-Za-z0-9_-]+)\.ts$/);
    const segment=pathMatch?Buffer.from(pathMatch[1],'base64url').toString('utf8'):String(req.query?.segment||'');
    if(segment){
      if(!hostAllowed(segment,'segment'))return res.status(400).send('Bad segment URL');
      const r=await fetch(segment,{headers:{'User-Agent':UA,'Referer':'https://yanhh3d.chat/','Accept':'*/*'},redirect:'follow'});
      if(!r.ok&&r.status!==206)return res.status(r.status).send('Segment HTTP '+r.status);
      res.status(200).set({'Content-Type':'video/mp2t','Accept-Ranges':'none','Access-Control-Allow-Origin':'*','Cache-Control':'public, max-age=86400'});
      if(!r.body)return res.end();
      const source=Readable.fromWeb(r.body),unwrap=tsUnwrapper();
      source.on('error',e=>res.destroy(e));unwrap.on('error',e=>res.destroy(e));
      return source.pipe(unwrap).pipe(res);
    }

    const url=String(req.query?.url||'');
    if(!hostAllowed(url,'player'))return res.status(400).send('Bad player URL');
    const player=await fetch(url,{headers:{'User-Agent':UA,'Referer':'https://yanhh3d.chat/','Cache-Control':'no-cache'},redirect:'follow'});
    if(!player.ok)return res.status(player.status).send('Player HTTP '+player.status);
    const html=await player.text();
    const playerUrl=new URL(url);
    const candidates=[];
    const match=html.match(/\bdata-obf=["']([^"']+)["']/i);
    if(match){
      const data=JSON.parse(Buffer.from(match[1],'base64').toString('utf8'));
      if(!data.pU||!hostAllowed(data.pU,'player'))throw Error('Plain playlist not found');
      candidates.push(data.pU);
    }
    const stream=html.match(/\bdata-stream=["']([^"']+)["']/i)?.[1];
    if(stream){
      const streamUrl=new URL(stream,url);
      if(streamUrl.origin!==playerUrl.origin||streamUrl.pathname!==playerUrl.pathname+'/stream')throw Error('Invalid stream URL');
      candidates.push(streamUrl.href);
    }
    const streamUrl2=html.match(/\bdata-stream-url=["']([^"']+)["']/i)?.[1];
    if(streamUrl2){
      const u=new URL(streamUrl2,url);
      if(u.origin!==playerUrl.origin||!/^\/stream\/m3u8\/[a-f0-9-]{36}\.m3u8$/i.test(u.pathname))throw Error('Invalid stream URL');
      candidates.push(u.href);
    }
    if(/streamrpt2\.site$/i.test(playerUrl.hostname)){
      candidates.push(playerUrl.origin+playerUrl.pathname+'/stream');
      const uuid=playerUrl.pathname.match(/([a-f0-9-]{36})\.m3u8$/i)?.[1];
      if(uuid)candidates.push(playerUrl.origin+'/stream/m3u8/'+uuid+'.m3u8');
    }
    if(!candidates.length)throw Error('Player data not found');
    let playlistText='',lastStatus=502;
    for(const playlistUrl of candidates){
      const playlistResponse=await fetch(playlistUrl,{headers:{'User-Agent':UA,'Referer':url,'Origin':playerUrl.origin,'Cache-Control':'no-cache'},redirect:'follow'});
      if(!playlistResponse.ok){lastStatus=playlistResponse.status;continue}
      const text=await playlistResponse.text();
      if(!text.trimStart().startsWith('#EXTM3U'))continue;
      playlistText=text;break;
    }
    if(!playlistText)return res.status(lastStatus).send('Playlist HTTP '+lastStatus);
    const playlist=playlistText.split(/\r?\n/).map(line=>{
      const value=line.trim();
      return hostAllowed(value,'segment')?endpoint(req,value):line;
    }).join('\n');
    res.set({'Content-Type':'application/vnd.apple.mpegurl','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'});
    return res.send(playlist);
  }catch(e){
    console.error('[legacy]',e.stack||e.message);
    return res.status(502).send('YanHH3D stream proxy error');
  }
};
