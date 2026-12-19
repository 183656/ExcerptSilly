/* Excerpt (발췌) – SillyTavern extension  v0.1.1
 *
 * 원칙: 원본 채팅 / 원본 테마는 절대 수정하지 않는다.
 *  - 채팅은 "읽기만" 한다 (선택 영역 복제)
 *  - 모든 결과물은 확장이 만든 오버레이 안에서만 존재한다
 *  - 테마는 현재 적용된 CSS 변수를 읽어서 쓸 뿐, 덮어쓰지 않는다
 */

const KEY = 'excerpt';
const STAGE_W = 480; // 발췌 이미지의 기준 가로 폭(px)
const DEFAULTS = {
    useWindow: true, includeTopbar: false, includeSendbar: false,
    showCharName: true, showCharAvatar: true, showUserName: true, showUserAvatar: true,
    gapStyle: 'dots', gapCustom: '',
    radius: 'soft',
};
const FRAME_RADIUS = { square: 0, soft: 16, round: 44 }; // 발췌 이미지 전체 모서리
// CSS 파일이 덮어써지거나 일부 속성(inset 등)이 안 먹는 환경에서도 창이 보이도록 핵심 배치는 인라인으로 건다
const OV_STYLE = 'position:fixed!important;left:0!important;top:0!important;margin:0!important;transform:none!important;z-index:100000!important;display:flex!important;box-sizing:border-box;align-items:center;justify-content:center;background:rgba(0,0,0,.65);';

const ALLOWED = new Set(['P', 'BR', 'EM', 'I', 'STRONG', 'B', 'Q', 'U', 'S', 'DEL', 'CODE', 'PRE', 'BLOCKQUOTE', 'SPAN', 'UL', 'OL', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'SUB', 'SUP', 'MARK', 'SMALL']);
const DROP = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'IMG', 'VIDEO', 'AUDIO', 'SVG', 'OBJECT', 'EMBED', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'FORM', 'LINK', 'META', 'CANVAS']);

const LIBS = [
    ['https://cdn.jsdelivr.net/npm/html2canvas-pro@1.5.8/dist/html2canvas-pro.min.js', 'html2canvasPro'],
    ['https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js', 'html2canvas'],
];

const state = {
    ready: false,
    float: null,
    basket: [],      // "+" 로 쌓아둔 구간들
    snap: null,      // 현재 드래그한 구간 스냅샷 { segs, rect }
    pressUntil: 0,   // 플로팅 버튼을 누른 직후에는 선택 갱신을 잠깐 쉰다 (시간 기반이라 "고착" 불가)
    mouseDown: false,
    selTimer: 0,
    preview: null,
};

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const el = (tag, cls, html) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isMobile = () => matchMedia('(max-width: 1000px), (pointer: coarse)').matches;
const toast = (type, msg) => { try { window.toastr?.[type]?.(msg); } catch { /* noop */ } };
const ctx = () => window.SillyTavern?.getContext?.();

function getSettings() {
    const store = ctx()?.extensionSettings ?? (window.__excerptFallback ??= {});
    const s = (store[KEY] ??= {});
    for (const [k, v] of Object.entries(DEFAULTS)) if (s[k] === undefined) s[k] = v;
    if (!(s.radius in FRAME_RADIUS)) s.radius = 'soft'; // 이전 버전의 'auto' 정리
    return s;
}
const saveSettings = () => ctx()?.saveSettingsDebounced?.();

/* ---------- 선택 영역 → 구간(segment) ---------- */
function sanitize(node) {
    const out = document.createDocumentFragment();
    const walk = (src, dst) => {
        for (const n of src.childNodes) {
            if (n.nodeType === 3) { dst.appendChild(document.createTextNode(n.nodeValue)); continue; }
            if (n.nodeType !== 1) continue;
            const tag = n.tagName.toUpperCase();
            if (DROP.has(tag)) continue;
            if (ALLOWED.has(tag)) {
                const c = document.createElement(tag.toLowerCase());
                walk(n, c);
                dst.appendChild(c);
            } else {
                walk(n, dst); // 모르는 태그는 껍데기만 벗기고 내용은 유지
            }
        }
    };
    walk(node, out);
    const d = document.createElement('div');
    d.appendChild(out);
    return d.innerHTML;
}

function snapshotSelection() {
    const sel = getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const chat = $('#chat');
    if (!chat) return null;
    const range = sel.getRangeAt(0);
    if (!chat.contains(range.commonAncestorContainer)) return null;

    const segs = [];
    chat.querySelectorAll('.mes').forEach(mes => {
        const textEl = mes.querySelector('.mes_text');
        if (!textEl || !range.intersectsNode(textEl)) return;

        const r = document.createRange();
        r.selectNodeContents(textEl);
        if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
        if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);

        const text = r.toString().trim();
        if (!text) return;

        // 선택이 <em> 안쪽에서만 이뤄진 경우 등: 껍데기 태그를 다시 씌워 서식 유지
        let anc = r.commonAncestorContainer;
        if (anc.nodeType === 3) anc = anc.parentNode;
        let holder = r.cloneContents();
        while (anc && anc !== textEl) {
            const w = anc.cloneNode(false);
            w.appendChild(holder);
            const f = document.createDocumentFragment();
            f.appendChild(w);
            holder = f;
            anc = anc.parentNode;
        }

        const pre = document.createRange();
        pre.selectNodeContents(textEl);
        pre.setEnd(r.startContainer, r.startOffset);

        const isUser = mes.getAttribute('is_user') === 'true';
        const mesId = Number(mes.getAttribute('mesid'));
        const offset = pre.toString().length;
        segs.push({
            key: `${mesId}:${offset}:${text.length}`,
            mesId, offset, isUser, text,
            name: mes.getAttribute('ch_name') || $('.name_text', mes)?.textContent?.trim() || (isUser ? 'User' : 'Character'),
            avatar: $('.avatar img', mes)?.src || '',
            html: sanitize(holder),
        });
    });
    if (!segs.length) return null;

    const rects = range.getClientRects();
    const rr = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
    return { segs, rect: { left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom } };
}

