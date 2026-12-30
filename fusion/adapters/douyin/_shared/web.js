import { AuthRequiredError, CliError, CommandExecutionError } from '@jackwener/opencli/errors';
import { browserFetch, unwrapEvaluateResult } from './official.js';

// Runs in the page. Never dismiss a dialog or interact with a challenge.
export function pageGate() {
    if (location.origin !== 'https://www.douyin.com') return 'origin';
    const visible = selector => [...document.querySelectorAll(selector)].some(el =>
        el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"]')]
        .filter(el => el.getClientRects().length).map(el => el.innerText).join('\n');
    if (visible('[id*="captcha" i], [class*="captcha" i], iframe[src*="verify"]')
        || /安全验证|验证码|人机验证|安全校验/.test(document.title + '\n' + dialogs)) return 'verification';
    if (visible('[class*="login-mask" i], [class*="LoginMask"], [class*="login-modal" i], [data-e2e="login-modal"]')
        || /登录抖音|请先登录|扫码登录/.test(dialogs)) return 'login';
    return 'ok';
}

export function isNonVideo(item) {
    return [item.is_ads, item.is_ad].some(flag => [true, 1, '1'].includes(flag))
        || !!item.live_room || (!!item.room_id_str && item.room_id_str !== '0')
        || !!item.images?.length || !!item.image_post_info || [68, 101].includes(Number(item.aweme_type));
}

export function checkGate(state) {
    if (state === 'ok') return;
    if (state === 'login') throw new AuthRequiredError('www.douyin.com', '抖音显示登录提示，操作已停止');
    if (state === 'verification') throw new CliError('SECURITY_BLOCK', '抖音要求验证，操作已停止');
    throw new CommandExecutionError('无法确认当前抖音页面或目标，已停止操作');
}

export async function checkPage(page) {
    checkGate(unwrapEvaluateResult(await page.evaluate(pageGate)));
}

export function checkData(data, path) {
    if (data?.verify_check || data?.verify_info || data?.search_nil_info?.search_nil_type === 'verify_check') {
        checkGate('verification');
    }
    if (data?.status_code !== 0) throw new CommandExecutionError(`抖音 ${path} 未返回成功状态码`);
    return data;
}

export async function readDouyin(page, path, params) {
    await checkPage(page);
    const query = new URLSearchParams({ aid: '6383', ...params });
    const data = await browserFetch(page, 'GET', `https://www.douyin.com/aweme/v1/web/${path}/?${query}`,
        { timeoutMs: 30000 });
    return checkData(data, path);
}
