// 手番表示・持ち時間・分析画面の文の中のマーク (16×16 の線画)。盤面のマスは文字で描く
// フォントの O と 0 はほぼ同じ形なので、文字ではなく図形で描く (O は真円)。ここに無いマークは文字で出す
const MARK_ICONS = {
    'X': '<path d="M3.5 3.5l9 9M12.5 3.5l-9 9"/>',
    'O': '<circle cx="8" cy="8" r="4.8"/>',
    'Δ': '<path d="M8 3L13.5 12.5H2.5Z"/>',
    '#': '<path style="stroke-width: 3" d="M5.5 2v12M10.5 2v12M2 5.5h12M2 10.5h12"/>', // 細めにしないと中の隙間がつぶれる
};

// 線画の中身 (無いマークは null)。SVG の中に置くときに使う (線の色・太さと塗りなしは、置く側で指定する)
export const markIconPaths = mark => MARK_ICONS[mark] ?? null;

// HTML の文字列に埋め込む線画 (無いマークは null)
export const markIconSvg = mark => (MARK_ICONS[mark]
    ? `<svg viewBox="0 0 16 16" role="img" aria-label="${mark}">${MARK_ICONS[mark]}</svg>`
    : null);

export function setMarkIcon(node, mark) {
    if (node.dataset.mark === mark) return;
    node.dataset.mark = mark;
    if (MARK_ICONS[mark]) {
        node.innerHTML = markIconSvg(mark);
    } else {
        node.textContent = mark;
    }
}