// 모바일 모드에서 top:0;bottom:0 이 높이 0으로 계산되는 경우가 있어, 화면 크기를 px 로 직접 지정한다
function sizeOverlay(ov) {
    ov.style.setProperty('width', innerWidth + 'px', 'important');
    ov.style.setProperty('height', (window.visualViewport?.height || innerHeight) + 'px', 'important');
}
function mountOverlay(ov) {
    ov.style.cssText = OV_STYLE;
    sizeOverlay(ov);
    document.body.appendChild(ov);
}
function overlayBad(ov) {
    const r = ov.getBoundingClientRect();
    return r.width < 10 || r.height < 10;
}

function mergeSegs(a, b) {
    const map = new Map();
    [...a, ...b].forEach(s => map.set(s.key, s));
    return [...map.values()].sort((x, y) => (x.mesId - y.mesId) || (x.offset - y.offset));
}

/* ---------- 플로팅 버튼 ---------- */
function renderFloat() {
    const f = state.float;
    const n = state.basket.length;
    const total = state.snap ? mergeSegs(state.basket, state.snap.segs).length : n;
    const sig = `${state.snap ? 's' : 't'}${n}:${total}`;
    if (f.dataset.sig === sig) return;
    f.dataset.sig = sig;
    const list = n ? `<button class="ste-btn ste-list" data-act="list" aria-label="모아둔 구간 보기"><i class="fa-solid fa-list"></i></button>` : '';
    if (state.snap) {
        f.innerHTML =
            `<button class="ste-btn ste-main" data-act="now" aria-label="발췌"><i class="fa-solid fa-image"></i>${total > 1 ? `<b>${total}</b>` : ''}</button>` +
            `<button class="ste-btn ste-add" data-act="add" aria-label="구간 추가"><i class="fa-solid fa-plus"></i>${n ? `<b>${n}</b>` : ''}</button>` + list;
    } else {
        f.innerHTML =
            `<button class="ste-btn ste-main" data-act="open" aria-label="발췌"><i class="fa-solid fa-image"></i><b>${n}</b></button>` + list +
            `<button class="ste-btn ste-x" data-act="clear" aria-label="비우기"><i class="fa-solid fa-xmark"></i></button>`;
    }
}

function placeFloat(rect) {
    const f = state.float;
    f.style.display = 'flex';
    f.style.visibility = 'hidden';
    const bw = f.offsetWidth, bh = f.offsetHeight;
    const vw = innerWidth, vh = innerHeight;

    const send = $('#send_form')?.getBoundingClientRect();
    const sendTop = send && send.height ? send.top : vh;
    const bar = $('#top-bar')?.getBoundingClientRect();
    const minTop = (bar ? bar.bottom : 0) + 8;

    let left, top;
    if (isMobile()) {
        // 모바일: 화면 왼쪽 아래 고정 (전송창 바로 위) → 기본 선택 메뉴/상단 메뉴와 안 겹침
        left = 10;
        top = sendTop - bh - 10;
    } else if (rect) {
        // 데스크톱: 선택 끝 아래, 공간 없으면 위
        left = rect.right - bw;
        top = rect.bottom + 8;
        if (top + bh > sendTop - 4) top = rect.top - bh - 8;
    } else {
        left = vw - bw - 16;
        top = sendTop - bh - 10;
    }
    left = Math.max(8, Math.min(left, vw - bw - 8));
    top = Math.max(minTop, Math.min(top, vh - bh - 8));
    f.style.left = left + 'px';
    f.style.top = top + 'px';
    f.style.visibility = 'visible';
}

function updateFloat() {
    const f = state.float;
    if (!f) return;
    refreshPanel();
    dropDeadPreview();
    if (state.preview || (!state.snap && !state.basket.length)) {
        f.style.display = 'none';
        return;
    }
    renderFloat();
    placeFloat(state.snap?.rect);
}

function dropDeadPreview() {
    if (state.preview && !state.preview.dom.ov.isConnected) state.preview = null;
}

function onSel(delay = 150) {
    clearTimeout(state.selTimer);
    state.selTimer = setTimeout(() => {
        dropDeadPreview();
        if (state.preview) return;
        const wait = state.pressUntil - Date.now();
        if (wait > 0) { onSel(wait + 50); return; }
        if (state.mouseDown) return;
        try { state.snap = snapshotSelection(); } catch (e) { console.error('[Excerpt] selection', e); state.snap = null; }
        updateFloat();
    }, delay);
}

