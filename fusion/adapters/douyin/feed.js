/** Douyin homepage recommendations. Read the recommendation tab in the current browser session. */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { decimalId, preserveLargeId, numericOrNull, requireCount, unwrapEvaluateResult } from './_shared/official.js';
import { checkData, checkGate, checkPage, isNonVideo, readDouyin } from './_shared/web.js';

const MAX_LIMIT = 50;
const MAX_BATCHES = 8;
const TAB_FEED = '/aweme/v1/web/tab/feed/';
const MODULE_FEED = '/aweme/v2/web/module/feed/';
const FIRST_BATCH_SECONDS = 30;

function feedPath(entry, since) {
    if (entry?.timestamp && entry.timestamp < since) return null;
    let url;
    try { url = new URL(entry.url); } catch { return null; }
    if (url.origin !== 'https://www.douyin.com') return null;
    if (url.pathname === MODULE_FEED && entry.method === 'POST') return MODULE_FEED;
    if (url.pathname === TAB_FEED && (!entry.method || entry.method === 'GET')) return TAB_FEED;
    return null;
}

// Evaluate only rendered login/verification prompts. A lone navbar login button is common.
async function feedRoute(page) {
    await checkPage(page);
    const state = unwrapEvaluateResult(await page.evaluate(() => {
        const text = document.body?.innerText ?? '';
        if (/安全验证|拖动滑块|人机验证|请完成验证/.test(text)) return 'verification';
        if (/扫码登录|请先登录|登录后(?:继续观看|查看推荐|即可观看)/.test(text)) return 'login';
        return location.pathname;
    }));
    if (state === 'login' || state === 'verification') checkGate(state);
    return state;
}

// Inspect only this navigation's recommendation responses. Never log URLs,
// headers or response text. Reject incomplete, gated or unrecognised bodies.
function decodeFeed(entry, path) {
    const status = Number(entry.responseStatus ?? entry.status);
    if (!Number.isInteger(status) || status < 100 || status > 599) {
        throw new CommandExecutionError('推荐请求缺少有效的 HTTP 状态码，已停止读取');
    }
    if (status !== 200) throw new CommandExecutionError('推荐请求返回 HTTP ' + status + '，已停止读取');
    if (entry.responseBodyTruncated || entry.bodyTruncated) {
        throw new CommandExecutionError('浏览器捕获的推荐响应被截断，已停止读取');
    }
    const body = entry.responsePreview ?? entry.body;
    if (body && typeof body === 'object') return [checkData(body, path)];
    if (!body || typeof body !== 'string') throw new CommandExecutionError('推荐页没有可读取的响应正文');
    const raw = body.startsWith('base64:') ? Buffer.from(body.slice(7), 'base64').toString('utf8') : body;
    if (/^blocked$/i.test(raw.trim())) {
        throw new CliError('SECURITY_BLOCK', '抖音推荐请求返回 blocked（HTTP 200），已停止读取',
            '请在浏览器检查推荐页能否正常播放，以及是否需要登录或验证。');
    }
    let frames;
    try {
        frames = [JSON.parse(raw, preserveLargeId)];
    } catch {
        // Accept only complete newline-delimited JSON records, never partial HTML or script fragments.
        try {
            frames = raw.trim().split(/\r?\n/).filter(s => s.trim()).map(s => JSON.parse(s, preserveLargeId));
        } catch {
            throw new CommandExecutionError('推荐页返回非 JSON 内容，已停止。请在浏览器核对页面及验证状态。');
        }
        if (!frames.length) throw new CommandExecutionError('推荐页返回空响应');
    }
    return frames.map(frame => checkData(frame, path));
}

