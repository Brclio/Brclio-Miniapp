const test = require('node:test');
const assert = require('node:assert/strict');
const load = import('../web/nursery-hls.mjs');
const id = 'wtX9hMdLuew';
const base = '/api/nursery/compatible/' + id + '/';
const host = 'https://pocket.example';
const stages = 'https://nursery-streams-v1.brclio-miniapp-wechat.pages.dev/';
const playlist = '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:6.000000,\n00000.ts\n#EXTINF:2.218000,\n00001.ts\n#EXT-X-ENDLIST\n';
function get(path, method = 'GET', range) {
  const headers = { Cookie: 'secret=1', Authorization: 'Bearer untrusted' };
  if (range !== undefined) headers.Range = range;
  return new Request(host + path + '?url=https://private.example', { method, headers });
}

test('only nominated works and the exact published numeric segment names can reach the HLS source', async t => {
  const serve = (await load).createNurseryHls({ [id]: [8,7], '0lS9btv3GVk': [9] });
  t.mock.method(globalThis, 'fetch', async () => assert.fail('must not contact the origin'));
  for (const path of [base+'00002.ts',base+'0.ts',base+'00000.ts/next',base+'../../../00000.ts',base+'audio.m4a',
    base.replace(id,'0lS9btv3GVk')+'00000.ts',base.replace(id,'wOVgRdravlo')+'index.m3u8']) {
    assert.equal((await serve(get(path),path)).status,404,path);
  }
  const path = base+'00001.ts';
  assert.equal((await serve(get(path,'POST'),path)).headers.get('Allow'),'GET, HEAD');
  assert.equal((await serve(get(path,'HEAD','bytes=8-'),path)).headers.get('Content-Range'),'bytes */7');
  const head = await serve(get(path,'HEAD','bytes=-2'),path);
  assert.equal(head.status,206);
  assert.equal(head.headers.get('Content-Type'),'video/mp2t');
  assert.equal(head.headers.get('Content-Range'),'bytes 5-6/7');
  assert.equal(head.headers.get('Content-Length'),'2');
  assert.equal(await head.text(),'');
});

test('published VOD playlists keep all segment URLs on pocket while forbidding foreign URLs, tags and redirects', async t => {
  const serve = (await load).createNurseryHls({ [id]: [8,7] });
  const path=base+'index.m3u8', hdr={'Content-Type':'application/vnd.apple.mpegurl'};
  const replies=[() => new Response(playlist,{headers:hdr}),
    () => new Response(playlist.replace('00000.ts','https://untrusted.example/0.ts'),{headers:hdr}),
    () => new Response(playlist.replace('#EXT-X-ENDLIST','#EXT-X-KEY:METHOD=AES-128,URI="https://evil.example/key"\n#EXT-X-ENDLIST'),{headers:hdr}),
    () => new Response(playlist.replace('00001.ts','00000.ts'),{headers:hdr}),
    () => Response.redirect('https://other.example/stream',302)];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,stages+id+'/index.m3u8');
    assert.deepEqual(options.headers,{'Accept-Encoding':'identity'});
    assert.equal(options.redirect,'manual');
    return replies.shift()();
  });
  const actual=await serve(get(path),path);
  assert.equal(actual.status,200);
  assert.equal(await actual.text(),playlist);
  assert.equal(actual.headers.get('Content-Type'),hdr['Content-Type']);
  assert.equal(actual.headers.get('Access-Control-Allow-Origin'),'*');
  while(replies.length) assert.equal((await serve(get(path),path)).status,502);
});

test('TS byte ranges work with both a static server ignoring Range and a native 206 response', async t=>{
  const serve=(await load).createNurseryHls({[id]:[12]});
  const path=base+'00000.ts',hdr={'Content-Type':'video/mp2t'};
  let read=0, cancelled=false;
  const answers=[()=>new Response(new ReadableStream({pull(c){c.enqueue(Uint8Array.of(read++));},cancel(){cancelled=true;}},{highWaterMark:0}),{headers:{...hdr,'Content-Length':'12'}}),
    ()=>new Response(Uint8Array.of(4,5),{status:206,headers:{...hdr,'Content-Range':'bytes 4-5/12','Content-Length':'2'}}),
    ()=>new Response('x',{status:206,headers:{...hdr,'Content-Range':'bytes 0-0/12','Content-Length':'1'}}),
    ()=>new Response('x',{headers:{...hdr,'Content-Length':'1'}})];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,stages+id+'/00000.ts');
    assert.deepEqual(opts.headers,{'Accept-Encoding':'identity',Range:'bytes=4-5'});
    assert.equal(opts.redirect,'manual');
    return answers.shift()();
  });
  for(let i=0;i<2;i++){
    const r=await serve(get(path,'GET','bytes=4-5'),path);
    assert.equal(r.status,206);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'),'*');
    assert.equal(r.headers.get('Content-Range'),'bytes 4-5/12');
    assert.deepEqual([...new Uint8Array(await r.arrayBuffer())],[4,5]);
  }
  assert.ok(cancelled && read<12);
  while(answers.length) assert.equal((await serve(get(path,'GET','bytes=4-5'),path)).status,502);
});