function clearSelection() {
    try { getSelection()?.removeAllRanges(); } catch { /* noop */ }
}

function onFloatClick(e) {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    try {
        const segs = state.snap?.segs || snapshotSelection()?.segs || [];

        if (act === 'add') {
            if (!segs.length) return toast('warning', '선택된 글이 없어요');
            state.basket = mergeSegs(state.basket, segs);
            toast('success', `구간을 추가했어요 (${state.basket.length}개)`);
        } else if (act === 'list') {
            openBasketList();
            return;
        } else if (act === 'now') {
            const items = mergeSegs(state.basket, segs);
            if (!items.length) return toast('warning', '선택된 글이 없어요');
            clearSelection();
            state.snap = null;
            openPreview(items);
            return;
        } else if (act === 'open') {
            openPreview([...state.basket]);
            return;
        } else if (act === 'clear') {
            state.basket = [];
        }
        clearSelection();
        state.snap = null;
        updateFloat();
    } catch (err) {
        console.error('[Excerpt]', err);
        toast('error', '발췌 오류: ' + (err?.message || err));
    }
}

/* ---------- 모아둔 구간 목록 (개별 빼기) ---------- */
function openBasketList() {
    $('.ste-listov')?.remove();
    if (!state.basket.length) return;
    const ov = el('div', 'ste-overlay ste-listov');
    const openedAt = Date.now();
    const close = () => ov.remove();
    const draw = () => {
        const rows = state.basket.map(sg => {
            const t = (sg.text || '').replace(/\s+/g, ' ').trim();
            return `<div class="ste-row"><div class="ste-row-text"><b>${esc(sg.name)}</b><span>${esc(t.length > 48 ? t.slice(0, 48) + '…' : t)}</span></div>` +
                `<button type="button" class="ste-icon" data-rm="${esc(sg.key)}" aria-label="이 구간 빼기"><i class="fa-solid fa-xmark"></i></button></div>`;
        }).join('');
        ov.innerHTML = `<div class="ste-dialog ste-small">
            <div class="ste-head"><span class="ste-title"><i class="fa-solid fa-list"></i> 모아둔 구간 (${state.basket.length})</span>
            <button type="button" class="ste-icon" data-act="close" aria-label="닫기"><i class="fa-solid fa-xmark"></i></button></div>
            <div class="ste-list">${rows}</div>
            <div class="ste-actions"><button type="button" data-act="clearall">모두 비우기</button><button type="button" class="ste-primary" data-act="close">닫기</button></div>
        </div>`;
    };
    ov.addEventListener('click', e => {
        if (e.target === ov) { if (Date.now() - openedAt > 400) close(); return; }
        const rm = e.target.closest('[data-rm]');
        if (rm) {
            state.basket = state.basket.filter(x => x.key !== rm.dataset.rm);
            updateFloat();
            return state.basket.length ? draw() : close();
        }
        const a = e.target.closest('[data-act]');
        if (!a) return;
        if (a.dataset.act === 'clearall') { state.basket = []; updateFloat(); }
        close();
    });
    draw();
    mountOverlay(ov);
}

/* ---------- 확장 메뉴 / 설정 패널 ---------- */
function refreshPanel() {
    const c = $('#excerpt_count');
    if (c) c.textContent = state.basket.length;
}

function openFromMenu() {
    const items = mergeSegs(state.basket, state.snap?.segs || []);
    if (!items.length) return toast('info', '먼저 채팅 글을 드래그해서 ＋ 로 구간을 추가하세요');
    clearSelection();
    state.snap = null;
    try { openPreview(items); } catch (err) { console.error('[Excerpt]', err); toast('error', '발췌 오류: ' + (err?.message || err)); }
}