async function firstBatches(page) {
    const capture = typeof page.startNetworkCapture === 'function' && typeof page.readNetworkCapture === 'function'
        && await page.startNetworkCapture(TAB_FEED + '|' + MODULE_FEED) !== false;
    if (!capture) throw new CommandExecutionError('浏览器未提供推荐响应读取能力，请检查 OpenCLI Browser Bridge 连接');
    await page.readNetworkCapture();
    let since = Date.now();
    await page.goto('https://www.douyin.com/?recommend=1');
    let switched = false;
    for (let i = 0; i <= FIRST_BATCH_SECONDS; i++) {
        if (i) await page.wait({ time: 1 });
        const route = await feedRoute(page);
        const entries = await page.readNetworkCapture({ retainIncomplete: true });
        const complete = [];
        let pending = false;
        for (const entry of entries) {
            const path = feedPath(entry, since);
            if (!path) continue;
            if (entry.captureComplete === false) { pending = true; continue; }
            // A denial also stops navigation when the landing page is Featured.
            const frames = decodeFeed(entry, path);
            if (route === '/') complete.push({ path, frames });
        }
        if (complete.length) {
            return {
                frames: complete.flatMap(batch => batch.frames),
                legacy: complete.every(batch => batch.path === TAB_FEED),
            };
        }
        if (i === FIRST_BATCH_SECONDS) {
            if (pending) throw new CommandExecutionError('推荐页响应尚未完成，已停止');
            break;
        }
        // The homepage can redirect to Featured. Only follow a visible same-origin
        // Recommendation link once. Never submit or replay a module POST.
        if (!pending && !switched && route === '/jingxuan') {
            const beforeClick = Date.now();
            switched = unwrapEvaluateResult(await page.evaluate(() => {
                const link = [...document.querySelectorAll('a[href]')].find(a =>
                    a.innerText?.trim() === '推荐' && a.origin === location.origin &&
                    a.pathname === '/' && new URL(a.href).searchParams.get('recommend') === '1' &&
                    a.getClientRects().length && getComputedStyle(a).visibility === 'visible');
                if (!link) return false;
                link.click();
                return true;
            }));
            if (switched) since = beforeClick;
        }
    }
    throw new CommandExecutionError('等待推荐页超时，未收到可用的推荐数据。请检查浏览器中的推荐页、登录和验证状态。');
}

function count(value) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null;
    const n = numericOrNull(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export function toFeedRow(item, rank) {
    if (!item || isNonVideo(item)) return null;
    if (!item.video && item.aweme_type !== 0 && item.media_type !== 4) return null;
    const id = decimalId(item.aweme_id);
    if (!id) throw new CommandExecutionError('推荐视频缺少可靠的 aweme_id');
    const stats = item.statistics;
    return {
        rank,
        aweme_id: id,
        title: [item.item_title, item.desc].find(s => typeof s === 'string' && s.trim())?.trim() ?? '',
        author: typeof item.author?.nickname === 'string' ? item.author.nickname : '',
        likes: count(stats?.digg_count),
        comments: count(stats?.comment_count),
        shares: count(stats?.share_count),
        url: `https://www.douyin.com/video/${id}`,
    };
}

const RECOMMEND_URL = 'https://www.douyin.com/?recommend=1';

// Runs inside the browser. Use only the recommendation cards the page rendered.
function visibleFeed(advanceFrom) {
    if (location.href !== 'https://www.douyin.com/?recommend=1') return null;
    const entries = [...document.querySelectorAll('[data-e2e="feed-item"]')];
    const cards = entries.map(card => {
        const find = key => card.querySelector('[data-e2e="' + key + '"]');
        const text = key => find(key)?.innerText?.trim() ?? '';
        const active = find('feed-active-video');
        const player = active ?? find('feed-video');
        const id = player?.getAttribute('data-e2e-vid');
        const video = player?.querySelector('video');
        const valid = video && /^[1-9]\d{9,24}$/.test(id) && id === find('video-info')?.getAttribute('data-e2e-aweme-id')
            && !/^(广告|直播|图文)$/m.test(card.innerText);
        return {
            top: card.getBoundingClientRect().top, active: !!active, id, ready: video?.readyState >= 2,
            item: valid ? { id, title: text('video-desc'), author: text('feed-video-nickname').replace(/^@/, ''),
                likes: text('video-player-digg'), comments: text('feed-comment-icon'), shares: text('video-player-share') } : null,
        };
    });
    const active = cards.filter(c => c.active);
    // Live tiles have no feed-active-video or aweme ID. Only recognise a tile
    // covering the viewport centre, with its own centre unobstructed.
    const liveSlot = entries.findIndex(card => {
        const tile = card.querySelector('[data-e2e="feed-live"]');
        if (!tile) return false;
        const { left, top, width, height } = tile.getBoundingClientRect();
        return left < innerWidth / 2 && left + width > innerWidth / 2
            && top < innerHeight / 2 && top + height > innerHeight / 2
            && tile.contains(document.elementFromPoint(left + width / 2, top + height / 2));
    });
    if (active.length + Number(liveSlot >= 0) !== 1) return null;
    const current = active[0];
    const key = current ? current.id : 'live:' + liveSlot;
    if (advanceFrom !== undefined) {
        // Recheck the card and hit target in the same task as the single click.
        const button = document.querySelector('[data-e2e="video-switch-next-arrow"]');
        if (key !== advanceFrom || !button?.getClientRects().length ||
            button.getAttribute('aria-disabled') === 'true') return false;
        const rect = button.getBoundingClientRect();
        if (!button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2))) return false;
        button.click();
        return true;
    }
    if (!current) return { live: true, activeId: key };
    const upcoming = cards.filter(c => !c.active && c.top > current.top).sort((a, b) => a.top - b.top);
    return {
        activeId: current.id, ready: current.ready,
        hasNextCard: upcoming.some(c => c.id && c.id !== current.id),
        items: [current, ...upcoming].map(c => c.item).filter(Boolean),
    };
}

