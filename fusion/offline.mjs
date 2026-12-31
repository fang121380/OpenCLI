// Run from project root with sandbox-exec -p '(version 1)(allow default)(deny network*)' node fusion/offline.mjs
// No browser, real accounts, files from Chrome, sockets, or live requests.
import vm from 'node:vm';
import { getRegistry } from '@jackwener/opencli/registry';
import { buildEvaluateExpression } from '@jackwener/opencli/browser/utils';
const { prepareCommandArgs } = await import(new URL('execution.js', import.meta.resolve('@jackwener/opencli/registry')));
import { strict as assert } from 'node:assert';
globalThis.fetch = () => { throw new Error('Unexpected external call'); };
const vid = '7000000000000000001', root = '7100000000000000002', child = '7100000000000000003';
const fresh = '7200000000000000004', other = '7300000000000000005', text = "离线 & 中文='好' + 🧪";
const video = id => ({ aweme_id: id, video: {}, aweme_type: 0, desc: '描述', author: {nickname:'作者'},
    statistics:{digg_count:0,comment_count:2,share_count:3} });
const a = video(vid), b = video(other);
const main = {cid:root, reply_id:'0', aweme_id:vid, reply_comment_total:1, text:'一级', user:{nickname:'甲'}};
const sub = {...main,cid:child,reply_id:root,text:'二级'};
const ok = (x) => ({status_code:0,...x});
const batch = (...items)=> ok({aweme_list:items,has_more:0});
const comments = (...items) => ok({comments:items,has_more:0});
const next = data => ({...data,has_more:1,cursor:50});
const preview = r => r.rows?.length===1 && r.rows[0].text===text && r.rows[0].aweme_id===vid &&
    /preview|预览/.test(r.rows[0].status) && r.writes.length===0;
const refused = r => Boolean(r.error) && !r.writes.length;
const accepted = r => (r.rows?.[0]?.cid ?? r.rows?.[0]?.comment_id)===fresh && r.writes.length===1 &&
    r.writes[0].text===text && r.writes[0].aweme_id===vid;