function mountUi() {
    const host = $('#extensions_settings2') || $('#extensions_settings');
    if (host && !$('#excerpt_settings')) {
        const s = getSettings();
        const box = el('div', '', `
            <div id="excerpt_settings" class="extension_container">
                <div class="inline-drawer">
                    <div class="inline-drawer-toggle inline-drawer-header">
                        <b>Excerpt SL</b>
                        <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                    </div>
                    <div class="inline-drawer-content">
                        <small>채팅 글을 드래그하면 [발췌] [＋] 버튼이 떠요.</small>
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_window"><span>메시지창 디자인 (기본)</span></label>
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_topbar"><span>상단바 디자인</span></label>
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_sendbar"><span>하단 메시지창 디자인</span></label>
                        <div>모아둔 구간: <b id="excerpt_count">0</b>개</div>
                        <div class="flex-container">
                            <div id="excerpt_open" class="menu_button menu_button_icon"><i class="fa-solid fa-image"></i><span>발췌 열기</span></div>
                            <div id="excerpt_list" class="menu_button menu_button_icon"><i class="fa-solid fa-list"></i><span>구간 보기</span></div>
                            <div id="excerpt_clear" class="menu_button menu_button_icon"><i class="fa-solid fa-xmark"></i><span>비우기</span></div>
                        </div>
                        <small>v0.1.5</small>
                    </div>
                </div>
            </div>`);
        host.appendChild(box.firstElementChild);
        const w = $('#excerpt_opt_window'), t = $('#excerpt_opt_topbar'), b = $('#excerpt_opt_sendbar');
        w.checked = !!s.useWindow;
        t.checked = !!s.includeTopbar;
        b.checked = !!s.includeSendbar;
        b.addEventListener('change', () => { getSettings().includeSendbar = b.checked; saveSettings(); });
        $('#excerpt_list').addEventListener('click', openBasketList);
        w.addEventListener('change', () => { getSettings().useWindow = w.checked; saveSettings(); });
        t.addEventListener('change', () => { getSettings().includeTopbar = t.checked; saveSettings(); });
        $('#excerpt_open').addEventListener('click', openFromMenu);
        $('#excerpt_clear').addEventListener('click', () => { state.basket = []; updateFloat(); });
        refreshPanel();
    }

    const menu = $('#extensionsMenu');
    if (menu && !$('#excerpt_wand_container')) {
        const item = el('div', 'extension_container interactable', `
            <div id="excerpt_wand_open" class="list-group-item flex-container flexGap5 interactable" tabindex="0" role="listitem">
                <div class="fa-solid fa-image extensionsMenuExtensionButton"></div>
                <span>발췌</span>
            </div>`);
        item.id = 'excerpt_wand_container';
        item.addEventListener('click', openFromMenu);
        menu.appendChild(item);
    }
    return !!($('#excerpt_settings') && $('#excerpt_wand_container'));
}