function pageCount(value) {
    const match = /^(\d+(?:\.\d+)?)(万|亿)?$/.exec(value.replace(/[,，]/g, ''));
    if (!match) return null;
    const multiplier = match[2] === '亿' ? 1e8 : match[2] === '万' ? 1e4 : 1;
    return count(Math.round(Number(match[1]) * multiplier));
}

export async function readTab(page, limit, next = false) {
    let previous;
    let last;
    // Give the player its own readiness budget after the single click.
    for (let i = 0; i <= 10; i++) {
        if (i) await page.wait({ time: 0.5 });
        if (await feedRoute(page) !== '/') throw new CommandExecutionError('标签页已离开推荐页');
        const snapshot = unwrapEvaluateResult(await page.evaluate(visibleFeed));
        last = snapshot;
        if (snapshot?.live) {
            if (!next || previous) {
                const hint = previous ? '点击后当前为直播，已停止，未继续翻页' : '当前为直播，没有短视频数据。可用 --next 切换一次';
                throw Object.assign(new EmptyResultError('douyin feed', hint),
                    { details: { reason: 'live_card', clicks: previous ? 1 : 0 } });
            }
        } else if (!/^[1-9]\d{9,24}$/.test(snapshot?.activeId) || !snapshot.ready || previous === snapshot.activeId) continue;
        if (next && !previous) {
            previous = snapshot.activeId;
            const moved = unwrapEvaluateResult(await page.evaluateOnce(
                '(' + visibleFeed.toString() + ')(' + JSON.stringify(previous) + ')'));
            if (!moved) throw new CommandExecutionError('未找到可用的下一条按钮，或当前视频已经改变');
            i = 0;
            continue;
        }
        const rows = [];
        const seen = new Set();
        for (const item of snapshot.items) {
            if (seen.has(item.id) || !item.author) continue;
            seen.add(item.id);
            const row = { rank: rows.length + 1, aweme_id: item.id, title: item.title, author: item.author,
                likes: pageCount(item.likes), comments: pageCount(item.comments), shares: pageCount(item.shares),
                url: 'https://www.douyin.com/video/' + item.id };
            const approximate = ['likes', 'comments', 'shares'].filter(key => row[key] !== null && /[万亿]$/.test(item[key]));
            if (approximate.length) row.approximate_counts = approximate;
            rows.push(row);
            if (rows.length >= limit) break;
        }
        if (rows.length && rows[0].aweme_id === snapshot.activeId) return rows;
    }
    if (!previous) throw new EmptyResultError('douyin feed', '推荐页尚无可读取的视频卡片');
    let reason, hint;
    if (!last?.activeId) {
        reason = 'active_card_missing';
        hint = '点击后无法定位当前视频，请在浏览器查看页面是否发生变化';
    } else if (last.activeId !== previous) {
        reason = last.ready ? 'metadata_pending' : 'player_pending';
        hint = last.ready ? '视频已切换，但资料不完整。请先去掉 --next 读取当前视频' :
            '视频已切换，播放器尚未就绪。请等待播放后去掉 --next 读取当前视频';
    } else if (!last.hasNextCard) {
        reason = 'no_next_card';
        hint = '点击后仍是原视频，页面没有加载出后续视频卡片。请先在网页确认能否手动切换，勿连续执行 --next';
    } else {
        reason = 'unchanged';
        hint = '页面已有后续视频，但点击后当前视频未变。请检查播放器或弹窗';
    }
    throw Object.assign(new EmptyResultError('douyin feed', hint), { details: { reason, clicks: 1 } });
}

