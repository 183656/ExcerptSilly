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
    useWindow: false, useMesBox: true, includeTopbar: false, includeSendbar: false, layoutVer: 2, autoHeight: false, bgName: '', themeBg: {},
    showCharName: true, showCharAvatar: true, showUserName: true, showUserAvatar: true,
    gapStyle: 'dots', gapCustom: '',
    radius: 'soft', radiusCustom: '24',
    replaceOn: true, rules: [{ find: '@persona', repl: '@user', on: true }], findWords: [], replWords: [],
    mosaicSize: '4', mosaicMode: 'pixel', mosaicColor: '#C7CEEA', themeName: '',
};
const FRAME_RADIUS = { square: 0, soft: 16 }; // 발췌 이미지 전체 모서리 (custom 은 직접 입력)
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
    pu: null,        // power-user 설정(테마 목록) 폴백
    themes: [],      // 읽어 둔 테마 목록
    puThemes: null,
    bgs: [],
    bgsTried: false,
    themesTried: false,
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
    for (const [k, v] of Object.entries(DEFAULTS)) if (s[k] === undefined) s[k] = typeof v === 'object' ? structuredClone(v) : v;
    for (const k of ['rules', 'findWords', 'replWords']) if (!Array.isArray(s[k])) s[k] = structuredClone(DEFAULTS[k]);
    if (!s.themeBg || typeof s.themeBg !== 'object') s.themeBg = {};
    if (!['square', 'soft', 'custom'].includes(s.radius)) s.radius = 'soft'; // 이전 버전 값 정리
    if (!['3', '4', '6', '8', '12'].includes(String(s.mosaicSize))) s.mosaicSize = '4';
    if (!s.mosaicColor || String(s.mosaicColor).toLowerCase() === '#808080') s.mosaicColor = '#C7CEEA';
    if (s.layoutVer !== 2) { s.layoutVer = 2; s.useWindow = false; s.useMesBox = true; } // 겹쳐 보이던 바깥 틀은 기본 끔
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
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_window"><span>채팅창 틀</span></label>
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_topbar"><span>상단바 디자인</span></label>
                        <label class="checkbox_label"><input type="checkbox" id="excerpt_opt_sendbar"><span>하단 메시지창 디자인</span></label>
                        <div>모아둔 구간: <b id="excerpt_count">0</b>개</div>
                        <div class="flex-container">
                            <div id="excerpt_open" class="menu_button menu_button_icon"><i class="fa-solid fa-image"></i><span>발췌 열기</span></div>
                            <div id="excerpt_list" class="menu_button menu_button_icon"><i class="fa-solid fa-list"></i><span>구간 보기</span></div>
                            <div id="excerpt_clear" class="menu_button menu_button_icon"><i class="fa-solid fa-xmark"></i><span>비우기</span></div>
                        </div>
                        <small>v0.1.17</small>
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
async function loadBackgrounds() {
    try {
        const c = ctx();
        const res = await fetch('/api/backgrounds/all', {
            method: 'POST',
            headers: c?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await res.json();
        const arr = Array.isArray(data) ? data : (data.images || []);
        state.bgs = arr.map(x => (typeof x === 'string' ? x : (x.filename || x.name || ''))).filter(Boolean);
    } catch (e) { console.warn('[Excerpt] backgrounds', e); }
    state.bgsTried = true;
    return state.bgs;
}
function bgOptionsHtml() {
    return '<option value="">현재 배경</option>' + state.bgs.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('') +
        (state.bgsTried && !state.bgs.length ? '<option value="" disabled>(배경 목록을 읽지 못했어요)</option>' : '');
}
function refreshBgSelect(ov) {
    const sel = $('[data-opt="bgName"]', ov);
    if (!sel || !state.preview) return;
    const name = getSettings().bgName;
    sel.innerHTML = bgOptionsHtml();
    sel.value = state.bgs.includes(name) ? name : '';
    if (name && sel.value === name) renderStage().catch(err => console.error('[Excerpt] render', err));
}
function getBackground() {
    const st = getSettings();
    if (st.bgName) return { url: 'backgrounds/' + encodeURIComponent(st.bgName), blur: 0 };
    if (state.preview?.themeBg?.url) return state.preview.themeBg;
    return readLiveBackground();
}
function readLiveBackground() {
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
    const strength = parseFloat(getComputedStyle(stage).getPropertyValue('--SmartThemeBlurStrength')) || 0;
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
const RESET_MES = {
    background: 'none', 'background-color': 'transparent', 'background-image': 'none',
    border: '0', 'box-shadow': 'none', 'border-radius': '0', 'backdrop-filter': 'none', filter: 'none',
};
function neutralize(node, mode) {
    const set = o => { for (const [k, v] of Object.entries(o)) node.style.setProperty(k, v, 'important'); };
    if (mode === 'lite') { set(RESET_LITE); return; }
    set(RESET_LAYOUT);                 // 위치/크기만 중립화
    if (mode === 'full') set(RESET_DECOR); // 배경/테두리/그림자까지 제거
}
function wrapAncestors(src, inner, mode = 'full') {
    let node = inner;
    for (let a = src.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const w = a.cloneNode(false);
        w.removeAttribute('style');
        w.classList.add('ste-anc');
        neutralize(w, mode);
        w.appendChild(node);
        node = w;
    }
    return node;
}
// keepDecor=true: 원본 #sheld/#chat 의 배경·테두리·그림자를 원본 CSS 그대로 쓴다 (겹쳐 보이지 않게 내 층은 두지 않음)
function buildChatTree(keepDecor) {
    const live = $('#chat');
    const mode = keepDecor ? 'layout' : 'full';
    const chatBox = live ? live.cloneNode(false) : document.createElement('div');
    chatBox.removeAttribute('style');
    chatBox.classList.add('ste-chat');
    neutralize(chatBox, mode);
    if (!keepDecor) chatBox.style.setProperty('padding', '4px 0', 'important');
    return { root: live ? wrapAncestors(live, chatBox, 'full') : chatBox, chatBox };
}

/* ---------- 테마 (발췌 디자인에만 적용, 실제 화면 테마는 건드리지 않음) ---------- */
const THEME_VARS = {
    main_text_color: '--SmartThemeBodyColor', italics_text_color: '--SmartThemeEmColor',
    underline_text_color: '--SmartThemeUnderlineColor', quote_text_color: '--SmartThemeQuoteColor',
    blur_tint_color: '--SmartThemeBlurTintColor', chat_tint_color: '--SmartThemeChatTintColor',
    user_mes_blur_tint_color: '--SmartThemeUserMesBlurTintColor', bot_mes_blur_tint_color: '--SmartThemeBotMesBlurTintColor',
    shadow_color: '--SmartThemeShadowColor', border_color: '--SmartThemeBorderColor',
};
function getThemes() {
    const live = ctx()?.powerUserSettings?.themes ?? state.pu?.themes ?? state.puThemes;
    if (Array.isArray(live) && live.length) return live;
    return state.themes || [];
}
// 테마 목록을 여러 경로로 읽는다: ① getContext ② power-user.js ③ 서버 설정(/api/settings/get)
async function loadThemes() {
    const live = ctx()?.powerUserSettings?.themes ?? state.pu?.themes ?? state.puThemes;
    if (Array.isArray(live) && live.length) { state.themesTried = true; return live; }
    try {
        const c = ctx();
        const res = await fetch('/api/settings/get', {
            method: 'POST',
            headers: c?.getRequestHeaders?.() ?? { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await res.json();
        let list = data.themes; // 최신 버전: 테마는 별도 목록으로 내려온다
        if (!Array.isArray(list) || !list.length) {
            const st = typeof data.settings === 'string' ? JSON.parse(data.settings) : data.settings;
            list = st?.power_user?.themes; // 옛 버전
        }
        if (Array.isArray(list)) state.themes = list.filter(t => t && t.name);
    } catch (e) { console.warn('[Excerpt] themes fetch', e); }
    state.themesTried = true;
    return state.themes;
}
function themeOptionsHtml() {
    const cur = ctx()?.powerUserSettings?.theme ?? state.pu?.theme;
    const list = getThemes();
    return `<option value="">현재 테마${cur ? ` (${esc(cur)})` : ''}</option>` +
        list.map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('') +
        (state.themesTried && !list.length ? '<option value="" disabled>(저장된 테마를 읽지 못했어요)</option>' : '');
}
function refreshThemeSelect(ov) {
    const sel = $('[data-opt="themeName"]', ov);
    if (!sel || !state.preview) return;
    const st = getSettings();
    const name = st.themeName;
    sel.innerHTML = themeOptionsHtml();
    sel.value = getThemes().some(t => t.name === name) ? name : '';
    if (st.themeName !== sel.value) st.themeName = sel.value;
    if (name && sel.value === name) renderStage().catch(err => console.error('[Excerpt] render', err)); // 뒤늦게 읽힌 테마 반영
}
function applyThemeVars(stage, name) {
    [...Object.values(THEME_VARS), '--SmartThemeBlurStrength'].forEach(v => stage.style.removeProperty(v));
    if (!name) return;
    const t = getThemes().find(x => x.name === name);
    if (!t) return;
    for (const [k, v] of Object.entries(THEME_VARS)) if (t[k]) stage.style.setProperty(v, t[k]);
    if (t.blur_strength != null) stage.style.setProperty('--SmartThemeBlurStrength', t.blur_strength + 'px');
}

function frameRadiusPx(s) {
    if (s.radius === 'custom') return Math.max(0, Math.min(240, parseInt(s.radiusCustom, 10) || 0));
    return FRAME_RADIUS[s.radius] ?? 0;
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

/* ---------- 단어 치환 (발췌 결과물에서만 적용, 원본 채팅은 그대로) ---------- */
function speakerNames(items, isUser) {
    const set = new Set();
    const c = ctx();
    const base = isUser ? c?.name1 : c?.name2;
    if (base) set.add(base);
    (items || []).forEach(it => { if (it.isUser === isUser && it.name) set.add(it.name); });
    return [...set].filter(n => n.trim());
}
function resolveFind(v, items) {
    if (v === '@persona') return speakerNames(items, true);
    if (v === '@char') return speakerNames(items, false);
    // 직접 입력: 콤마로 여러 단어를 적으면 전부 같은 단어로 치환
    return typeof v === 'string' && v.startsWith('c:') ? v.slice(2).split(',').map(x => x.trim()).filter(Boolean) : [];
}
function resolveRepl(v) {
    if (v === '@user') return '{{user}}';
    if (v === '@char') return '{{char}}';
    return typeof v === 'string' && v.startsWith('c:') ? v.slice(2) : '';
}
function buildReplacer(s, items) {
    if (!s.replaceOn) return null;
    const map = new Map();
    for (const r of s.rules || []) {
        if (r.on === false) continue;
        const t = resolveRepl(r.repl);
        for (const f of resolveFind(r.find, items)) if (f && f !== t && !map.has(f)) map.set(f, t);
    }
    if (!map.size) return null;
    // 한 번에 치환해서 A→B, B→C 처럼 연쇄로 바뀌지 않게 한다
    const keys = [...map.keys()].sort((a, b) => b.length - a.length);
    const re = new RegExp(keys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g');
    return text => text.replace(re, m => map.get(m));
}
function replaceTextNodes(root, fn) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    nodes.forEach(n => { const v = fn(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; });
}
function ruleOptions(kind, current, items) {
    const st = getSettings();
    const opts = [];
    if (kind === 'find') {
        const nm = (v) => { const n = resolveFind(v, items); return n.length ? n.join(', ') : '감지 안 됨'; };
        opts.push(['@persona', `페르소나 이름 (${nm('@persona')})`]);
        opts.push(['@char', `캐릭터 이름 (${nm('@char')})`]);
        st.findWords.forEach(w => opts.push(['c:' + w, w.split(',').map(x => x.trim()).filter(Boolean).join(', ')]));
    } else {
        opts.push(['@user', '{{user}}']);
        opts.push(['@char', '{{char}}']);
        st.replWords.forEach(w => opts.push(['c:' + w, w]));
    }
    opts.push(['@new', '＋ 직접 입력하기…']);
    return opts.map(([v, l]) => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(l)}</option>`).join('');
}
function renderRulesUi(ov) {
    const pv = state.preview;
    const box = $('.ste-rules', ov);
    if (!pv || !box) return;
    const st = getSettings();
    const btns = (kind, i, val) => (String(val).startsWith('c:')
        ? `<button type="button" class="ste-mini ste-edit-only" data-act="rule-editword" data-i="${i}" data-k="${kind}" aria-label="저장한 단어 수정"><i class="fa-solid fa-pen"></i></button>` +
          `<button type="button" class="ste-mini ste-edit-only" data-act="rule-delword" data-i="${i}" data-k="${kind}" aria-label="저장한 단어 삭제"><i class="fa-solid fa-trash-can"></i></button>` : '');
    box.innerHTML = st.rules.map((r, i) => {
        const ri = pv.ruleInput && pv.ruleInput.i === i ? pv.ruleInput : null;
        const inputRow = ri
            ? `<div class="ste-rule-input"><input type="text" data-ri maxlength="120" value="${esc(ri.old ?? '')}" placeholder="${ri.kind === 'find' ? '찾을 단어 (여러 개는 콤마로)' : '바꿀 단어'}">` +
              `<button type="button" class="ste-mini" data-act="rule-ok">${ri.old != null ? '저장' : '추가'}</button><button type="button" class="ste-mini" data-act="rule-cancel">취소</button></div>` : '';
        return `<div class="ste-rule"><input type="checkbox" class="ste-ron" data-ron="${i}"${r.on === false ? '' : ' checked'} aria-label="이 규칙 사용">` +
            `<select data-rf="${i}">${ruleOptions('find', r.find, pv.items)}</select>${btns('find', i, r.find)}` +
            `<span class="ste-arrow">→</span><select data-rr="${i}">${ruleOptions('repl', r.repl, pv.items)}</select>${btns('repl', i, r.repl)}` +
            `<button type="button" class="ste-mini ste-edit-only" data-act="rmrule" data-i="${i}" aria-label="규칙 삭제"><i class="fa-solid fa-xmark"></i></button></div>${inputRow}`;
    }).join('') || '<small>규칙이 없어요. 편집(✏️)에서 ＋ 규칙 추가를 눌러주세요.</small>';
    $('[data-ri]', box)?.focus();
}
function ruleChanged(sel, kind) {
    const pv = state.preview, st = getSettings();
    const i = Number(kind === 'find' ? sel.dataset.rf : sel.dataset.rr);
    if (sel.value === '@new') {
        pv.ruleInput = { i, kind };
    } else if (st.rules[i]) {
        st.rules[i][kind === 'find' ? 'find' : 'repl'] = sel.value;
        saveSettings();
    }
    renderRulesUi(pv.dom.ov);
    renderStage().catch(err => console.error('[Excerpt] render', err));
}
function ruleAct(act, b) {
    const pv = state.preview, st = getSettings();
    const i = Number(b.dataset.i);
    const keyOf = k => (k === 'find' ? 'find' : 'repl');
    if (act === 'addrule') st.rules.push({ find: '@persona', repl: '@user', on: true });
    else if (act === 'rmrule') st.rules.splice(i, 1);
    else if (act === 'rule-cancel') pv.ruleInput = null;
    else if (act === 'rule-editword') {
        const kind = b.dataset.k;
        pv.ruleInput = { i, kind, old: String(st.rules[i]?.[keyOf(kind)] || '').slice(2) };
    } else if (act === 'rule-ok') {
        const v = ($('[data-ri]', pv.dom.ov)?.value || '').trim();
        const ri = pv.ruleInput;
        pv.ruleInput = null;
        if (v && ri && st.rules[ri.i]) {
            const key = keyOf(ri.kind);
            const list = ri.kind === 'find' ? st.findWords : st.replWords;
            if (ri.old != null) {
                const at = list.indexOf(ri.old);
                if (list.includes(v) && v !== ri.old) { if (at >= 0) list.splice(at, 1); }
                else if (at >= 0) list[at] = v;
                else list.push(v);
                st.rules.forEach(r => { if (r[key] === 'c:' + ri.old) r[key] = 'c:' + v; });
            } else {
                if (!list.includes(v)) list.push(v);
                st.rules[ri.i][key] = 'c:' + v;
            }
        }
    } else if (act === 'rule-delword') {
        const kind = b.dataset.k, key = keyOf(kind);
        const word = String(st.rules[i]?.[key] || '').slice(2);
        const list = kind === 'find' ? st.findWords : st.replWords;
        const at = list.indexOf(word);
        if (at >= 0) list.splice(at, 1);
        st.rules.forEach(r => { if (r[key] === 'c:' + word) r[key] = kind === 'find' ? '@persona' : '@user'; });
    }
    saveSettings();
    renderRulesUi(pv.dom.ov);
    renderStage().catch(err => console.error('[Excerpt] render', err));
}

/* ---------- 모자이크 ---------- */
function allIndexes(hay, needle) {
    const out = [];
    if (!needle) return out;
    let pos = 0, i;
    while ((i = hay.indexOf(needle, pos)) !== -1) { out.push(i); pos = i + needle.length; }
    return out;
}
function applyMarks(root, marks) {
    const plain = root.textContent;
    const ranges = [];
    for (const m of marks) {
        const idx = allIndexes(plain, m.text);
        if (m.all) idx.forEach(i => ranges.push([i, i + m.text.length, m]));
        else if (idx[m.nth] !== undefined) ranges.push([idx[m.nth], idx[m.nth] + m.text.length, m]);
    }
    if (!ranges.length) return;
    ranges.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of ranges) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else merged.push([r[0], r[1], r[2]]);
    }
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let off = 0;
    while (w.nextNode()) {
        const n = w.currentNode;
        nodes.push({ n, text: n.nodeValue, s: off, e: off + n.nodeValue.length });
        off += n.nodeValue.length;
    }
    for (const { n, text, s: ns, e: ne } of nodes) {
        const cuts = merged.filter(r => r[1] > ns && r[0] < ne);
        if (!cuts.length) continue;
        const frag = document.createDocumentFragment();
        let pos = ns;
        for (const [a, b, mk] of cuts) {
            const from = Math.max(a, ns), to = Math.min(b, ne);
            if (from > pos) frag.append(text.slice(pos - ns, from - ns));
            const sp = document.createElement('span');
            sp.className = 'ste-mz';
            sp.dataset.mid = String(mk.id ?? '');
            if (mk.mode) sp.dataset.mode = mk.mode;
            if (mk.color) sp.dataset.color = mk.color;
            if (mk.size) sp.dataset.size = String(mk.size);
            sp.textContent = text.slice(from - ns, to - ns);
            frag.append(sp);
            pos = to;
        }
        if (pos < ne) frag.append(text.slice(pos - ns));
        n.replaceWith(frag);
    }
}
function buildPart(p, fn, marks) {
    const d = document.createElement('div');
    d.innerHTML = p.html;
    if (fn) replaceTextNodes(d, fn);
    const mine = marks.filter(m => m.all || m.partKey === p.key);
    if (mine.length) applyMarks(d, mine);
    return d.innerHTML;
}
function snapshotStageSelection(stage) {
    const sel = getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!stage.contains(range.commonAncestorContainer)) return null;
    const out = [];
    stage.querySelectorAll('.ste-ptxt').forEach(pt => {
        if (!range.intersectsNode(pt)) return;
        const r = document.createRange();
        r.selectNodeContents(pt);
        if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset);
        if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset);
        const raw = r.toString();
        const text = raw.trim();
        if (!text) return;
        const lead = raw.length - raw.trimStart().length;
        const pre = document.createRange();
        pre.selectNodeContents(pt);
        pre.setEnd(r.startContainer, r.startOffset);
        const start = pre.toString().length + lead;
        const nth = Math.max(0, allIndexes(pt.textContent, text).indexOf(start));
        out.push({ partKey: pt.closest('.ste-part')?.dataset.key, text, nth });
    });
    return out.length ? out : null;
}
function mzRects(stageEl) {
    const sr = stageEl.getBoundingClientRect();
    const k = sr.width / STAGE_W || 1;
    const out = [];
    stageEl.querySelectorAll('.ste-mz').forEach(sp => {
        const cs = getComputedStyle(sp.parentElement || sp);
        const fs = parseFloat(cs.fontSize) || 15;
        const d = sp.dataset;
        for (const r of sp.getClientRects()) {
            if (r.width < 1 || r.height < 1) continue;
            out.push({
                x: (r.left - sr.left) / k, y: (r.top - sr.top) / k, w: r.width / k, h: r.height / k, fs, col: cs.color,
                mid: d.mid, mode: d.mode, color: d.color, size: d.size,
            });
        }
    });
    return out;
}
// 영역을 bs 픽셀 블록의 평균색으로 덮어쓴다 → 원래 글자 픽셀은 이미지에서 사라진다
function pixelateRegion(canvas, x, y, w, h, bs) {
    x = Math.max(0, Math.floor(x));
    y = Math.max(0, Math.floor(y));
    w = Math.min(canvas.width - x, Math.ceil(w));
    h = Math.min(canvas.height - y, Math.ceil(h));
    if (w <= 0 || h <= 0) return;
    const ctx2 = canvas.getContext('2d');
    const img = ctx2.getImageData(x, y, w, h);
    const d = img.data;
    for (let by = 0; by < h; by += bs) {
        for (let bx = 0; bx < w; bx += bs) {
            const ex = Math.min(bx + bs, w), ey = Math.min(by + bs, h);
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let yy = by; yy < ey; yy++) for (let xx = bx; xx < ex; xx++) {
                const i = (yy * w + xx) * 4;
                r += d[i]; g += d[i + 1]; b += d[i + 2]; a += d[i + 3]; n++;
            }
            r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n); a = Math.round(a / n);
            for (let yy = by; yy < ey; yy++) for (let xx = bx; xx < ex; xx++) {
                const i = (yy * w + xx) * 4;
                d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = a;
            }
        }
    }
    ctx2.putImageData(img, x, y);
}
function showMzBar() {
    const pv = state.preview;
    if (!pv) return;
    const bar = $('.ste-mzbar', pv.dom.ov);
    const sel = pv.mzSel;
    const act = pv.mzActive != null ? pv.marks.find(m => m.id === pv.mzActive) : null;
    bar.classList.toggle('on', !!(sel || act));
    bar.classList.toggle('act', !!act && !sel);
    const cut22 = t => (t.length > 22 ? t.slice(0, 22) + '…' : t);
    if (sel) $('.ste-mzbar-text', bar).textContent = '“' + cut22(sel.map(x => x.text).join(' / ')) + '”';
    else if (act) $('.ste-mzbar-text', bar).textContent = '“' + cut22(act.text) + '” ' + (act.mode === 'solid' ? '단색' : '모자이크');
}
function updateMzUi() {
    const pv = state.preview;
    const c = pv && $('.ste-mzcount', pv.dom.ov);
    if (c) c.textContent = pv.marks.length ? `${pv.marks.length}곳 가림` : '';
}
function mzAct(act) {
    const pv = state.preview;
    const st = getSettings();
    const style = () => ({ id: ++pv.mzSeq, mode: st.mosaicMode, color: st.mosaicColor, size: st.mosaicSize });
    if (act === 'mz-one' || act === 'mz-all') {
        const sel = pv.mzSel;
        if (!sel) return toast('info', '먼저 가릴 글을 드래그해서 선택하세요');
        for (const m of sel) {
            if (act === 'mz-all') {
                if (!pv.marks.some(x => x.all && x.text === m.text)) pv.marks.push({ all: true, text: m.text, ...style() });
            } else if (!pv.marks.some(x => !x.all && x.partKey === m.partKey && x.text === m.text && x.nth === m.nth)) {
                pv.marks.push({ ...m, ...style() }); // 지금 고른 모양/색/크기를 이 모자이크가 기억한다
            }
        }
        clearSelection();
        pv.mzSel = null;
    } else if (act === 'mz-del') {
        pv.marks = pv.marks.filter(x => x.id !== pv.mzActive);
        pv.mzActive = null;
    } else if (act === 'mz-restyle') {
        const mk = pv.marks.find(x => x.id === pv.mzActive);
        if (mk) { mk.mode = st.mosaicMode; mk.color = st.mosaicColor; mk.size = st.mosaicSize; }
    } else if (act === 'mz-undo') { pv.marks.pop(); pv.mzActive = null; }
    else if (act === 'mz-clear') { pv.marks = []; pv.mzActive = null; }
    showMzBar();
    updateMzUi();
    renderStage().catch(err => console.error('[Excerpt] render', err));
}
function scheduleMosaic() {
    if (!state.preview) return;
    try { refreshMosaic(); } catch (err) {
        console.error('[Excerpt] mosaic', err);
        toast('error', '모자이크 오류: ' + (err?.message || err));
    }
}
// 좌표계: 영역 왼쪽 위가 (0,0), 단위는 css px, sc 는 캔버스 배율
function drawMosaic(c2, w, h, sc, size, color, mode, seed, textColor) {
    if (mode === 'solid') {
        // 단색: 고른 색으로 완전히 가림
        const m = /^#?([0-9a-f]{6})$/i.exec(color || '');
        const n = m ? parseInt(m[1], 16) : 0xC7CEEA;
        c2.fillStyle = `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
        c2.fillRect(0, 0, Math.ceil(w * sc), Math.ceil(h * sc));
        return;
    }
    // 모자이크(투명): 글자색 블록의 투명도만 달리해서 원래 배경이 비쳐 보인다. 색 설정과 무관.
    const tm = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(textColor || '');
    const R = tm ? +tm[1] : 70, G = tm ? +tm[2] : 70, B = tm ? +tm[3] : 70;
    const bs = Math.max(2, size);
    for (let by = 0, j = 0; by < h; by += bs, j++) {
        for (let bx = 0, i = 0; bx < w; bx += bs, i++) {
            const t = Math.sin((i + 1) * 12.9898 + (j + 1) * 78.233 + seed) * 43758.5453;
            const a = 0.2 + (t - Math.floor(t)) * 0.6;
            c2.fillStyle = `rgba(${R},${G},${B},${a.toFixed(2)})`;
            const x0 = Math.round(bx * sc), x1 = Math.round(Math.min(bx + bs, w) * sc);
            const y0 = Math.round(by * sc), y1 = Math.round(Math.min(by + bs, h) * sc);
            c2.fillRect(x0, y0, x1 - x0, y1 - y0);
        }
    }
}
// 가리는 영역 = 글자 높이에 딱 맞게 (줄 상자 높이보다 작게, 가로는 글자 폭 그대로)
function mzBox(r) {
    const h = Math.min(r.h, r.fs * 1.1);
    const x = Math.round(r.x), y = Math.round(r.y + (r.h - h) / 2);
    return { x, y, w: Math.ceil(r.w), h: Math.ceil(h), seed: x * 0.37 + y * 0.91 };
}
function refreshMosaic() {
    const pv = state.preview;
    if (!pv) return;
    const stage = pv.dom.stage;
    stage.querySelectorAll('.ste-mzov').forEach(n => n.remove());
    const st = getSettings();
    const sc = Math.min(2, window.devicePixelRatio || 1);
    for (const r of mzRects(stage)) {
        const b = mzBox(r);
        const c = document.createElement('canvas');
        c.width = Math.ceil(b.w * sc);
        c.height = Math.ceil(b.h * sc);
        c.className = 'ste-mzov' + (pv.mzActive != null && String(pv.mzActive) === r.mid ? ' on' : '');
        c.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px;`;
        drawMosaic(c.getContext('2d'), b.w, b.h, sc,
            parseInt(r.size, 10) || parseInt(st.mosaicSize, 10) || 4,
            r.color || st.mosaicColor, r.mode || st.mosaicMode, b.seed, r.col);
        stage.appendChild(c);
    }
}

/* --- CSS mask 로 그려진 아이콘(저장 도구가 못 그림)을 배경 이미지로 미리 구워 둔다 --- */
function maskBox(iw, ih, W, H, size, pos) {
    iw = iw || W; ih = ih || H;
    let w = iw, h = ih;
    const sz = String(size || 'auto').trim();
    if (sz === 'contain') { const r = Math.min(W / iw, H / ih); w = iw * r; h = ih * r; }
    else if (sz === 'cover') { const r = Math.max(W / iw, H / ih); w = iw * r; h = ih * r; }
    else if (sz !== 'auto' && sz !== 'auto auto') {
        const t = sz.split(/\s+/);
        const val = (x, base) => (x.endsWith('%') ? base * parseFloat(x) / 100 : parseFloat(x));
        w = t[0] === 'auto' ? null : val(t[0], W);
        h = (t[1] === undefined || t[1] === 'auto') ? null : val(t[1], H);
        if (w == null && h == null) { w = iw; h = ih; }
        else if (w == null) w = iw * h / ih;
        else if (h == null) h = ih * w / iw;
    }
    const pt = String(pos || '0% 0%').trim().split(/\s+/);
    const place = (tok, free) => (tok === 'center' ? free / 2 : (tok === 'left' || tok === 'top') ? 0
        : (tok === 'right' || tok === 'bottom') ? free : tok.endsWith('%') ? free * parseFloat(tok) / 100 : (parseFloat(tok) || 0));
    return { x: place(pt[0], W - w), y: place(pt[1] ?? pt[0], H - h), w, h };
}
async function rasterizeMasks(root) {
    const els = [root, ...root.querySelectorAll('*')];
    for (const e of els) {
        const cs = getComputedStyle(e);
        const mi = (cs.maskImage && cs.maskImage !== 'none') ? cs.maskImage : (cs.webkitMaskImage && cs.webkitMaskImage !== 'none' ? cs.webkitMaskImage : '');
        const m = /url\((['"]?)(.*?)\1\)/.exec(mi);
        if (!m) continue;
        const w = e.offsetWidth, h = e.offsetHeight;
        const clearMask = () => ['mask-image', '-webkit-mask-image'].forEach(k => e.style.setProperty(k, 'none', 'important'));
        if (w < 1 || h < 1) continue;
        try {
            const img = await loadImg((await toDataUrl(m[2])) || m[2]);
            const S = 2;
            const cv = document.createElement('canvas');
            cv.width = Math.ceil(w * S);
            cv.height = Math.ceil(h * S);
            const c2 = cv.getContext('2d');
            const bg = cs.backgroundColor;
            c2.fillStyle = (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') ? bg : cs.color;
            c2.fillRect(0, 0, cv.width, cv.height);
            c2.globalCompositeOperation = 'destination-in';
            const bx = maskBox(img.naturalWidth || img.width, img.naturalHeight || img.height, w, h,
                cs.maskSize || cs.webkitMaskSize, cs.maskPosition || cs.webkitMaskPosition);
            c2.drawImage(img, bx.x * S, bx.y * S, bx.w * S, bx.h * S);
            e.style.setProperty('background-image', `url(${cv.toDataURL()})`, 'important');
            e.style.setProperty('background-color', 'transparent', 'important');
            e.style.setProperty('background-size', '100% 100%', 'important');
            e.style.setProperty('background-repeat', 'no-repeat', 'important');
            clearMask();
        } catch (err) {
            console.warn('[Excerpt] mask', err);
            e.style.setProperty('background', 'none', 'important'); // 네모로 나오는 것보다 비우는 게 낫다
            clearMask();
        }
    }
}
// 저장용 복제본에서만: 저장 도구가 어색하게 그리는 inset 그림자/입체 테두리를 단순화 (액자처럼 두껍게 보이는 현상)
function splitShadows(v) {
    const out = [];
    let d = 0, cur = '';
    for (const ch of v) {
        if (ch === '(') d++;
        if (ch === ')') d--;
        if (ch === ',' && d === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
}
function simplifyForExport(root) {
    root.querySelectorAll('*').forEach(e => {
        const cs = getComputedStyle(e);
        const bs = cs.boxShadow;
        if (bs && bs !== 'none' && /inset/.test(bs)) {
            const kept = splitShadows(bs).filter(x => !/\binset\b/.test(x));
            e.style.setProperty('box-shadow', kept.length ? kept.join(', ') : 'none', 'important');
        }
        if (/ridge|groove|inset|outset|double/.test(cs.borderTopStyle + cs.borderLeftStyle)) {
            e.style.setProperty('border-style', 'solid', 'important');
        }
    });
}

/* --- 복제본이 스타일시트에 의존하지 않도록, 지금 화면에서 계산된 스타일을 요소마다 직접 박는다 --- */
function cssOf(cs) {
    let t = '';
    for (let i = 0; i < cs.length; i++) {
        const n = cs[i];
        if (n === 'content' || n.startsWith('transition') || n.startsWith('animation')) continue;
        t += `${n}:${cs.getPropertyValue(n)};`;
    }
    return t + 'transition:none;animation:none;';
}
function mkPseudo(info) {
    let n;
    if (info.img) { n = document.createElement('img'); n.src = info.img; n.alt = ''; }
    else { n = document.createElement('span'); n.textContent = info.text; }
    n.setAttribute('style', info.css);
    return n;
}
function inlineStyles(root, opt = {}) {
    const skip = e => e.classList.contains('ste-blurlayer') || e.classList.contains('ste-noexport') || e.tagName === 'CANVAS';
    const els = [...(opt.includeRoot === false ? [] : [root]), ...root.querySelectorAll('*')].filter(e => !skip(e));
    // 1단계: DOM 을 바꾸기 전에 전부 읽는다
    const plan = els.map(e => {
        const o = { e, css: cssOf(getComputedStyle(e)), pre: null, post: null };
        if (e.tagName === 'TEXTAREA') {
            o.ph = e.getAttribute('placeholder') || '';
            const pcs = getComputedStyle(e, '::placeholder');
            o.phColor = pcs.color;
            o.phOpacity = pcs.opacity;
        }
        for (const w of ['before', 'after']) {
            const ps = getComputedStyle(e, '::' + w);
            const c = ps.content;
            if (c && c !== 'none' && c !== 'normal' && ps.display !== 'none') {
                const um = /^url\((['"]?)(.*?)\1\)/.exec(c);
                const m = /^(["'])([\s\S]*)\1$/.exec(c);
                o[w === 'before' ? 'pre' : 'post'] = um
                    ? { img: um[2], css: cssOf(ps) }
                    : { text: m ? m[2].replace(/\\(["'\\])/g, '$1') : '', css: cssOf(ps) };
            }
        }
        return o;
    });
    // 2단계: 적용 (::before/::after 는 진짜 요소로, textarea 는 안내문구가 보이는 div 로)
    plan.forEach(o => {
        if (o.e.tagName === 'TEXTAREA') {
            const d = document.createElement('div');
            d.setAttribute('style', o.css);
            d.style.color = o.phColor;
            d.style.whiteSpace = 'pre-wrap';
            d.style.opacity = o.phOpacity;
            d.textContent = parseFloat(o.phOpacity) === 0 ? '' : o.ph; // 테마 CSS 가 기본 문구를 숨겼으면 비운다
            o.e.replaceWith(d);
            return;
        }
        o.e.setAttribute('style', o.css);
        // 테마 CSS 가 다시 겹치지 않도록 테마 쪽 class/id 는 지우고, 내 코드가 쓰는 ste- class 만 남긴다
        const keep = [...o.e.classList].filter(c => c.startsWith('ste-'));
        o.e.removeAttribute('class');
        keep.forEach(c => o.e.classList.add(c));
        o.e.removeAttribute('id');
        if (o.pre) o.e.insertBefore(mkPseudo(o.pre), o.e.firstChild);
        if (o.post) o.e.appendChild(mkPseudo(o.post));
    });
    root.classList.add('ste-nopseudo'); // 진짜 요소로 옮겼으니 원래 가상요소는 끈다
}
function freezeStage(stage) {
    inlineStyles(stage, { includeRoot: false });
    stage.dataset.frozen = '1';
}

/* --- 온라인 이미지: 서버가 허용하면 내려받아 data: 주소로 내장 (저장 도구는 CORS 없는 원격 이미지를 못 읽는다) --- */
const imgCache = new Map();
const failedHosts = new Set();
async function toDataUrl(url) {
    if (!url || url.startsWith('data:')) return url;
    let abs;
    try { abs = new URL(url, location.href).href; } catch { return null; }
    if (imgCache.has(abs)) return imgCache.get(abs);
    let blob = null;
    const tries = [() => fetch(abs, { mode: 'cors', credentials: 'omit' }), () => fetch('/proxy/' + abs)];
    for (const t of tries) {
        try { const r = await t(); if (r.ok) { blob = await r.blob(); break; } } catch { /* 다음 방법 */ }
    }
    let out = null;
    if (blob) out = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(blob); });
    if (!out) { try { failedHosts.add(new URL(abs).host); } catch { /* noop */ } }
    imgCache.set(abs, out);
    return out;
}
function urlsIn(v) {
    const out = [];
    String(v || '').replace(/url\((['"]?)(.*?)\1\)/g, (m, q, u) => { out.push(u); return m; });
    return out;
}
function isRemote(u) {
    try {
        const a = new URL(u, location.href);
        return a.protocol !== 'data:' && a.protocol !== 'blob:' && a.origin !== location.origin;
    } catch { return false; }
}
function hasRemoteImages(root) {
    for (const e of [root, ...root.querySelectorAll('*')]) {
        if (e.tagName === 'IMG' && isRemote(e.getAttribute('src'))) return true;
        for (const pe of [null, '::before', '::after']) {
            const cs = getComputedStyle(e, pe);
            if ([cs.backgroundImage, cs.borderImageSource, cs.content, cs.listStyleImage].some(v => urlsIn(v).some(isRemote))) return true;
        }
    }
    return false;
}
async function embedImages(root) {
    const els = [root, ...root.querySelectorAll('*')];
    const props = ['background-image', 'border-image-source', 'list-style-image'];
    const urls = new Set();
    for (const e of els) {
        if (e.tagName === 'IMG') { const sr = e.getAttribute('src'); if (sr && !sr.startsWith('data:')) urls.add(sr); }
        for (const p of props) urlsIn(e.style.getPropertyValue(p)).forEach(u => { if (!u.startsWith('data:')) urls.add(u); });
    }
    const list = [...urls];
    const map = new Map();
    let idx = 0;
    // 여러 장을 동시에 내려받는다 (한 장씩 하면 오래 걸림)
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, async () => {
        while (idx < list.length) { const u = list[idx++]; map.set(u, await toDataUrl(u)); }
    }));
    for (const e of els) {
        if (e.tagName === 'IMG') { const d = map.get(e.getAttribute('src')); if (d) e.setAttribute('src', d); }
        for (const p of props) {
            const v = e.style.getPropertyValue(p);
            if (!v || !v.includes('url(')) continue;
            const nv = v.replace(/url\((['"]?)(.*?)\1\)/g, (m, q, u) => {
                if (u.startsWith('data:')) return m;
                const d = map.get(u);
                return d ? `url("${d}")` : 'linear-gradient(transparent,transparent)'; // 못 가져온 건 빼서 저장 도구가 기다리지 않게
            });
            if (nv !== v) e.style.setProperty(p, nv, e.style.getPropertyPriority(p));
        }
    }
    if (failedHosts.size) {
        toast('warning', `온라인 이미지(${[...failedHosts].slice(0, 2).join(', ')})를 가져오지 못했어요. 해당 서버가 외부 사용을 막고 있어요. 실리태번 config.yaml 에서 enableCorsProxy: true 로 바꾸고 서버를 다시 켜면 해결될 수 있어요.`);
        failedHosts.clear();
    }
}

/* --- 다른 테마의 모양까지 그대로: 커스텀 CSS 를 "잠깐" 바꿔 계산해서 요소에 박은 뒤 즉시 되돌린다 (한 번의 동기 작업이라 화면에 보이지 않음) --- */
const themeCssCache = new Map();
// @import 는 비동기로 로드돼 바로 계산에 못 쓰므로, 내용을 내려받아 그 자리에 풀어 넣는다 (상대 주소는 절대 주소로)
async function inlineCssImports(css, base = location.href, depth = 0) {
    const re = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?[^;]*;/g;
    const found = [...css.matchAll(re)];
    if (!found.length) return css;
    let out = css;
    for (const m of found) {
        let text = '';
        if (depth < 3) {
            try {
                const abs = new URL(m[2], base).href;
                let r;
                try { r = await fetch(abs, { mode: 'cors', credentials: 'omit' }); } catch { r = await fetch('/proxy/' + abs); }
                if (r.ok) {
                    let t = await r.text();
                    t = t.replace(/url\(\s*(['"]?)(?!data:|https?:|\/\/)([^'")]+)\1\s*\)/g, (mm, q, u) => `url("${new URL(u, abs).href}")`);
                    text = await inlineCssImports(t, abs, depth + 1);
                    importStats.ok++;
                } else importStats.fail++;
            } catch { importStats.fail++; /* 못 가져오면 건너뜀 */ }
        }
        out = out.split(m[0]).join(text);
    }
    return out;
}
const importStats = { ok: 0, fail: 0 };
async function themeCssFor(theme) {
    if (themeCssCache.has(theme.name)) return themeCssCache.get(theme.name);
    importStats.ok = 0; importStats.fail = 0;
    const css = await inlineCssImports(String(theme.custom_css || ''));
    if (importStats.fail) toast('warning', `이 테마가 불러오는 CSS 파일 ${importStats.ok + importStats.fail}개 중 ${importStats.fail}개를 못 가져와서 모양이 다를 수 있어요. (서버가 외부 사용을 막은 경우 config.yaml 의 enableCorsProxy: true 를 켜 보세요)`);
    themeCssCache.set(theme.name, css);
    return css;
}
function findCustomStyle() {
    const byId = document.getElementById('custom-style');
    if (byId) return byId;
    const live = String(ctx()?.powerUserSettings?.custom_css ?? state.pu?.custom_css ?? '').trim();
    if (!live) return null;
    return [...document.querySelectorAll('style')].find(st => st.textContent.trim() === live) || null;
}
// 글꼴 정의(@font-face)만, 그리고 지금 없는 글꼴 이름만 추가한다. (다른 건 절대 화면에 붙이지 않음)
function ensureThemeFonts(theme, css) {
    const id = 'ste-fonts-' + String(theme.name || '').replace(/[^\w가-힣]/g, '_');
    if (document.getElementById(id)) return;
    const have = new Set([...document.fonts].map(f => String(f.family).replace(/["']/g, '').trim().toLowerCase()));
    const faces = (css.match(/@font-face\s*\{[^}]*\}/g) || []).filter(f => {
        const m = /font-family\s*:\s*([^;}]+)/i.exec(f);
        const fam = m ? m[1].replace(/["']/g, '').trim().toLowerCase() : '';
        return fam && !have.has(fam);
    });
    if (!faces.length) return;
    const st = document.createElement('style');
    st.id = id;
    st.textContent = faces.join('\n');
    document.head.appendChild(st);
}
function withThemeCss(theme, css, fn) {
    const styleEl = findCustomStyle();
    const tmp = document.createElement('style');
    tmp.textContent = css;
    const prevBody = document.body.className;
    try {
        // 원본 CSS 는 내용을 바꾸지 않고 잠깐 꺼 둔다 → 다시 켜도 다시 불러오지 않는다
        if (styleEl) { styleEl.disabled = true; if (styleEl.sheet) styleEl.sheet.disabled = true; }
        document.head.appendChild(tmp);
        if (theme.chat_display !== undefined) {
            const cls = ['flatchat', 'bubblechat', 'documentstyle'];
            cls.forEach(c => document.body.classList.remove(c));
            const m = cls[Number(theme.chat_display)];
            if (m) document.body.classList.add(m);
        }
        for (const [k, cls] of Object.entries({ waifuMode: 'waifuMode', fast_ui_mode: 'no-blur', noShadows: 'noShadows' })) {
            if (theme[k] !== undefined) document.body.classList.toggle(cls, !!theme[k]);
        }
        void document.body.offsetWidth; // 새 CSS 로 레이아웃 계산
        return fn();
    } finally {
        tmp.remove();
        if (styleEl) { styleEl.disabled = false; if (styleEl.sheet) styleEl.sheet.disabled = false; }
        document.body.className = prevBody;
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

function renderCards(root, items, s, opt = {}) {
    const { fn = null, marks = [] } = opt;
    const rep = t => (fn ? fn(t) : t);
    const groups = [];
    for (const it of items) {
        const g = groups[groups.length - 1];
        if (g && g.mesId === it.mesId) g.parts.push(it);
        else groups.push({ ...it, parts: [it] });
    }
    const liveMes = $('#chat .mes');
    const basePad = (liveMes && parseFloat(getComputedStyle(liveMes).paddingLeft)) || 14;
    const mcs = liveMes ? getComputedStyle(liveMes) : null;
    groups.forEach(g => {
        const showAv = g.isUser ? s.showUserAvatar : s.showCharAvatar;
        const showName = g.isUser ? s.showUserName : s.showCharName;
        const mes = el('div', 'mes ste-mes');
        mes.setAttribute('is_user', String(g.isUser));
        mes.setAttribute('ch_name', rep(g.name));
        if (!s.useMesBox) for (const [k, v] of Object.entries(RESET_MES)) mes.style.setProperty(k, v, 'important');
        if (s.autoHeight) { // 테마가 장식 때문에 늘려 둔 높이를 글 길이에 맞춘다 (장식이 잘릴 수 있음)
            mes.style.setProperty('min-height', '0', 'important');
            mes.style.setProperty('height', 'auto', 'important');
            mes.style.setProperty('padding-bottom', mcs ? mcs.paddingTop : '10px', 'important'); // 일러스트 자리로 늘려 둔 아래 여백 제거
            mes.style.setProperty('max-height', 'none', 'important');
            mes.style.setProperty('aspect-ratio', 'auto', 'important');
        }
        if (!showAv) {
            // 사진이 없으면 글이 가장자리에 붙어 보이므로 좌우 여백을 조금 더 준다
            mes.style.setProperty('padding-left', basePad + 10 + 'px', 'important');
            mes.style.setProperty('padding-right', basePad + 10 + 'px', 'important');
        }
        const parts = g.parts.map((p, i) =>
            `${i ? gapHtml(s) : ''}<div class="ste-part" data-key="${esc(p.key)}"><div class="ste-ptxt">${buildPart(p, fn, marks)}</div>` +
            `<button type="button" class="ste-rm ste-noexport" data-rm="${esc(p.key)}" aria-label="이 구간 빼기">✕</button></div>`
        ).join('');
        mes.innerHTML =
            (showAv ? `<div class="mesAvatarWrapper" style="transform:translateX(8px)"><div class="avatar"><img src="${esc(g.avatar)}" alt=""></div></div>` : '') +
            `<div class="mes_block">` +
            (showName ? `<div class="ch_name flex-container"><div class="flex-container alignItemsBaseline"><span class="name_text">${esc(rep(g.name))}</span></div></div>` : '') +
            `<div class="mes_text">${parts}</div></div>`;
        if (s.autoHeight) {
            mes.querySelectorAll('.mes_block, .mes_text').forEach(n => {
                for (const [k, v] of [['min-height', '0'], ['height', 'auto'], ['max-height', 'none'], ['padding-bottom', '0'], ['margin-bottom', '0'], ['aspect-ratio', 'auto']]) n.style.setProperty(k, v, 'important');
            });
        }
        if (s.useMesBox) {
            // 블러 층이 박스의 반투명 배경 "아래"에 깔리도록 형제 요소로 둔다 (저장 이미지에서도 유리처럼 보이게)
            const w = el('div', 'ste-mesw');
            w.style.cssText = `position:relative;margin:${mcs ? mcs.margin : '0'};border-radius:${mcs ? mcs.borderRadius : '0'};`;
            w.appendChild(el('div', 'ste-blurlayer'));
            mes.style.setProperty('margin', '0', 'important');
            mes.style.setProperty('position', 'relative', 'important');
            w.appendChild(mes);
            root.appendChild(w);
        } else root.appendChild(mes);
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
    stage.classList.toggle('ste-autoh', !!s.autoHeight);
    stage.style.setProperty('--ste-radius', frameRadiusPx(s) + 'px');
    applyThemeVars(stage, s.themeName);
    const themeObj = s.themeName ? getThemes().find(t => t.name === s.themeName) : null;
    const swapTheme = !!themeObj && themeObj.name !== (ctx()?.powerUserSettings?.theme ?? state.pu?.theme);
    stage.dataset.frozen = '';
    pv.themeBg = null;
    stage.appendChild(el('div', 'ste-bg'));
    const content = el('div', 'ste-content');
    stage.appendChild(content);

    if (s.includeTopbar) {
        const tb = buildTopbar();
        if (tb) content.appendChild(tb);
    }
    const body = el('div', 'ste-body');
    const panel = el('div', 'ste-panel', s.useWindow ? '<div class="ste-blurlayer"></div>' : '');
    const liveChat = $('#chat');
    panel.style.borderRadius = s.useWindow && liveChat ? getComputedStyle(liveChat).borderRadius : '0';
    const { root: chatRoot, chatBox } = buildChatTree(!!s.useWindow);
    panel.appendChild(chatRoot);
    body.appendChild(panel);
    content.appendChild(body);
    renderCards(chatBox, pv.items, s, { fn: buildReplacer(s, pv.items), marks: pv.marks });
    if (s.includeSendbar) {
        const sb = buildSendbar(s);
        if (sb) {
            body.appendChild(sb);
            if (!swapTheme) { // 다른 테마면 아래에서 그 테마 CSS 로 한꺼번에 고정한다
                try { inlineStyles(sb.lastElementChild); await rasterizeMasks(sb.lastElementChild); } catch (err) { console.error('[Excerpt] inline', err); }
            }
            if (my !== pv.token) return;
        }
    }

    let swapped = false;
    if (swapTheme) {
        try {
            const themeCss = await themeCssFor(themeObj);
            if (my !== pv.token) return;
            ensureThemeFonts(themeObj, themeCss);
            withThemeCss(themeObj, themeCss, () => { freezeStage(stage); pv.themeBg = readLiveBackground(); });
            await rasterizeMasks(stage);
            await embedImages(stage);
            swapped = true;
        } catch (err) {
            console.error('[Excerpt] theme', err);
            toast('error', '테마 적용 오류: ' + (err?.message || err));
        }
        if (my !== pv.token) return;
    }
    if (swapped) stage.classList.remove('ste-fontfix'); else fixFont(stage);
    fit();
    await document.fonts?.ready;
    await Promise.all([...stage.querySelectorAll('img')].map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
    if (my !== pv.token) return;
    fit();
    await bake(stage);
    if (my !== pv.token) return;
    fit();
    scheduleMosaic();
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
    const rc = $('[data-opt="radiusCustom"]', ov);
    if (rc) { rc.style.display = ''; rc.disabled = s.radius !== 'custom'; rc.style.opacity = s.radius === 'custom' ? '1' : '.4'; }
    const mzs = $('.ste-sec[data-sec="mz"]', ov);
    if (mzs) mzs.dataset.mzmode = s.mosaicMode === 'solid' ? 'solid' : 'pixel';
    ov.querySelectorAll('[data-sw]').forEach(b => b.classList.toggle('on', b.dataset.sw.toLowerCase() === String(s.mosaicColor).toLowerCase()));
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
            <div class="ste-mzbar"><span class="ste-mzbar-text"></span>
                <span class="ste-mzsel"><button type="button" class="ste-mini" data-act="mz-one">가리기</button>
                <button type="button" class="ste-mini" data-act="mz-all">같은 글 모두</button></span>
                <span class="ste-mzact"><button type="button" class="ste-mini" data-act="mz-del">해제</button>
                <button type="button" class="ste-mini" data-act="mz-restyle">지금 설정으로 바꾸기</button></span>
            </div>
            <div class="ste-opts">
                <div class="ste-grp"><span class="ste-lab">테마</span>
                    <select data-opt="themeName">${themeOptionsHtml()}</select>
                </div>
                <div class="ste-grp"><span class="ste-lab">배경</span>
                    <select data-opt="bgName">${bgOptionsHtml()}</select>
                </div>
                <div class="ste-grp"><span class="ste-lab">디자인</span>
                    <label><input type="checkbox" data-opt="useWindow"> 채팅창 틀</label>
                    <label><input type="checkbox" data-opt="useMesBox"> 메시지 박스</label>
                    <label><input type="checkbox" data-opt="autoHeight"> 높이 자동</label>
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
                        <option value="custom">직접 입력</option>
                    </select>
                    <input type="text" inputmode="numeric" data-opt="radiusCustom" maxlength="3" placeholder="px">
                </div>
                <details class="ste-sec" data-sec="rep" open>
                    <summary><button type="button" class="ste-pencil" data-act="edit" aria-label="편집"><i class="fa-solid fa-pencil"></i></button>단어 치환</summary>
                    <div class="ste-grp">
                        <label><input type="checkbox" data-opt="replaceOn"> 사용</label>
                        <button type="button" class="ste-mini ste-edit-only" data-act="addrule">＋ 규칙 추가</button>
                    </div>
                    <div class="ste-rules"></div>
                </details>
                <details class="ste-sec" data-sec="mz" data-mzmode="pixel">
                    <summary><button type="button" class="ste-pencil" data-act="edit" aria-label="편집"><i class="fa-solid fa-pencil"></i></button>모자이크 <span class="ste-mzcount"></span></summary>
                    <small>미리보기의 글을 드래그하면 [가리기] 버튼이 떠요.</small>
                    <div class="ste-grp"><span class="ste-lab">모양</span>
                        <select data-opt="mosaicMode">
                            <option value="pixel">모자이크 (투명)</option>
                            <option value="solid">단색</option>
                        </select>
                    </div>
                    <div class="ste-grp ste-for-pixel"><span class="ste-lab">픽셀 크기</span>
                        <select data-opt="mosaicSize">
                            <option value="3">아주 작게 · 3px</option>
                            <option value="4">작게 · 4px</option>
                            <option value="6">보통 · 6px</option>
                            <option value="8">크게 · 8px</option>
                            <option value="12">아주 크게 · 12px</option>
                        </select>
                    </div>
                    <div class="ste-grp ste-for-solid"><span class="ste-lab">색</span>
                        <span class="ste-swatches"><button type="button" class="ste-sw" data-sw="#FFC8DD" style="background:#FFC8DD" aria-label="#FFC8DD"></button><button type="button" class="ste-sw" data-sw="#FFD6A5" style="background:#FFD6A5" aria-label="#FFD6A5"></button><button type="button" class="ste-sw" data-sw="#FDFFB6" style="background:#FDFFB6" aria-label="#FDFFB6"></button><button type="button" class="ste-sw" data-sw="#CAFFBF" style="background:#CAFFBF" aria-label="#CAFFBF"></button><button type="button" class="ste-sw" data-sw="#9BF6FF" style="background:#9BF6FF" aria-label="#9BF6FF"></button><button type="button" class="ste-sw" data-sw="#A0C4FF" style="background:#A0C4FF" aria-label="#A0C4FF"></button><button type="button" class="ste-sw" data-sw="#BDB2FF" style="background:#BDB2FF" aria-label="#BDB2FF"></button><button type="button" class="ste-sw" data-sw="#FFC6FF" style="background:#FFC6FF" aria-label="#FFC6FF"></button><button type="button" class="ste-sw" data-sw="#E2E8F0" style="background:#E2E8F0" aria-label="#E2E8F0"></button><button type="button" class="ste-sw" data-sw="#C7CEEA" style="background:#C7CEEA" aria-label="#C7CEEA"></button></span>
                        <input type="color" data-opt="mosaicColor" aria-label="가리는 색 직접 고르기">
                    </div>
                    <div class="ste-grp ste-edit-only">
                        <button type="button" class="ste-mini" data-act="mz-undo">되돌리기</button>
                        <button type="button" class="ste-mini" data-act="mz-clear">모두 해제</button>
                    </div>
                </details>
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
    Object.assign(pv, { marks: [], ruleInput: null, mzSel: null, mzActive: null, mzSeq: 0, pressUntil: 0, mzToken: 0 });
    loadThemes().then(() => refreshThemeSelect(ov)).catch(() => { /* 목록 없이도 동작 */ });
    loadBackgrounds().then(() => refreshBgSelect(ov)).catch(() => { /* 목록 없이도 동작 */ });
    renderRulesUi(ov);
    // 복제본 안의 요소가 실리태번 쪽 클릭/터치 핸들러를 건드리지 않도록 이벤트를 창 안에서 끊는다
    ['click', 'dblclick', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'pointerdown', 'pointerup'].forEach(t => ov.addEventListener(t, e => e.stopPropagation()));

    ov.addEventListener('click', e => {
        if (e.target === ov) return Date.now() - pv.openedAt > 500 ? closePreview(true) : undefined;
        // 가려진 글을 누르면 그 모자이크만 해제/스타일 변경할 수 있다
        const mzEl = e.target.closest('.ste-mz');
        if (mzEl && (getSelection()?.isCollapsed ?? true)) {
            const id = Number(mzEl.dataset.mid);
            if (pv.marks.some(m => m.id === id)) {
                pv.mzActive = id;
                pv.mzSel = null;
                showMzBar();
                refreshMosaic();
                return;
            }
        }
        if (pv.mzActive != null && !e.target.closest('.ste-mzbar')) {
            pv.mzActive = null;
            showMzBar();
            refreshMosaic();
        }
        const rm = e.target.closest('[data-rm]');
        if (rm) {
            pv.items = pv.items.filter(i => i.key !== rm.dataset.rm);
            if (!pv.items.length) return closePreview(true);
            return renderStage().catch(err => console.error('[Excerpt] render', err));
        }
        const sw = e.target.closest('[data-sw]');
        if (sw && !pv.busy) {
            const st = getSettings();
            st.mosaicColor = sw.dataset.sw;
            saveSettings();
            syncOptUi(ov, st);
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
        else if (act === 'edit') {
            e.preventDefault();
            const sec = b.closest('.ste-sec');
            sec.classList.toggle('editing');
            b.classList.toggle('on', sec.classList.contains('editing'));
        } else if (act.startsWith('mz-')) mzAct(act);
        else if (['addrule', 'rmrule', 'rule-ok', 'rule-cancel', 'rule-delword'].includes(act)) ruleAct(act, b);
    });
    ov.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing && e.target.matches?.('[data-ri]')) {
            e.preventDefault();
            ruleAct('rule-ok', e.target);
        }
    });
    const applyOpt = o => {
        const st = getSettings();
        st[o.dataset.opt] = o.type === 'checkbox' ? o.checked : o.value;
        if (o.dataset.opt === 'themeName') {
            const mem = st.themeBg?.[o.value || '__current__'];
            if (mem !== undefined) st.bgName = mem; // 이 테마에서 마지막으로 고른 배경을 불러온다
        } else if (o.dataset.opt === 'bgName') {
            st.themeBg[st.themeName || '__current__'] = o.value; // 테마별로 배경을 기억한다
        }
        saveSettings();
        syncOptUi(ov, st);
        renderStage().catch(err => console.error('[Excerpt] render', err));
    };
    ov.addEventListener('change', e => {
        const ron = e.target.closest('[data-ron]');
        if (ron) {
            const st = getSettings();
            if (st.rules[Number(ron.dataset.ron)]) st.rules[Number(ron.dataset.ron)].on = ron.checked;
            saveSettings();
            return renderStage().catch(err => console.error('[Excerpt] render', err));
        }
        const rf = e.target.closest('[data-rf]'), rr = e.target.closest('[data-rr]');
        if (rf || rr) return ruleChanged(rf || rr, rf ? 'find' : 'repl');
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

    // 모자이크: 미리보기 안에서 선택한 글 기억 (버튼을 누르는 순간 선택이 풀려도 유지)
    pv.onSelChange = () => {
        clearTimeout(pv.selT);
        pv.selT = setTimeout(function tick() {
            if (state.preview !== pv) return;
            const wait = pv.pressUntil - Date.now();
            if (wait > 0) { pv.selT = setTimeout(tick, wait + 30); return; }
            pv.mzSel = snapshotStageSelection(pv.dom.stage);
            showMzBar();
        }, 150);
    };
    document.addEventListener('selectionchange', pv.onSelChange);
    const bar = $('.ste-mzbar', ov);
    const press = () => { pv.pressUntil = Date.now() + 800; };
    ['pointerdown', 'pointerup', 'touchstart', 'touchend'].forEach(t => bar.addEventListener(t, press, { passive: true }));
    bar.addEventListener('mousedown', e => e.preventDefault());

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
    document.removeEventListener('selectionchange', pv.onSelChange);
    clearTimeout(pv.mzTimer);
    clearTimeout(pv.selT);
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

async function renderStageCanvas(stage, scaleOverride) {
    const h2c = await getH2C();
    refreshMosaic(); // 최신 모자이크 캔버스 보장
    // 보이는 미리보기(확대/축소 중)를 직접 찍지 않고, 원본 크기의 복제본을 화면 밖에서 찍는다
    const host = el('div', 'ste-offscreen');
    const clone = stage.cloneNode(true);
    clone.querySelectorAll('.ste-noexport').forEach(n => n.remove());
    clone.classList.add('ste-mzshow');
    // 캔버스는 복제해도 그림이 복사되지 않으므로 직접 옮긴다
    const srcCv = stage.querySelectorAll('canvas.ste-mzov'), dstCv = clone.querySelectorAll('canvas.ste-mzov');
    srcCv.forEach((c, i) => { dstCv[i]?.getContext('2d').drawImage(c, 0, 0); });
    host.appendChild(clone);
    document.body.appendChild(host);
    try {
        if (stage.dataset.frozen !== '1' && hasRemoteImages(clone)) {
            freezeStage(clone);
            await rasterizeMasks(clone);
            await embedImages(clone);
        }
        simplifyForExport(clone);
        await document.fonts?.ready;
        await Promise.all([...clone.querySelectorAll('img')].map(i => (i.complete ? null : new Promise(r => { i.onload = i.onerror = r; }))));
        const H = clone.offsetHeight;
        const sc = scaleOverride || Math.max(1, Math.min(2, Math.sqrt(14e6 / (STAGE_W * H))));
        const canvas = await h2c(clone, { scale: sc, useCORS: true, backgroundColor: null, logging: false, imageTimeout: 5000 });
        return { canvas, sc };
    } finally {
        host.remove();
    }
}

async function capture() {
    return (await renderStageCanvas(state.preview.dom.stage)).canvas;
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

    import('../../../power-user.js').then(m => { state.pu = m.power_user; state.puThemes = m.themes; }).catch(() => { /* getContext 로 대체 */ });
    loadThemes().catch(() => { /* 미리 읽어 두기 */ });
    console.log('[Excerpt] ready');
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
