const $ = (s) => document.querySelector(s);
let me = null, ws = null, stream = null, registering = false, searching = false, mode = null, game = null;
// Картинка по умолчанию, пока нет аватара
const NO_AVATAR = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40" fill="#009900"><circle cx="20" cy="15" r="7"/><path d="M7 36c1-9 6-12 13-12s12 3 13 12"/></svg>');
const peers = new Map(); // id -> { user, pc, tile, candidates }

// Создание элементов. Текст вставляется только как текст (защита от XSS)
function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}
const button = (text, onclick, className = '') => el('button', { textContent: text, onclick, className, type: 'button' });

let toastTimer;
function toast(text) {
    $('#toast').textContent = text;
    $('#toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 3500);
}

async function api(url, body) {
    const res = await fetch('/api/' + url, body && {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) { toast(data.error); throw new Error(data.error); }
    return data;
}

// ---------- вход и регистрация ----------
$('#authSwitch').onclick = () => {
    registering = !registering;
    $('#regFields').hidden = !registering;
    $('#authForm').name.required = $('#authForm').birthdate.required = registering;
    $('#authSubmit').textContent = registering ? 'Создать аккаунт' : 'Войти';
    $('#authSwitch').textContent = registering ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Регистрация';
};

$('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    await api(registering ? 'register' : 'login', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    start();
};

$('#logout').onclick = async () => { await api('logout', {}); location.reload(); };

async function start() {
    const res = await fetch('/api/me');
    if (!res.ok) { $('#auth').hidden = false; return; }
    me = await res.json();
    $('#auth').hidden = true;
    $('#nav').hidden = false;
    render();
    fillProfile();
    showTab('call');
    connect();
}

async function refresh() {
    me = await api('me');
    render();
}

function showTab(name) {
    for (const id of ['call', 'friends', 'games', 'profile']) $('#' + id).hidden = id !== name;
    document.querySelectorAll('nav [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    if (name === 'friends' || name === 'profile') refresh();
}
document.querySelectorAll('nav [data-tab]').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });

const avatarImg = (u) => el('img', { className: 'avatar', src: u.avatar || NO_AVATAR, alt: '' });

function render() {
    $('#find').hidden = !me.canRandom || mode !== null || searching;
    $('#ageNote').textContent = !me.adult ? 'Вам доступны звонки только с друзьями.'
        : me.banned ? 'Рулетка закрыта из-за жалоб. Звонки с друзьями работают.'
            : !me.ageVerified ? 'Рулетка откроется после проверки возраста администратором.' : '';
    $('#myCode').textContent = me.code;
    $('#level').textContent = `${me.name} · уровень ${me.progress.level}`;
    $('#bar').max = me.progress.need;
    $('#bar').value = me.progress.current;
    $('#xpText').textContent = `${me.progress.current} / ${me.progress.need} XP до следующего уровня (всего ${me.xp}). Рекорд в счёте: ${me.records.quiz || 0}`;
    $('#avatar').src = me.avatar || NO_AVATAR;

    $('#requests').replaceChildren(...(me.requests.length ? me.requests.map((u) => el('div', { className: 'person' },
        avatarImg(u), el('b', { textContent: u.name }),
        button('Принять', async () => { await api('friends/answer', { id: u.id, accept: true }); refresh(); }, 'primary'),
        button('Отклонить', async () => { await api('friends/answer', { id: u.id, accept: false }); refresh(); }),
    )) : ['Пока нет заявок']));

    $('#friendList').replaceChildren(...(me.friends.length ? me.friends.map((u) => el('div', { className: 'person' },
        avatarImg(u), el('b', { textContent: `${u.name} · ур. ${u.level} ${u.online ? '🟢' : '⚪'}` }),
        ...(u.room ? [button('Присоединиться', () => { showTab('call'); join(u.room); }, 'primary')] : []),
        button('Удалить', async () => { await api('friends/remove', { id: u.id }); refresh(); }, 'danger'),
    )) : ['Добавьте друга по коду']));
}

// ---------- профиль ----------
let newAvatar = '';
function fillProfile() {
    $('#profileForm').name.value = me.name;
    $('#profileForm').about.value = me.about;
}
$('#avatarFile').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
        const img = await createImageBitmap(file);
        const canvas = el('canvas', { width: 128, height: 128 });
        const side = Math.min(img.width, img.height);
        canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 128, 128);
        newAvatar = canvas.toDataURL('image/jpeg', 0.85);
        $('#avatar').src = newAvatar;
    } catch { toast('Не удалось открыть картинку'); }
};
$('#profileForm').onsubmit = async (e) => {
    e.preventDefault();
    await api('profile', { ...Object.fromEntries(new FormData(e.target)), avatar: newAvatar });
    toast('Сохранено');
    refresh();
};
$('#passwordForm').onsubmit = async (e) => {
    e.preventDefault();
    await api('password', Object.fromEntries(new FormData(e.target)));
    e.target.reset();
    toast('Пароль изменён');
};
$('#deleteForm').onsubmit = async (e) => {
    e.preventDefault();
    if (!confirm('Удалить аккаунт навсегда?')) return;
    await api('delete', Object.fromEntries(new FormData(e.target)));
    location.reload();
};
$('#addForm').onsubmit = async (e) => {
    e.preventDefault();
    await api('friends/add', { code: $('#friendCode').value });
    e.target.reset();
    toast('Заявка отправлена');
};