// Use the same bind/unbind operations as OpenCLI 2.2.0 browser commands.
// Restrict discovery to one exact URL and never refresh or close the borrowed tab.
async function fromOpenTab(host, limit, next, required) {
    const { Page } = await import('@jackwener/opencli/browser/page');
    if (!(host instanceof Page)) {
        if (required) throw new CommandExecutionError('读取已打开的推荐页需要 Chrome Browser Bridge');
        return null;
    }
    const { bindTab, sendCommand } = await import(new URL('daemon-client.js', import.meta.resolve('@jackwener/opencli/browser/page')));
    const route = { contextId: host.contextId, preferredContextId: host.preferredContextId };
    const tabs = await sendCommand('chrome-call', { surface: 'browser', ...route,
        chromeMethod: 'tabs.query', chromeArgs: [{ url: RECOMMEND_URL }] });
    const matching = tabs.filter(tab => tab.url === RECOMMEND_URL && !tab.incognito);
    if (!matching.length && !required) return null;
    if (matching.length !== 1 || matching[0].discarded) {
        throw new CommandExecutionError('请在当前 Chrome 配置中打开并保留一个可播放的推荐页 ' + RECOMMEND_URL);
    }
    const session = 'dy-feed-' + process.pid + '-' + Date.now();
    const tab = new Page(session, undefined, host.contextId, undefined, 'browser', undefined, host.preferredContextId);
    await bindTab(session, { ...route, url: RECOMMEND_URL });
    try {
        return await readTab(tab, limit, next);
    } finally {
        await sendCommand('close-window', { session, surface: 'browser', ...route });
    }
}

cli({
    site: 'douyin',
    name: 'feed',
    access: 'read',
    description: '获取抖音推荐视频，优先读已打开的推荐页。页面缩写计数为近似值，JSON 用 approximate_counts 标注',
    domain: 'www.douyin.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: false,
    example: 'opencli douyin feed --limit 5 -f json',
    args: [
        { name: 'source', default: 'auto', choices: ['auto', 'tab', 'network'], help: 'auto 优先读取已打开的推荐页，tab 只读该页，network 使用独立页面' },
        { name: 'next', type: 'bool', default: false, help: '在已打开的推荐页切换一次到下一条，默认不切换' },
        { name: 'limit', type: 'int', valueRequired: true, default: 10, help: '最多返回的视频数（1–50，实际可能更少）' },
    ],
    columns: ['rank', 'aweme_id', 'title', 'author', 'likes', 'comments', 'shares', 'url'],
    validateArgs: args => { requireCount(args.limit, 10, MAX_LIMIT); },
    func: async (page, kwargs) => {
        const limit = requireCount(kwargs.limit, 10, MAX_LIMIT);
        if (kwargs.next === true && kwargs.source === 'network') throw new CommandExecutionError('--next 仅适用于已打开的推荐页');
        if (kwargs.source !== 'network') {
            const rows = await fromOpenTab(page, limit, kwargs.next === true, kwargs.next === true || kwargs.source === 'tab');
            if (rows) return rows;
        }
        const { frames: captured, legacy } = await firstBatches(page);

        const rows = [];
        const seen = new Set();
        let filterGids = '';
        for (let batch = 1; batch <= MAX_BATCHES; batch++) {
            if (!captured.length) {
                if (!legacy) break;
                await page.wait({ time: 2 });
                if (await feedRoute(page) !== '/') throw new CommandExecutionError('已离开推荐页，停止翻页');
            }
            const data = captured.shift() ?? await readDouyin(page, 'tab/feed', {
                device_platform: 'webapp', channel: 'channel_pc_web', pc_client_type: '1',
                count: String(Math.min(10, limit - rows.length)), video_type_select: '1',
                refresh_index: String(batch), pull_type: '1', filterGids,
            });
            const items = data.aweme_list ?? data.data?.aweme_list ?? data.list ?? data.data?.list;
            if (!Array.isArray(items)) throw new CommandExecutionError('推荐流缺少 aweme_list 或 list 数组');
            if (!items.length && captured.length) continue;
            if (!items.length) break;
            const before = seen.size;
            for (const item of items) {
                const id = decimalId(item?.aweme_id);
                if (seen.has(id)) continue;
                if (id) seen.add(id);
                const row = toFeedRow(item, rows.length + 1);
                if (row) rows.push(row);
                if (rows.length === limit) return rows;
            }
            const more = data.has_more ?? data.data?.has_more;
            if (!captured.length && (seen.size === before || ![1, true, '1'].includes(more))) break;
            filterGids = decimalId(items.at(-1)?.aweme_id);
            if (!filterGids && !captured.length) break;
        }
        if (!rows.length) throw new EmptyResultError('douyin feed', '没有可用的推荐视频，请核对登录状态、推荐页与接口字段');
        return rows;
    },
});
