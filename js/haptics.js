// 振動。パターンは gameConfig.js の HAPTICS。
// - Vibration API (navigator.vibrate) がある環境 (Android の Chrome など): パターンどおりに振動する。
//   ブラウザの制限で、ページを一度触った後でないと振動しない (START を押した後は CPU の手番でも振動する)。
// - iPhone / iPad (Vibration API が無い): iOS 18 以降の Safari では、スイッチ部品 (<input type="checkbox" switch>) を
//   切り替えると本体が短く「コツッ」と鳴る。それを使い、HAPTICS.iosTap の名前のときだけ 1 回鳴らす。
//   長さとパターンは指定できない。効かない環境 (iOS 17 以前など) では何も起きない。
// - どちらでもない環境では何もしない (supported() が false。振動の ON / OFF のボタンも出さない)。

import { HAPTICS } from './gameConfig.js';

// パソコンの Chrome にも navigator.vibrate はあるが振動しないので、タッチ操作の端末に限る
const touch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;
const hasVibrate = touch && typeof navigator.vibrate === 'function';
// iPadOS は Mac と名乗るので、タッチ点の数で見分ける
const isIOS = !hasVibrate && touch
    && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));

let enabled = true;
let iosSwitch = null;

export function supported() {
    return hasVibrate || isIOS;
}

export function setEnabled(value) {
    enabled = value;
    if (!enabled && hasVibrate) navigator.vibrate(0);
}

// name: HAPTICS.patterns のキー
export function play(name) {
    if (!enabled) return;
    const pattern = HAPTICS.patterns[name];
    if (!pattern) return;
    try {
        if (hasVibrate) {
            if (pattern.length > 0) navigator.vibrate(pattern);
        } else if (isIOS && HAPTICS.iosTap.includes(name)) {
            iosTap();
        }
    } catch (err) {
        // 振動できなくても動作は続ける
    }
}

function iosTap() {
    if (!iosSwitch) {
        const label = document.createElement('label');
        label.setAttribute('aria-hidden', 'true');
        label.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;opacity:0;pointer-events:none;';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.setAttribute('switch', '');
        input.tabIndex = -1;
        label.appendChild(input);
        document.body.appendChild(label);
        iosSwitch = label;
    }
    iosSwitch.click();
}