/* ---------- 배경 / 블러 굽기 ---------- */
function getBackground() {
    for (const id of ['bg_custom', 'bg1']) {
        const e = document.getElementById(id);
        if (!e) continue;
        const cs = getComputedStyle(e);
        if (cs.display === 'none') continue;
        const m = /url\((['"]?)(.*?)\1\)/.exec(cs.backgroundImage || '');
        if (m) {
            const bm = /blur\(([\d.]+)px\)/.exec(cs.filter || '');
            return { url: m[2], blur: bm ? parseFloat(bm[1]) : 0 };
        }
    }
    return { url: null, blur: 0 };
}

function loadImg(url) {
    return new Promise((res, rej) => {
        const i = new Image();
        i.crossOrigin = 'anonymous';
        i.onload = () => res(i);
        i.onerror = rej;
        i.src = url;
    });
}

function blurCanvas(src, px) {
    const w = src.width, h = src.height;
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const c = out.getContext('2d');
    if (px < 0.5) { c.drawImage(src, 0, 0); return out; }

    if ('filter' in c) {
        // 가장자리가 투명하게 번지지 않도록 바깥쪽을 늘려 채운 뒤 블러
        const p = Math.ceil(px * 3);
        const tmp = document.createElement('canvas');
        tmp.width = w + p * 2; tmp.height = h + p * 2;
        const t = tmp.getContext('2d');
        t.drawImage(src, 0, 0, w, h, 0, 0, tmp.width, tmp.height);
        t.drawImage(src, p, p);
        c.filter = `blur(${px}px)`;
        c.drawImage(tmp, -p, -p);
    } else {
        // ctx.filter 미지원(iOS Safari 등): 축소 후 확대로 근사
        const f = Math.max(2, Math.round(px / 1.5));
        const sm = document.createElement('canvas');
        sm.width = Math.max(1, Math.round(w / f));
        sm.height = Math.max(1, Math.round(h / f));
        const s = sm.getContext('2d');
        s.imageSmoothingQuality = 'high';
        s.drawImage(src, 0, 0, sm.width, sm.height);
        c.imageSmoothingQuality = 'high';
        c.drawImage(sm, 0, 0, w, h);
    }
    return out;
}

// 캡처 라이브러리는 backdrop-filter / filter 를 못 그리므로,
// 배경과 "유리 효과 배경"을 이미지로 미리 구워서 미리보기=결과물이 되게 한다.
async function bake(stage) {
    const W = STAGE_W, H = stage.offsetHeight;
    if (!H) return;
    const S = Math.max(1, Math.min(2, Math.sqrt(12e6 / (W * H))));
    const sharp = document.createElement('canvas');
    sharp.width = Math.round(W * S);
    sharp.height = Math.round(H * S);
    const c = sharp.getContext('2d');

    const bodyBg = getComputedStyle(document.body).backgroundColor;
    c.fillStyle = !bodyBg || bodyBg === 'rgba(0, 0, 0, 0)' ? '#14141a' : bodyBg;
    c.fillRect(0, 0, sharp.width, sharp.height);

    const bg = getBackground();
    if (bg.url) {
        try {
            const img = await loadImg(bg.url);
            const r = Math.max(sharp.width / img.width, sharp.height / img.height);
            const w = img.width * r, h = img.height * r;
            c.drawImage(img, (sharp.width - w) / 2, (sharp.height - h) / 2, w, h);
        } catch (e) { console.warn('[Excerpt] 배경 이미지를 불러오지 못했어요', e); }
    }

    const base = bg.blur > 0 ? blurCanvas(sharp, bg.blur * S) : sharp;
    const strength = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--SmartThemeBlurStrength')) || 0;
    const glass = strength > 0 ? blurCanvas(base, strength * S) : base;

    const sr = stage.getBoundingClientRect();
    const k = sr.width / W || 1;
    $('.ste-bg', stage).style.backgroundImage = `url(${base.toDataURL('image/jpeg', 0.92)})`;
    const gUrl = glass === base ? null : glass.toDataURL('image/jpeg', 0.92);
    const gSrc = gUrl || base.toDataURL('image/jpeg', 0.92);

    stage.querySelectorAll('.ste-blurlayer').forEach(L => {
        const r = L.getBoundingClientRect();
        L.style.backgroundImage = `url(${gSrc})`;
        L.style.backgroundSize = `${W}px ${H}px`;
        L.style.backgroundPosition = `${-(r.left - sr.left) / k}px ${-(r.top - sr.top) / k}px`;
    });
}

/* ---------- 미리보기 ---------- */
/* --- 원본 CSS(#sheld, #chat 등 id 기반 테마 CSS)가 그대로 먹도록 상위 껍데기를 복제해서 감싼다 --- */
const RESET_LAYOUT = {
    position: 'relative', top: 'auto', left: 'auto', right: 'auto', bottom: 'auto',
    width: '100%', 'max-width': 'none', 'min-width': '0', height: 'auto', 'min-height': '0', 'max-height': 'none',
    margin: '0', transform: 'none', translate: 'none', display: 'block', overflow: 'visible', flex: 'none',
    'grid-area': 'auto', float: 'none', opacity: '1', 'z-index': 'auto', contain: 'none',
    'content-visibility': 'visible', animation: 'none', 'pointer-events': 'none',
};
const RESET_LITE = {
    position: 'relative', top: 'auto', left: 'auto', right: 'auto', bottom: 'auto',
    width: '100%', 'max-width': 'none', 'min-width': '0', margin: '0', transform: 'none', translate: 'none',
    opacity: '1', 'pointer-events': 'none',
};
const RESET_DECOR = {
    background: 'none', 'background-color': 'transparent', 'background-image': 'none',
    border: '0', 'box-shadow': 'none', 'border-radius': '0', padding: '0',
    'backdrop-filter': 'none', filter: 'none', 'mask-image': 'none', outline: 'none',
};
function neutralize(node, mode) {
    const set = o => { for (const [k, v] of Object.entries(o)) node.style.setProperty(k, v, 'important'); };
    if (mode === 'lite') { set(RESET_LITE); return; }
    set(RESET_LAYOUT);
    set(RESET_DECOR);
}
function wrapAncestors(src, inner) {
    let node = inner;
    for (let a = src.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const w = a.cloneNode(false);
        w.removeAttribute('style');
        w.classList.add('ste-anc');
        neutralize(w, 'full');
        w.appendChild(node);
        node = w;
    }
    return node;
}
function buildChatTree() {
    const live = $('#chat');
    const chatBox = live ? live.cloneNode(false) : document.createElement('div');
    chatBox.removeAttribute('style');
    chatBox.classList.add('ste-chat');
    neutralize(chatBox, 'full');
    chatBox.style.setProperty('padding', '4px 0', 'important');
    return { root: live ? wrapAncestors(live, chatBox) : chatBox, chatBox };
}
function gapHtml(s) {
    switch (s.gapStyle) {
        case 'line': return '<div class="ste-gap ste-gap-line"></div>';
        case 'stars': return '<div class="ste-gap">✦ ✦ ✦</div>';
        case 'none': return '<div class="ste-gap ste-gap-none"></div>';
        case 'custom': return `<div class="ste-gap ste-gap-custom">${esc(s.gapCustom || '')}</div>`;
        default: return '<div class="ste-gap">⋯</div>';
    }
}
// 테마 폰트가 그대로 안 따라오면 원본 채팅의 실제 폰트를 읽어서 강제로 맞춘다 (원본은 읽기만 함)
function fixFont(stage) {
    stage.classList.remove('ste-fontfix');
    stage.style.removeProperty('--ste-font');
    const live = $('#chat .mes_text'), mine = $('.mes_text', stage);
    if (!live || !mine) return;
    const a = getComputedStyle(live).fontFamily;
    if (a !== getComputedStyle(mine).fontFamily) {
        stage.style.setProperty('--ste-font', a);
        stage.classList.add('ste-fontfix');
    }
}

function buildTopbar() {
    const bar = $('#top-bar'), holder = $('#top-settings-holder');
    if (!bar && !holder) return null;
    const h = Math.round(bar?.getBoundingClientRect().height || holder?.getBoundingClientRect().height || 40);
    const wrap = el('div', 'ste-topbar');
    wrap.style.height = h + 'px';
    wrap.appendChild(el('div', 'ste-blurlayer'));
    // 복제본이므로 원본 상단바는 건드리지 않는다. (열린 서랍 내용은 제외)
    for (const src of [bar, holder]) {
        if (!src) continue;
        const c = src.cloneNode(true);
        c.querySelectorAll('.drawer-content, script').forEach(n => n.remove());
        c.setAttribute('inert', '');
        wrap.appendChild(c);
    }
    return wrap;
}

function buildSendbar(s) {
    const src = $('#send_form');
    if (!src) return null;
    const wrap = el('div', 'ste-sendbar');
    wrap.style.borderRadius = getComputedStyle(src).borderRadius;
    wrap.appendChild(el('div', 'ste-blurlayer'));
    // 복제본이므로 원본 입력창은 그대로. 작성 중인 글은 절대 가져오지 않는다.
    const c = src.cloneNode(true);
    c.querySelectorAll('#qr--bar, #qr--popout, #extensionsMenu, #options, #file_form, script').forEach(n => n.remove());
    c.querySelectorAll('textarea').forEach(t => { t.value = ''; t.textContent = ''; });
    c.setAttribute('inert', '');
    neutralize(c, 'lite');
    wrap.appendChild(wrapAncestors(src, c));
    return wrap;
}

function renderCards(root, items, s) {
    const groups = [];
    for (const it of items) {
        const g = groups[groups.length - 1];
        if (g && g.mesId === it.mesId) g.parts.push(it);
        else groups.push({ ...it, parts: [it] });
    }
    const liveMes = $('#chat .mes');
    const basePad = (liveMes && parseFloat(getComputedStyle(liveMes).paddingLeft)) || 14;
    groups.forEach(g => {
        const showAv = g.isUser ? s.showUserAvatar : s.showCharAvatar;
        const showName = g.isUser ? s.showUserName : s.showCharName;
        const mes = el('div', 'mes ste-mes');
        mes.setAttribute('is_user', String(g.isUser));
        mes.setAttribute('ch_name', g.name);
        if (!showAv) {
            // 사진이 없으면 글이 가장자리에 붙어 보이므로 좌우 여백을 조금 더 준다
            mes.style.setProperty('padding-left', basePad + 10 + 'px', 'important');
            mes.style.setProperty('padding-right', basePad + 10 + 'px', 'important');
        }
        const parts = g.parts.map((p, i) =>
            `${i ? gapHtml(s) : ''}<div class="ste-part">${p.html}<button type="button" class="ste-rm ste-noexport" data-rm="${esc(p.key)}" aria-label="이 구간 빼기">✕</button></div>`
        ).join('');
        mes.innerHTML =
            (showAv ? `<div class="mesAvatarWrapper"><div class="avatar"><img src="${esc(g.avatar)}" alt=""></div></div>` : '') +
            `<div class="mes_block">` +
            (showName ? `<div class="ch_name flex-container"><div class="flex-container alignItemsBaseline"><span class="name_text">${esc(g.name)}</span></div></div>` : '') +
            `<div class="mes_text">${parts}</div></div>`;
        root.appendChild(mes);
    });
}

function fit() {
    const pv = state.preview;
    if (!pv) return;
    const { scroll, fitEl, scale, stage } = pv.dom;
    const k = Math.min(1, (scroll.clientWidth - 24) / STAGE_W) || 1;
    scale.style.transform = `scale(${k})`;
    fitEl.style.width = STAGE_W * k + 'px';
    fitEl.style.height = stage.offsetHeight * k + 'px';
}

async function renderStage() {
    const pv = state.preview;
    if (!pv) return;
    const my = ++pv.token;
    const s = getSettings();
    const stage = pv.dom.stage;

    stage.innerHTML = '';
    stage.classList.toggle('ste-nopanel', !s.useWindow);
    stage.style.setProperty('--ste-radius', (FRAME_RADIUS[s.radius] ?? 0) + 'px');
    stage.appendChild(el('div', 'ste-bg'));
    const content = el('div', 'ste-content');
    stage.appendChild(content);

    if (s.includeTopbar) {
        const tb = buildTopbar();
        if (tb) content.appendChild(tb);
    }
    const body = el('div', 'ste-body');
    const panel = el('div', 'ste-panel', '<div class="ste-blurlayer"></div><div class="ste-tint"></div>');
    const { root: chatRoot, chatBox } = buildChatTree();
    panel.appendChild(chatRoot);
    body.appendChild(panel);
    content.appendChild(body);
    renderCards(chatBox, pv.items, s);
    if (s.includeSendbar) {
        const sb = buildSendbar(s);
        if (sb) body.appendChild(sb);
    }

    fixFont(stage);
    fit();
    await document.fonts?.ready;
    await Promise.all([...stage.querySelectorAll('img')].map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
    if (my !== pv.token) return;
    fit();
    await bake(stage);
    if (my !== pv.token) return;
    fit();
}

function setBusy(b) {
    const pv = state.preview;
    if (!pv) return;
    pv.busy = b;
    pv.dom.ov.querySelectorAll('.ste-actions button').forEach(x => { x.disabled = b; });
    pv.dom.ov.classList.toggle('ste-busy', b);
}

function syncOptUi(ov, s = getSettings()) {
    ov.querySelectorAll('[data-opt]').forEach(i => {
        if (i.type === 'checkbox') i.checked = !!s[i.dataset.opt];
        else i.value = s[i.dataset.opt] ?? '';
    });
    const c = $('[data-opt="gapCustom"]', ov);
    if (c) c.style.display = s.gapStyle === 'custom' ? '' : 'none';
}

function openPreview(items) {
    if (!items.length) return;
    closePreview(false);
    const s = getSettings();

    const ov = el('div', 'ste-overlay');
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-modal', 'true');
    ov.innerHTML = `
        <div class="ste-dialog">
            <div class="ste-head">
                <span class="ste-title"><i class="fa-solid fa-image"></i> 발췌 미리보기</span>
                <button type="button" class="ste-icon" data-act="close" aria-label="닫기"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="ste-scroll"><div class="ste-fit"><div class="ste-scale"><div class="ste-stage"></div></div></div></div>
            <div class="ste-opts">
                <div class="ste-grp"><span class="ste-lab">디자인</span>
                    <label><input type="checkbox" data-opt="useWindow"> 메시지창</label>
                    <label><input type="checkbox" data-opt="includeTopbar"> 상단바</label>
                    <label><input type="checkbox" data-opt="includeSendbar"> 하단 메시지창</label>
                </div>
                <div class="ste-grp"><span class="ste-lab">캐릭터</span>
                    <label><input type="checkbox" data-opt="showCharName"> 이름</label>
                    <label><input type="checkbox" data-opt="showCharAvatar"> 사진</label>
                </div>
                <div class="ste-grp"><span class="ste-lab">유저</span>
                    <label><input type="checkbox" data-opt="showUserName"> 이름</label>
                    <label><input type="checkbox" data-opt="showUserAvatar"> 사진</label>
                </div>
                <div class="ste-grp"><span class="ste-lab">구간 사이</span>
                    <select data-opt="gapStyle">
                        <option value="dots">⋯ 점</option>
                        <option value="line">수평선</option>
                        <option value="stars">✦ ✦ ✦</option>
                        <option value="none">없음</option>
                        <option value="custom">직접 입력</option>
                    </select>
                    <input type="text" data-opt="gapCustom" maxlength="30" placeholder="구분 문구">
                </div>
                <div class="ste-grp"><span class="ste-lab">전체 모서리</span>
                    <select data-opt="radius">
                        <option value="square">각지게</option>
                        <option value="soft">살짝 둥글게</option>
                        <option value="round">완전 둥글게</option>
                    </select>
                </div>
            </div>
            <div class="ste-actions">
                <button type="button" data-act="more"><i class="fa-solid fa-plus"></i> 더 추가</button>
                ${window.ClipboardItem ? '<button type="button" data-act="copy"><i class="fa-regular fa-copy"></i> 복사</button>' : ''}
                <button type="button" class="ste-primary" data-act="save"><i class="fa-solid fa-download"></i> 이미지 저장</button>
            </div>
        </div>`;
    mountOverlay(ov);

    const pv = {
        items: [...items], saved: false, token: 0, busy: false, openedAt: Date.now(),
        dom: { ov, scroll: $('.ste-scroll', ov), fitEl: $('.ste-fit', ov), scale: $('.ste-scale', ov), stage: $('.ste-stage', ov) },
    };
    state.preview = pv;
    requestAnimationFrame(() => {
        if (state.preview !== pv) return;
        if (overlayBad(ov)) { document.documentElement.appendChild(ov); sizeOverlay(ov); }
        if (overlayBad(ov)) {
            const r = ov.getBoundingClientRect();
            toast('error', `미리보기 창이 화면에 나타나지 못했어요 (${Math.round(r.width)}×${Math.round(r.height)})`);
            closePreview(false);
        } else {
            fit();
        }
    });
    syncOptUi(ov, s);
    // 복제본 안의 요소가 실리태번 쪽 클릭/터치 핸들러를 건드리지 않도록 이벤트를 창 안에서 끊는다
    ['click', 'dblclick', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown', 'pointerup'].forEach(t => ov.addEventListener(t, e => e.stopPropagation()));

    ov.addEventListener('click', e => {
        if (e.target === ov) return Date.now() - pv.openedAt > 500 ? closePreview(true) : undefined;
        const rm = e.target.closest('[data-rm]');
        if (rm) {
            pv.items = pv.items.filter(i => i.key !== rm.dataset.rm);
            if (!pv.items.length) return closePreview(true);
            return renderStage().catch(err => console.error('[Excerpt] render', err));
        }
        const b = e.target.closest('[data-act]');
        if (!b || pv.busy) return;
        const act = b.dataset.act;
        if (act === 'close') closePreview(true);
        else if (act === 'more') {
            state.basket = [...pv.items];
            closePreview(false);
            toast('info', '이어서 드래그한 뒤 ＋ 를 눌러 추가하세요');
        } else if (act === 'save') doSave();
        else if (act === 'copy') doCopy();
    });
    const applyOpt = o => {
        const st = getSettings();
        st[o.dataset.opt] = o.type === 'checkbox' ? o.checked : o.value;
        saveSettings();
        syncOptUi(ov, st);
        renderStage().catch(err => console.error('[Excerpt] render', err));
    };
    ov.addEventListener('change', e => {
        const o = e.target.closest('[data-opt]');
        if (o && o.type !== 'text') applyOpt(o);
    });
    let optTimer = 0;
    ov.addEventListener('input', e => {
        const o = e.target.closest('input[type="text"][data-opt]');
        if (!o) return;
        clearTimeout(optTimer);
        optTimer = setTimeout(() => applyOpt(o), 350);
    });
    pv.onKey = e => { if (e.key === 'Escape') closePreview(true); };
    document.addEventListener('keydown', pv.onKey);

    updateFloat();
    renderStage().catch(err => {
        console.error('[Excerpt] render', err);
        toast('error', '미리보기 오류: ' + (err?.message || err));
    });
}

function closePreview(discard) {
    const pv = state.preview;
    if (!pv) return;
    document.removeEventListener('keydown', pv.onKey);
    pv.dom.ov.remove();
    state.preview = null;
    if (discard && pv.saved) state.basket = []; // 저장까지 끝냈으면 모아둔 구간 비움
    updateFloat();
}

/* ---------- 이미지 만들기 / 저장 ---------- */
function loadScript(src) {
    return new Promise((res, rej) => {
        const s = document.createElement('script');
        s.src = src; s.async = true;
        s.onload = res;
        s.onerror = () => { s.remove(); rej(new Error('load failed: ' + src)); };
        document.head.appendChild(s);
    });
}
async function getH2C() {
    for (const [url, g] of LIBS) {
        if (window[g]) return window[g];
        try { await loadScript(url); if (window[g]) return window[g]; } catch { /* 다음 후보 */ }
    }
    throw new Error('이미지 변환 라이브러리를 불러오지 못했어요 (네트워크 확인)');
}

async function capture() {
    const stage = state.preview.dom.stage;
    const h2c = await getH2C();
    // 보이는 미리보기(확대/축소 중)를 직접 찍지 않고, 원본 크기의 복제본을 화면 밖에서 찍는다
    const host = el('div', 'ste-offscreen');
    const clone = stage.cloneNode(true);
    clone.querySelectorAll('.ste-noexport').forEach(n => n.remove());
    host.appendChild(clone);
    document.body.appendChild(host);
    try {
        await document.fonts?.ready;
        await Promise.all([...clone.querySelectorAll('img')].map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
        const H = clone.offsetHeight;
        const scale = Math.max(1, Math.min(2, Math.sqrt(14e6 / (STAGE_W * H))));
        return await h2c(clone, { scale, useCORS: true, backgroundColor: null, logging: false });
    } finally {
        host.remove();
    }
}

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const toBlob = c => new Promise(r => c.toBlob(r, 'image/png'));

async function doSave() {
    const pv = state.preview;
    setBusy(true);
    try {
        const blob = await toBlob(await capture());
        const name = `excerpt-${stamp()}.png`;
        const file = new File([blob], name, { type: 'image/png' });
        if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
            try {
                await navigator.share({ files: [file] });
                pv.saved = true;
                return;
            } catch (e) { if (e?.name === 'AbortError') return; }
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        pv.saved = true;
        toast('success', '이미지를 저장했어요');
    } catch (e) {
        console.error('[Excerpt]', e);
        toast('error', e?.message || '이미지를 만들지 못했어요');
    } finally {
        setBusy(false);
    }
}

async function doCopy() {
    setBusy(true);
    try {
        const blob = await toBlob(await capture());
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        toast('success', '클립보드에 복사했어요');
    } catch (e) {
        console.error('[Excerpt]', e);
        toast('error', e?.message || '복사하지 못했어요');
    } finally {
        setBusy(false);
    }
}

/* ---------- init ---------- */
function init() {
    if (state.ready) return;
    state.ready = true;

    const f = el('div', 'ste-float');
    f.id = 'ste-float';
    document.body.appendChild(f);
    state.float = f;

    f.addEventListener('mousedown', e => e.preventDefault()); // 데스크톱: 클릭해도 선택 유지
    const press = () => { state.pressUntil = Date.now() + 800; };
    ['pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach(t => f.addEventListener(t, press, { passive: true }));
    f.addEventListener('click', onFloatClick);

    document.addEventListener('selectionchange', () => onSel());

    // 마우스 드래그 중에는 버튼을 띄우지 않는다. (놓침 방지: 여러 이벤트로 반드시 해제)
    document.addEventListener('pointerdown', e => {
        state.mouseDown = e.pointerType === 'mouse' && !!(e.buttons & 1) && !!e.target.closest?.('#chat');
    }, true);
    const up = () => { if (state.mouseDown) { state.mouseDown = false; onSel(30); } };
    ['pointerup', 'pointercancel', 'mouseup', 'dragend'].forEach(t => document.addEventListener(t, up, true));
    document.addEventListener('pointermove', e => {
        if (state.mouseDown && e.pointerType === 'mouse' && !(e.buttons & 1)) up();
    }, { capture: true, passive: true });
    addEventListener('blur', () => { state.mouseDown = false; });

    $('#chat')?.addEventListener('scroll', () => { if (state.snap && !isMobile()) onSel(60); }, { passive: true });
    addEventListener('resize', () => { if (state.float) { state.float.dataset.sig = ''; } updateFloat(); if (state.preview) { sizeOverlay(state.preview.dom.ov); fit(); } });
    window.visualViewport?.addEventListener('resize', () => { if (state.preview) { sizeOverlay(state.preview.dom.ov); fit(); } });

    // 확장 설정 패널 / 요술봉 메뉴 (DOM 준비가 늦을 수 있어 재시도)
    let tries = 0;
    if (!mountUi()) {
        const t = setInterval(() => { if (mountUi() || ++tries > 30) clearInterval(t); }, 500);
    }

    console.log('[Excerpt] ready');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