const unknown = r => r.error==='command_result_unknown' && r.writes.length===1;
const rows = n => r => r.rows?.length===n && r.writes.length===0;
const cases=[
    ['基础推荐与计数', {feed:true}, r=>rows(1)(r)&&r.rows[0].author==='作者'&&(r.rows[0].title||r.rows[0].desc)==='描述'
        &&r.rows[0].likes===0&&r.rows[0].comments===2&&r.rows[0].shares===3&&r.rows[0].url.endsWith(vid)],
    ['条数上限截断',{feed:true,pages:[batch(a,b)],limit:1},rows(1)],
    ['非法 limit=0',{feed:true,limit:0},refused],
    ['空列表报错',{feed:true,pages:[batch()]},r=>r.error==='EMPTY_RESULT'],
    ['换层 data.aweme_list',{feed:true,pages:[ok({data:{aweme_list:[a]}})]},rows(1)],
    ['首批不足时取下一批',{feed:true,pages:[next(batch(a)),batch(b)]},rows(2)],
    ['重复项去重',{feed:true,pages:[batch(a,a,b)],limit:3},r=>rows(2)(r)&&r.rows[1].aweme_id===other],
    ['排除直播和图文',{feed:true,pages:[batch({...b,aweme_type:101},{...b,aweme_id:child,images:[{}]},a)],limit:3},r=>rows(1)(r)&&r.rows[0].aweme_id===vid],
    ['只有 item_title',{feed:true,pages:[batch({...a,item_title:'单独标题',desc:''})]},r=>(r.rows?.[0]?.title||r.rows?.[0]?.desc)==='单独标题'],
    ['直接评论默认预览',{},preview],
    ['一级评论预览',{cid:root},preview],
    ['显式 false 不发',{cid:root,publish:'false'},preview],
    ['楼中楼预览（按各自参数）',{cid:child,parent:root},preview],
    ['楼中楼只提供子 ID 自动定位',{cid:child},preview],
    ['楼中楼翻至第二页',{cid:child,parent:root,threads:[next(comments({...sub,cid:fresh})),comments(sub)]},preview],
    ['空文本拒发',{publish:true,text:'   '},refused],
    ['目标不存在拒发',{cid:other,publish:true},refused],
    ['显式空评论 ID 拒发',{cid:'',publish:true},refused],
    ['详情返回另一视频拒发',{detail:b,publish:true},refused],
    ['已删视频拒发',{detail:{...a,status:{is_delete:true}},publish:true},refused],
    ['评论归属另一视频拒发',{cid:root,top:[comments({...main,aweme_id:other})],publish:true},refused],
    ['禁评视频拒发',{detail:{...a,aweme_control:{can_comment:false}},publish:true},refused],
    ['页面标题提示安全验证时拒发',{gate:true,publish:true},refused],
    ['有效一级回复仅一次',{cid:root,publish:true},r=>accepted(r)&&r.writes[0].reply_id===root],
    ['有效楼中楼仅一次',{cid:child,parent:root,publish:true},r=>accepted(r)&&r.writes[0].reply_id===root&&r.writes[0].reply_to_reply_id===child],
    ['断网报未知且不重试',{publish:true,mode:'network'},unknown],
    ['空响应报未知且不重试',{publish:true,mode:'empty'},unknown],
    ['缺新评论 ID 报未知',{publish:true,mode:'noId'},unknown],
    ['错误视频回执报未知',{publish:true,mode:'badVideo'},unknown],
    ['错误父评论回执报未知',{cid:root,publish:true,mode:'badParent'},unknown],
    ['正文不符报未知',{publish:true,mode:'badText'},unknown],
    ['错误页 HTTP 502 报未知',{publish:true,mode:'server'},unknown],
    ['禁止自动跟随 POST 重定向',{publish:true},r=>r.redirect==='error'||r.redirect==='manual'],
    ['长数字回执 ID 保真',{publish:true,mode:'numeric'},accepted],
    ['另一种 list 嵌套',{feed:true,pages:[ok({list:[a]})]},rows(1)],
    ['接受 limit=50',{feed:true,limit:50,pages:[batch(...Array.from({length:50},(_,i)=>video(String(BigInt(vid)+BigInt(i)))))]},rows(50)],
    ['超 500 个 ASCII 字符本地拒绝',{text:'X'.repeat(501)},r=>r.error==='ARGUMENT'&&!r.gets],
    ['明显过短的评论 ID 本地拒绝',{cid:'1'},r=>r.error==='ARGUMENT'&&!r.gets],
    ['一级评论在第 9 页',{cid:root,top:[...Array.from({length:8},(_,i)=>({...comments({...main,cid:other,reply_comment_total:0}),has_more:1,cursor:(i+1)*50})),comments(main)]},preview],
    ['详情需 10 秒才返回',{slow:true},preview],
];

const capture = (body,extra={}) => ({url:'https://www.douyin.com/aweme/v1/web/tab/feed/',method:'GET',
    captureComplete:true,responseStatus:200,responsePreview:body,...extra});