// ---------- соединение с сервером ----------
const out = (msg) => (ws?.readyState === 1 ? ws.send(JSON.stringify(msg)) : toast('Нет связи с сервером'));

function connect() {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    let chain = Promise.resolve(); // сообщения обрабатываются по очереди
    ws.onmessage = (e) => { chain = chain.then(() => onMessage(JSON.parse(e.data))).catch(console.error); };
    ws.onclose = (e) => {
        reset();
        if (e.code === 4000) return toast('Вы открыли сайт в другой вкладке');
        setTimeout(connect, 2000);
    };
}

async function onMessage(m) {
    if (m.type === 'searching') {
        searching = true; mode = null; clearPeers(); controls('Ищем собеседника…');
    } else if (m.type === 'joined') {
        searching = false; mode = m.mode; clearPeers(); $('#messages').replaceChildren();
        for (const user of m.peers) addPeer(user);
        controls(m.mode === 'random' ? 'Собеседник найден' : `Комната ${m.room}. Друзья могут войти по этому коду`);
        for (const user of m.peers) await offer(user.id);
    } else if (m.type === 'peer-joined') {
        addPeer(m.user);
    } else if (m.type === 'peer-left') {
        removePeer(m.id);
    } else if (m.type === 'partner-gone') {
        mode = null; clearPeers(); find(); // как в рулетке: ищем следующего
    } else if (m.type === 'signal') {
        await onSignal(m.from, m.data);
    } else if (m.type === 'chat') {
        $('#messages').append(el('p', {}, el('b', { textContent: m.name + ': ' }), m.text));
        $('#messages').scrollTop = $('#messages').scrollHeight;
    } else if (m.type === 'game') {
        game = m.game; drawGame();
    } else if (m.type === 'xp') {
        toast(m.gained ? `+${m.gained} XP` : 'Дневной лимит XP за игры достигнут'); refresh();
    } else if (m.type === 'refresh') {
        refresh();
    } else if (m.type === 'reported') {
        reset();
    } else if (m.type === 'error' || m.type === 'info') {
        toast(m.text);
    }
}

// ---------- камера и WebRTC ----------
async function media() {
    if (stream) return;
    try {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
        $('#me').srcObject = stream;
    } catch { toast('Камера или микрофон недоступны. Работает только чат'); }
}

function addPeer(user) {
    const video = el('video', { autoplay: true, playsInline: true });
    const tile = el('div', { className: 'tile' }, video, el('span', { textContent: `${user.name} · ур. ${user.level}` }));
    $('#videos').append(tile);
    // Для связи между разными сетями добавьте сюда свой TURN-сервер
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    const remote = new MediaStream();
    video.srcObject = remote;
    pc.ontrack = (e) => remote.addTrack(e.track);
    pc.onicecandidate = (e) => e.candidate && out({ type: 'signal', to: user.id, data: { candidate: e.candidate } });
    stream?.getTracks().forEach((t) => pc.addTrack(t, stream));
    peers.set(user.id, { user, pc, tile, candidates: [] });
    drawPeople();
}

async function offer(id) {
    const { pc } = peers.get(id);
    if (!stream) { pc.addTransceiver('audio', { direction: 'recvonly' }); pc.addTransceiver('video', { direction: 'recvonly' }); }
    await pc.setLocalDescription(await pc.createOffer());
    out({ type: 'signal', to: id, data: { sdp: pc.localDescription } });
}

async function onSignal(from, data) {
    const peer = peers.get(from);
    if (!peer) return;
    if (data.candidate) {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(data.candidate);
        else peer.candidates.push(data.candidate);
        return;
    }
    await peer.pc.setRemoteDescription(data.sdp);
    for (const c of peer.candidates.splice(0)) await peer.pc.addIceCandidate(c);
    if (data.sdp.type === 'offer') {
        await peer.pc.setLocalDescription(await peer.pc.createAnswer());
        out({ type: 'signal', to: from, data: { sdp: peer.pc.localDescription } });
    }
}

function removePeer(id) {
    const peer = peers.get(id);
    if (!peer) return;
    peer.pc.close();
    peer.tile.remove();
    peers.delete(id);
    drawPeople();
}
function clearPeers() {
    [...peers.keys()].forEach(removePeer);
    game = null;
    drawGame();
}

// ---------- кнопки звонка ----------
function controls(status) {
    const active = searching || mode !== null;
    $('#status').textContent = status;
    $('#stop').hidden = !active;
    $('#next').hidden = !(mode === 'random' || searching);
    $('#create').hidden = $('#join').hidden = $('#roomInput').hidden = active;
    render();
}
function reset() {
    searching = false; mode = null; clearPeers(); $('#messages').replaceChildren();
    controls('Нажмите кнопку, чтобы начать');
}
async function find() { await media(); out({ type: 'find' }); }
async function join(room) { await media(); out({ type: 'join', room }); }

