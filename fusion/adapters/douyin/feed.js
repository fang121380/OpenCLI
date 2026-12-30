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
    if (Number(entry.responseStatus ?? entry.status) !== 200 || entry.responseBodyTruncated || entry.bodyTruncated) {
        throw new CommandExecutionError('推荐页响应被拒绝或截断，已停止读取');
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

cli({
    site: 'douyin',
    name: 'feed',
    access: 'read',
    description: '获取抖音首页推荐视频，按推荐顺序去重并列出互动数据',
    domain: 'www.douyin.com',
    strategy: Strategy.COOKIE,
    browser: true,
    navigateBefore: false,
    example: 'opencli douyin feed --limit 5 -f json',
    args: [
        { name: 'limit', type: 'int', valueRequired: true, default: 10, help: '最多返回的视频数（1–50，实际可能更少）' },
    ],
    columns: ['rank', 'aweme_id', 'title', 'author', 'likes', 'comments', 'shares', 'url'],
    validateArgs: args => { requireCount(args.limit, 10, MAX_LIMIT); },
    func: async (page, kwargs) => {
        const limit = requireCount(kwargs.limit, 10, MAX_LIMIT);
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