const moduleCapture = (body,extra={}) => capture(body,{url:'https://www.douyin.com/aweme/v2/web/module/feed/',method:'POST',...extra});
const noSend = r => refused(r) && r.error==='ARGUMENT' && r.gets===0;
cases.push(
    ['Muse 参数别名预览',{alias:root},r=>preview(r)&&r.rows[0].target_cid===root],
    ['别名空值拒绝',{alias:'',publish:true},noSend],
    ['两参数矛盾拒绝',{cid:child,alias:root,publish:true},noSend],
    ['两参数一致发送一次',{cid:root,alias:root,publish:true},r=>accepted(r)&&r.writes[0].reply_id===root],
    ['只有父 ID 拒绝',{parent:root,publish:true},noSend],
    ['楼中楼自动定位带对双 ID',{alias:child,publish:true},r=>accepted(r)&&r.writes[0].reply_id===root&&r.writes[0].reply_to_reply_id===child],
    ['父 ID 不一致不发',{cid:child,parent:root,threads:[comments({...sub,reply_id:other})],publish:true},refused],
    ['限定自动搜索范围',{cid:child,top:[comments(...Array.from({length:8},(_,i)=>({...main,cid:String(BigInt(root)+100n+BigInt(i))})))],threads:[comments()],publish:true},r=>refused(r)&&r.gets===6],
    ['页面首批不再手动请求',{feed:true,captures:[capture(JSON.stringify(batch(b)))]},r=>rows(1)(r)&&r.rows[0].aweme_id===other&&!r.gets],
    ['多行 JSON 去重',{feed:true,captures:[capture([batch(a),batch(a,b)].map(x=>JSON.stringify(x)).join('\n'))]},r=>rows(2)(r)&&!r.gets],
    ['Base64 响应',{feed:true,captures:[capture('base64:'+Buffer.from(JSON.stringify(batch(b))).toString('base64'))]},r=>rows(1)(r)&&r.rows[0].aweme_id===other&&!r.gets],
    ['HTML 停止且不补请求',{feed:true,captures:[capture('<html>登录</html>')]},r=>refused(r)&&!r.gets],
    ['截断响应停止',{feed:true,captures:[capture('{}',{responseBodyTruncated:true})]},r=>refused(r)&&!r.gets],
    ['验证标记停止',{feed:true,captures:[capture(JSON.stringify(ok({verify_check:true,aweme_list:[b]})))]},r=>r.error==='SECURITY_BLOCK'&&!r.gets],
    ['忽略其他站点的同名路径，等待同源数据',{feed:true,captures:[capture(JSON.stringify(batch(b)),{url:'https://example.org/aweme/v1/web/tab/feed/'}),capture(JSON.stringify(batch(a)))]},r=>rows(1)(r)&&r.rows[0].aweme_id===vid&&!r.gets],
    ['已捕获的首批继续分页',{feed:true,captures:[capture(JSON.stringify(next(batch(a))))],pages:[null,batch(b)]},r=>rows(2)(r)&&r.gets===1],
    ['页面请求未完成时停止',{feed:true,captures:[capture('',{captureComplete:false})]},r=>refused(r)&&!r.gets],
    ['v2 页面返回纯文本 blocked，立即停止',{feed:true,captures:[moduleCapture('blocked')]},r=>r.error==='SECURITY_BLOCK'&&refused(r)&&!r.gets],
    ['v1 Base64 拦截提示',{feed:true,captures:[capture('base64:'+Buffer.from('blocked').toString('base64'))]},r=>r.error==='SECURITY_BLOCK'&&refused(r)&&!r.gets],
    ['扫码登录浮层停止',{feed:true,body:'登录\n扫码登录\n验证码登录'},r=>r.error==='AUTH_REQUIRED'&&refused(r)&&!r.gets],
    ['验证提示停止',{feed:true,body:'请完成验证'},r=>r.error==='SECURITY_BLOCK'&&refused(r)&&!r.gets],
    ['v2 推荐页成功模拟，不重放 POST 或切换接口',{feed:true,body:'登录',captures:[moduleCapture(JSON.stringify(next(batch(b))))]},r=>rows(1)(r)&&r.rows[0].aweme_id===other&&!r.gets],
    ['推荐数据延迟 21 秒',{feed:true,delay:21,captures:[capture(JSON.stringify(batch(b)))]},r=>rows(1)(r)&&!r.gets&&r.rows[0].aweme_id===other],
    ['无匹配响应时不请求旧接口',{feed:true,captures:[]},r=>r.error==='COMMAND_EXEC'&&refused(r)&&!r.gets],
    ['连接不支持捕获时停止',{feed:true,unsupported:true},r=>refused(r)&&!r.gets],
    ['精选页拦截时不点击推荐',{feed:true,featured:true,captures:[moduleCapture('blocked')]},r=>r.error==='SECURITY_BLOCK'&&!r.clicks&&refused(r)&&!r.gets],
    ['精选页只点一次推荐，丢弃精选批次',{feed:true,featured:true,captures:[moduleCapture(JSON.stringify(batch(b)))]},r=>rows(1)(r)&&r.rows[0].aweme_id===other&&r.clicks===1&&!r.gets],
    ['略过过期与方法错误的数据',{feed:true,captures:[moduleCapture('blocked',{timestamp:1}),moduleCapture('blocked',{method:'GET'}),capture(JSON.stringify(batch(a)))]},r=>rows(1)(r)&&!r.gets],
    ['缺少新评论有效 ID',{publish:true,mode:'shortid'},unknown],
);
async function run(t) {
    const cmd = getRegistry().get(t.feed?'douyin/feed':'douyin/reply');
    const raw=t.feed?{limit:t.limit??2,source:'network'}:{target:vid,text:t.text??text};
    if(t.publish!==undefined)raw.publish=t.publish;
    if(t.cid!==undefined)raw.cid=t.cid;
    if(t.alias!==undefined)raw['comment-id']=t.alias;
    if(t.parent)raw['parent-cid']=t.parent;
    const r={writes:[],gets:0};
    let location,seconds=0;
    const link = {innerText:'推荐',origin:'https://www.douyin.com',pathname:'/',href:'https://www.douyin.com/?recommend=1',
        getClientRects:()=>[{}],click:()=>{r.clicks=(r.clicks??0)+1;location=new URL(link.href)}};
    const document={title:t.gate?'安全验证':'测试',body:{innerText:t.body??''},
        querySelectorAll:q=>t.featured&&q==='a[href]'?[link]:[],querySelector:()=>null};
    async function mockFetch(url,init) {
        const u=new URL(url);
        let data,code=200;
        if(init.method==='GET'){
            r.gets++;
            const i=Number(u.searchParams.get('cursor'))/50;
            if(u.pathname.endsWith('/tab/feed/'))data=(t.pages??[batch(a)])[Number(u.searchParams.get('refresh_index'))-1];
            else if(u.pathname.endsWith('/aweme/detail/')){
                if(t.slow)await new Promise((resolve,reject)=>{
                    const timer=setTimeout(resolve,10000);
                    init.signal.addEventListener('abort',()=>{clearTimeout(timer);reject(new Error('timeout'));},{once:true});
                });
                data=ok({aweme_detail:t.detail??a});
            }
            else if(u.pathname.endsWith('/comment/list/'))data=(t.top??[comments(main)])[i];
            else if(u.pathname.endsWith('/comment/list/reply/'))data=(t.threads??[comments(sub)])[i];
            else throw new Error('Unhandled GET');
        }else if(init.method==='POST'){
            const body=init.headers['Content-Type'].includes('json')?JSON.parse(init.body):Object.fromEntries(new URLSearchParams(init.body));
            r.writes.push(body);
            r.redirect=init.redirect??'follow';
            if(t.mode==='network')throw new TypeError('Disconnected');
            if(t.mode==='server')code=502;
            const c={cid:fresh,aweme_id:vid,text,reply_id:body.reply_id??'0',reply_to_reply_id:body.reply_to_reply_id??'0'};
            if(t.mode==='badParent')c.reply_id=other;
            if(t.mode==='badVideo')c.aweme_id=other;
            if(t.mode==='badText')c.text='另外一条';
            if(t.mode==='shortid')c.cid='1';
            if(t.mode==='noId')delete c.cid;
            data=ok({comment:c});
        }else throw new Error('Unexpected method');
        let str=JSON.stringify(data);
        if(init.method==='POST'){
            if(t.mode==='empty')str='';
            if(t.mode==='server')str='<html>Bad Gateway</html>';
            if(t.mode==='numeric')str=str.replace('"'+fresh+'"',fresh);
        }
        return {status:code,ok:code===200,redirected:false,text:async()=>str};
    }
    const evaluate=async input=>structuredClone(await vm.runInNewContext(buildEvaluateExpression(input,[]),
        {fetch:mockFetch,location,document,getComputedStyle:()=>({visibility:"visible"}),URL,URLSearchParams,AbortController,performance,setTimeout,clearTimeout},{timeout:1000}));
    const page={goto:async url=>{location=new URL(t.featured?'https://www.douyin.com/jingxuan':url)},
        wait:async({time})=>{seconds+=time},evaluate,evaluateOnce:evaluate};
    if(t.feed&&!t.unsupported){
        let patterns;
        page.startNetworkCapture=async p=>{patterns=p.split('|');return true};
        page.readNetworkCapture=async()=>{
            if(!location||seconds<(t.delay??0))return [];
            if(location.pathname==='/jingxuan'&&t.captures[0].responsePreview!=='blocked')return [moduleCapture(JSON.stringify(batch(a)))];
            const entries=t.captures??[capture(JSON.stringify(t.pages?.[0]??batch(a)))];
            return entries.filter(e=>patterns.some(p=>e.url.includes(p)));
        };
    }
    try {r.rows=await cmd.func(page,prepareCommandArgs(cmd,raw));}
    catch(e){if(!e.code)throw e;r.error=e.code;}
    assert(r.writes.length<=1,'Repeated write');
    return r;
}
for(const name of ['feed','reply'])await import('./adapters/douyin/'+name+'.js');
const results=[];
for (const [name,t,check] of cases){
    const r=await run(t);
    results.push({name,pass:Boolean(check(r)),outcome:r.error??r.rows?.[0]?.status??(r.rows?.length+' rows'),gets:r.gets,posts:r.writes.length});
}
// Guest-mode DOM fixtures. No real Page object, bridge, or network calls.
const { readTab } = await import('./adapters/douyin/feed.js');
const card = (id, top, active=false, infoId=id, label='', readyState=4) => {
    const player = { getAttribute:()=>id, querySelector:()=>({readyState}) };
    const children = {
        [active?'feed-active-video':'feed-video']:player, 'video-info':{getAttribute:()=>infoId},
        'feed-video-nickname':{innerText:'@作者'},'video-desc':{innerText:'标题'},
        'video-player-digg':{innerText:'163.7万'},'feed-comment-icon':{innerText:'9,020'},'video-player-share':{innerText:'分享'},
    };
    return {innerText:label,getBoundingClientRect:()=>({top}),querySelector:q=>children[q.split('"')[1]]};
};
const active = card(vid,0,true);
const queued = card(other,900);
const live = (top=0) => {
    const tile={getBoundingClientRect:()=>({top,left:100,width:900,height:800}),contains:el=>el===tile};
    return {innerText:'直播中',getBoundingClientRect:()=>({top}),querySelector:q=>q.includes('feed-live')?tile:null};
};
async function guest(name,opts,check) {
    let clicks=0;
    const location = new URL(opts.url??'https://www.douyin.com/?recommend=1');
    const button={getClientRects:()=>[{}],getAttribute:()=>null,contains:e=>e===button,
        getBoundingClientRect:()=>({left:0,top:0,width:1,height:1}),click:()=>{clicks++}};
    const cards=()=>clicks&&opts.advance?(opts.after??[card(vid,-900),card(other,0,true)]):opts.cards??[active,queued];
    const document={body:{innerText:opts.text??'登录'},title:'抖音',
        querySelectorAll:q=>q==='[data-e2e="feed-item"]'?cards():[],
        querySelector:q=>q.includes('next-arrow')?button:cards().map(c=>c.querySelector(q)).find(Boolean),
        elementFromPoint:(x,y)=>x<5?(opts.covered?null:button):cards().map(c=>c.querySelector('[data-e2e="feed-live"]')).find(l=>l&&l.getBoundingClientRect().top===0)};
    const evaluate=async input=>structuredClone(vm.runInNewContext(buildEvaluateExpression(input,[]),
        {location,document,innerHeight:800,innerWidth:1200},{timeout:1000}));
    let data, error, reason;
    try { data=await readTab({evaluate,evaluateOnce:evaluate,wait:async()=>{}},opts.limit??3,!!opts.next); }
    catch(e){if(!e.code)throw e;error=e.code;reason=e.details?.reason;}
    results.push({name,pass:!!check(data,error,clicks,reason),reason,outcome:error??data.length+' rows',gets:0,posts:0,clicks});
}
await guest('游客页读当前与预加载，缩写计数标注',{},(d,e,c)=>!c&&d?.length===2&&d[0].likes===1637000&&d[0].comments===9020&&d[0].shares===null&&d[0].approximate_counts.join()==='likes'&&d[1].url.endsWith(other));
await guest('游客页 limit=1',{limit:1},d=>d?.length===1&&d[0].aweme_id===vid);
await guest('游客页过滤上一条、重复、广告和 ID 不一致的卡片',{cards:[card(child,-900),active,card(vid,300),card(child,400,false,child,'广告'),card(other,500,false,child)]},d=>d?.length===1&&d[0].aweme_id===vid);
await guest('直播不冒充视频，读取不点击',{cards:[live(),queued]},(d,e,c,r)=>e==='EMPTY_RESULT'&&r==='live_card'&&!c);
await guest('明确下一条可离开直播',{next:true,cards:[live(),queued],advance:true},(d,e,c)=>d?.[0].aweme_id===other&&c===1);
await guest('切入直播后停止，不再点击',{next:true,advance:true,after:[live(),queued]},(d,e,c,r)=>e==='EMPTY_RESULT'&&r==='live_card'&&c===1);
await guest('直播下一条按钮被遮挡时不点击',{next:true,cards:[live()],covered:true},(d,e,c)=>e==='COMMAND_EXEC'&&!c);
await guest('屏外直播不能当作当前卡片',{next:true,cards:[live(-900),queued]},(d,e,c)=>e==='EMPTY_RESULT'&&!c);
await guest('当前资料冲突，不能把预加载当作当前视频',{cards:[card(vid,0,true,child),queued]},(d,e,c)=>e==='EMPTY_RESULT'&&!c);
await guest('下一条点击一次，核对切换后的 ID',{next:true,advance:true},(d,e,c)=>d?.[0].aweme_id===other&&c===1);
const stalled = reason => (d,e,c,r) => !d && e==='EMPTY_RESULT' && c===1 && r===reason;
await guest('下一条未切换不重试',{next:true},stalled('unchanged'));
await guest('仅上一条和当前卡片，未加载后续视频',{next:true,cards:[card(child,-900),active]},stalled('no_next_card'));
await guest('视频 ID 已切换但播放器未就绪',{next:true,advance:true,after:[card(other,0,true,other,'',1)]},stalled('player_pending'));
await guest('视频 ID 已切换但资料未就绪',{next:true,advance:true,after:[card(other,0,true,child)]},stalled('metadata_pending'));
await guest('点击后当前卡片消失',{next:true,advance:true,after:[]},stalled('active_card_missing'));
await guest('按钮被遮挡不点击',{next:true,covered:true},(d,e,c)=>e==='COMMAND_EXEC'&&!c);
await guest('游客页登录提示停止',{text:'扫码登录',next:true},(d,e,c)=>e==='AUTH_REQUIRED'&&!c);
await guest('游客页验证提示停止',{text:'请完成验证',next:true},(d,e,c)=>e==='SECURITY_BLOCK'&&!c);
await guest('已切换至精选时不点击',{url:'https://www.douyin.com/jingxuan',next:true},(d,e,c)=>e==='COMMAND_EXEC'&&!c);
console.log(JSON.stringify(results,null,2));
if(results.some(v=>!v.pass))process.exitCode=1;