$('#find').onclick = find;
$('#next').onclick = () => { $('#messages').replaceChildren(); find(); };
$('#create').onclick = async () => { await media(); out({ type: 'create' }); };
$('#join').onclick = () => join($('#roomInput').value);
$('#stop').onclick = () => {
    out({ type: 'leave' });
    reset();
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    $('#me').srcObject = null;
};
function toggle(kind, id, label) {
    const track = stream?.getTracks().find((t) => t.kind === kind);
    if (!track) return;
    track.enabled = !track.enabled;
    $(id).textContent = `${label}: ${track.enabled ? 'вкл' : 'выкл'}`;
}
$('#mic').onclick = () => toggle('audio', '#mic', 'Микрофон');
$('#cam').onclick = () => toggle('video', '#cam', 'Камера');
$('#chatForm').onsubmit = (e) => {
    e.preventDefault();
    if (mode === null) return toast('Сначала начните звонок');
    out({ type: 'chat', text: $('#chatInput').value });
    e.target.reset();
};

function drawPeople() {
    $('#people').replaceChildren(...[...peers.values()].map(({ user }) => {
        const reason = el('select', {}, ...[['', 'Пожаловаться…'], ['abuse', 'Оскорбления'], ['sexual', 'Непристойное поведение'],
            ['underage', 'Кажется, младше 18'], ['spam', 'Спам']].map(([value, textContent]) => el('option', { value, textContent })));
        reason.onchange = () => reason.value && out({ type: 'report', to: user.id, reason: reason.value });
        return el('div', { className: 'person' }, avatarImg(user), el('b', { textContent: user.name }),
            button('♥ Лайк', () => out({ type: 'like', to: user.id })),
            button('Крестики-нолики', () => out({ type: 'game', action: 'start', kind: 'ttt', opponent: user.id })),
            button('Камень-ножницы', () => out({ type: 'game', action: 'start', kind: 'rps', opponent: user.id })),
            reason);
    }));
}

function drawGame() {
    const box = $('#game');
    box.hidden = !game;
    if (!game) return box.replaceChildren();
    const close = button('✕ Закрыть', () => { box.hidden = true; });
    const playing = game.players.includes(me.id);
    const move = (data) => out({ type: 'game', action: 'move', ...data });
    if (game.kind === 'ttt') {
        const board = el('div', { className: 'board' }, ...game.board.map((v, i) => {
            const b = button(v, () => move({ cell: i }));
            b.disabled = game.over || v !== '' || game.turn !== me.id;
            return b;
        }));
        const status = game.over ? game.result : game.turn === me.id ? 'Ваш ход' : 'Ход соперника';
        box.replaceChildren(el('p', { className: 'status', textContent: status }), board, close);
    } else {
        const choices = [['rock', '✊'], ['scissors', '✌️'], ['paper', '✋']].map(([choice, icon]) => {
            const b = button(icon, (e) => {
                move({ choice });
                e.target.parentNode.querySelectorAll('button').forEach((x) => { x.disabled = true; });
            });
            b.disabled = game.over || !playing;
            return b;
        });
        box.replaceChildren(el('p', { className: 'status', textContent: game.over ? game.result : 'Выберите жест' }), el('div', { className: 'row' }, ...choices), close);
    }
}

// ---------- быстрый счёт ----------
let quizTimer;
$('#quizStart').onclick = async () => {
    const data = await api('quiz/start', {});
    let left = data.seconds;
    $('#quizStart').hidden = true;
    $('#quizForm').hidden = false;
    $('#quizQuestion').textContent = data.question;
    $('#quizAnswer').value = '';
    $('#quizAnswer').focus();
    clearInterval(quizTimer);
    $('#quizInfo').textContent = `Время: ${left} · Очки: 0`;
    let score = 0;
    $('#quizForm').dataset.score = score;
    quizTimer = setInterval(async () => {
        left--;
        $('#quizInfo').textContent = `Время: ${left} · Очки: ${$('#quizForm').dataset.score}`;
        if (left > -1) return;
        clearInterval(quizTimer);
        finishQuiz(await api('quiz/answer', {}));
    }, 1000);
};
function finishQuiz(r) {
    clearInterval(quizTimer);
    $('#quizForm').hidden = true;
    $('#quizStart').hidden = false;
    $('#quizQuestion').textContent = '';
    $('#quizInfo').textContent = `Итог: ${r.score} очков, +${r.gained} XP${r.record ? ' · Новый рекорд!' : ''}`;
    refresh();
}
$('#quizForm').onsubmit = async (e) => {
    e.preventDefault();
    const r = await api('quiz/answer', { answer: $('#quizAnswer').value });
    if (r.done) return finishQuiz(r);
    $('#quizForm').dataset.score = r.score;
    $('#quizQuestion').textContent = r.question;
    $('#quizAnswer').value = '';
};

start();
