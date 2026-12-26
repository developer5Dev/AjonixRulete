const express = require('express');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { WebSocketServer } = require('ws');
const store = require('./lib/store');
const R = require('./lib/rules');

const PORT = process.env.PORT || 3000;
const app = express();
app.use(express.json({ limit: '200kb' }));
app.use(express.static(path.join(__dirname, 'public')));

// ---------- помощники ----------
const uid = (n = 8) => crypto.randomBytes(n).toString('hex');
const hash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function cookieToken(req) {
    const m = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie || '');
    return m ? m[1] : null;
}

function userByRequest(db, req) {
    const token = cookieToken(req);
    const s = token && db.sessions[sha(token)];
    return s && s.expires > Date.now() ? db.users[s.userId] : null;
}

function startSession(db, res, userId) {
    const token = uid(32);
    db.sessions[sha(token)] = { userId, expires: Date.now() + 30 * 864e5 };
    res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000`);
}

const publicUser = (u) => ({
    id: u.id, name: u.name, avatar: u.avatar, level: R.levelInfo(u.xp).level,
});

const privateUser = (db, u) => ({
    ...publicUser(u),
    login: u.login,
    about: u.about,
    code: u.code,
    xp: u.xp,
    progress: R.levelInfo(u.xp),
    adult: R.isAdult(u),
    ageVerified: u.ageVerified,
    banned: u.banned,
    canRandom: R.canRandom(u),
    records: u.records,
    friends: u.friends.map((id) => db.users[id]).filter(Boolean)
        .filter((f) => R.sameGroup(u, f))
        .map((f) => ({ ...publicUser(f), online: online.has(f.id), room: hostedRoom(f.id) })),
    requests: u.requests.map((id) => db.users[id]).filter(Boolean)
        .filter((f) => R.sameGroup(u, f)).map(publicUser),
});

// Обёртка: загрузить базу, проверить вход, выполнить, сохранить
function api(handler, { auth = true } = {}) {
    return (req, res) => {
        try {
            const db = store.load();
            const user = userByRequest(db, req);
            if (auth && !user) return res.status(401).json({ error: 'Сначала войдите' });
            const result = handler({ db, user, body: req.body || {}, req, res });
            if (req.method !== 'GET') store.save(db);
            res.json(result || { ok: true });
        } catch (e) {
            if (!e.userError) console.error(e);
            res.status(e.userError ? 400 : 500).json({ error: e.userError ? e.message : 'Ошибка сервера' });
        }
    };
}
function fail(message) {
    const e = new Error(message);
    e.userError = true;
    throw e;
}

// ---------- регистрация и вход ----------
app.post('/api/register', api(({ db, body, res }) => {
    const login = String(body.login || '').trim().toLowerCase();
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    const birthdate = String(body.birthdate || '');
    if (!/^[a-z0-9_]{3,20}$/.test(login)) fail('Логин: 3-20 латинских букв, цифр или _');
    if (name.length < 2 || name.length > 20) fail('Имя: 2-20 символов');
    if (password.length < 8) fail('Пароль: минимум 8 символов');
    const d = new Date(birthdate + 'T00:00:00Z');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(birthdate) || isNaN(d) || d.toISOString().slice(0, 10) !== birthdate
        || d > new Date() || R.ageOf(birthdate) > 110) fail('Проверьте дату рождения');
    if (Object.values(db.users).some((u) => u.login === login)) fail('Этот логин занят');

    const salt = uid(16);
    const user = {
        id: uid(), login, name, birthdate, salt, password: hash(password, salt),
        code: uid(4).toUpperCase(), about: '', avatar: '', xp: 0, ageVerified: false, banned: false,
        friends: [], requests: [], blocked: [], likesGiven: {}, records: {}, gameDay: '', gameXpToday: 0,
    };
    db.users[user.id] = user;
    startSession(db, res, user.id);
}, { auth: false }));

const attempts = new Map(); // защита от подбора пароля
app.post('/api/login', api(({ db, body, req, res }) => {
    const login = String(body.login || '').trim().toLowerCase();
    const key = req.ip + ':' + login;
    const a = attempts.get(key) || { n: 0, until: 0 };
    if (a.until > Date.now()) fail('Слишком много попыток. Подождите 5 минут');
    const user = Object.values(db.users).find((u) => u.login === login);
    if (!user || hash(String(body.password || ''), user.salt) !== user.password) {
        a.n++;
        if (a.n >= 5) { a.n = 0; a.until = Date.now() + 3e5; }
        attempts.set(key, a);
        fail('Неверный логин или пароль');
    }
    attempts.delete(key);
    startSession(db, res, user.id);
}, { auth: false }));

app.post('/api/logout', api(({ db, user, req, res }) => {
    delete db.sessions[sha(cookieToken(req))];
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    online.get(user.id)?.close();
}));

app.get('/api/me', api(({ db, user }) => privateUser(db, user)));

// ---------- профиль ----------
app.post('/api/profile', api(({ user, body }) => {
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 20) fail('Имя: 2-20 символов');
    user.name = name;
    user.about = String(body.about || '').slice(0, 200);
    if (body.avatar) {
        const avatar = String(body.avatar);
        if (avatar.length > 100000 || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(avatar)) {
            fail('Картинка не подходит');
        }
        user.avatar = avatar;
    }
}));

app.post('/api/password', api(({ user, body }) => {
    if (hash(String(body.oldPassword || ''), user.salt) !== user.password) fail('Старый пароль неверный');
    if (String(body.newPassword || '').length < 8) fail('Пароль: минимум 8 символов');
    user.password = hash(String(body.newPassword), user.salt);
}));

app.post('/api/delete', api(({ db, user, body, res }) => {
    if (hash(String(body.password || ''), user.salt) !== user.password) fail('Пароль неверный');
    delete db.users[user.id];
    for (const [k, s] of Object.entries(db.sessions)) if (s.userId === user.id) delete db.sessions[k];
    for (const u of Object.values(db.users)) {
        u.friends = u.friends.filter((id) => id !== user.id);
        u.requests = u.requests.filter((id) => id !== user.id);
    }
    res.setHeader('Set-Cookie', 'sid=; Path=/; Max-Age=0');
    online.get(user.id)?.close();
}));

// ---------- друзья ----------
app.post('/api/friends/add', api(({ db, user, body }) => {
    const code = String(body.code || '').trim().toUpperCase();
    const other = Object.values(db.users).find((u) => u.code === code);
    if (!other || other.id === user.id || !R.sameGroup(user, other) || other.blocked.includes(user.id)) {
        fail('Такой код не подходит');
    }
    if (user.friends.includes(other.id)) fail('Вы уже друзья');
    if (!other.requests.includes(user.id)) other.requests.push(user.id);
    notify(other.id, { type: 'refresh' });
}));

app.post('/api/friends/answer', api(({ db, user, body }) => {
    const other = db.users[body.id];
    if (!other || !user.requests.includes(other.id)) fail('Заявка не найдена');
    user.requests = user.requests.filter((id) => id !== other.id);
    if (body.accept && R.sameGroup(user, other)) {
        user.friends.push(other.id);
        other.friends.push(user.id);
        other.requests = other.requests.filter((id) => id !== user.id);
    }
    notify(other.id, { type: 'refresh' });
}));

app.post('/api/friends/remove', api(({ db, user, body }) => {
    const other = db.users[body.id];
    user.friends = user.friends.filter((id) => id !== body.id);
    if (other) other.friends = other.friends.filter((id) => id !== user.id);
}));

// ---------- мини-игра «Быстрый счёт» (ответы проверяет сервер) ----------
const quizzes = new Map();
function question(quiz) {
    const a = crypto.randomInt(2, 30);
    const b = crypto.randomInt(2, 30);
    const plus = crypto.randomInt(2) === 0;
    quiz.answer = plus ? a + b : a - b;
    return `${a} ${plus ? '+' : '−'} ${b}`;
}

app.post('/api/quiz/start', api(({ user }) => {
    const quiz = { score: 0, ends: Date.now() + 30000 };
    quizzes.set(user.id, quiz);
    return { question: question(quiz), seconds: 30, score: 0 };
}));

app.post('/api/quiz/answer', api(({ user, body }) => {
    const quiz = quizzes.get(user.id);
    if (!quiz) fail('Начните игру заново');
    if (Date.now() < quiz.ends) {
        quiz.score += Number(body.answer) === quiz.answer ? 1 : -1;
        quiz.score = Math.max(0, quiz.score);
        return { question: question(quiz), score: quiz.score };
    }
    quizzes.delete(user.id);
    // 3+ правильных = 1 XP, 6+ = 2, 9+ = 3, 12+ = 4, 15+ = 5
    const gained = R.addGameXp(user, Math.min(5, Math.floor(quiz.score / 3)));
    const record = quiz.score > (user.records.quiz || 0);
    if (record) user.records.quiz = quiz.score;
    return { done: true, score: quiz.score, gained, record };
}));

// ---------- звонки, рулетка, чат (WebSocket) ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const online = new Map();  // userId -> socket
const rooms = new Map();   // roomId -> { id, type, host, members:Set, game }
const queue = new Set();   // кто ищет собеседника
const recent = new Map();  // пара -> когда расстались
const MAX_ROOM = 4;

const send = (ws, msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
const notify = (userId, msg) => send(online.get(userId), msg);
const toRoom = (room, msg, except) => room.members.forEach((id) => id !== except && notify(id, msg));
const hostedRoom = (userId) =>
    [...rooms.values()].find((r) => r.type === 'friends' && r.host === userId)?.id || null;

server.on('upgrade', (req, socket, head) => {
    let user = null;
    try {
        const sameOrigin = new URL(req.headers.origin).host === req.headers.host;
        if (sameOrigin && req.url === '/ws') user = userByRequest(store.load(), req);
    } catch { /* неверный запрос */ }
    if (!user) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => connect(ws, user.id));
});

function leave(userId) {
    queue.delete(userId);
    const ws = online.get(userId);
    const room = ws && rooms.get(ws.roomId);
    if (!room) return;
    ws.roomId = null;
    room.members.delete(userId);
    if (room.game?.players.includes(userId)) {
        room.game = null;
        toRoom(room, { type: 'game', game: null });
    }
    toRoom(room, { type: 'peer-left', id: userId });
    if (room.type === 'random') {
        for (const other of room.members) recent.set([userId, other].sort().join(), Date.now());
        for (const other of [...room.members]) {
            room.members.delete(other);
            online.get(other).roomId = null;
            notify(other, { type: 'partner-gone' });
        }
    }
    if (!room.members.size) rooms.delete(room.id);
}

function enter(db, room, userId) {
    const ws = online.get(userId);
    const peers = [...room.members].map((id) => publicUser(db.users[id]));
    room.members.add(userId);
    ws.roomId = room.id;
    send(ws, { type: 'joined', room: room.id, mode: room.type, peers });
    toRoom(room, { type: 'peer-joined', user: publicUser(db.users[userId]) }, userId);
}

function match() {
    const db = store.load();
    const waiting = [...queue].filter((id) => db.users[id] && R.canRandom(db.users[id]));
    for (let i = 0; i < waiting.length; i++) {
        const a = db.users[waiting[i]];
        if (!queue.has(a.id)) continue;
        const b = waiting.slice(i + 1).map((id) => db.users[id]).find((u) =>
            queue.has(u.id) && !a.blocked.includes(u.id) && !u.blocked.includes(a.id)
            && Date.now() - (recent.get([a.id, u.id].sort().join()) || 0) > 5000);
        if (!b) continue;
        queue.delete(a.id);
        queue.delete(b.id);
        const room = { id: uid(4), type: 'random', host: a.id, members: new Set(), game: null };
        rooms.set(room.id, room);
        enter(db, room, a.id);
        enter(db, room, b.id);
    }
}
setInterval(match, 1000).unref();

// ---------- игры внутри звонка ----------
const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
const BEATS = { rock: 'scissors', scissors: 'paper', paper: 'rock' };

function gameView(game) {
    if (!game) return null;
    const { choices, ...view } = game; // выбор соперника не показываем
    return view;
}

function reward(db, winnerIds, amount) {
    for (const id of winnerIds) {
        const gained = R.addGameXp(db.users[id], amount);
        notify(id, { type: 'xp', gained });
    }
    store.save(db);
}

function playGame(userId, room, msg) {
    if (msg.action === 'start') {
        const players = [userId, msg.opponent];
        if (msg.opponent === userId || !room.members.has(msg.opponent)) return;
        if (!['ttt', 'rps'].includes(msg.kind) || (room.game && !room.game.over)) return;
        room.game = { kind: msg.kind, players, board: Array(9).fill(''), turn: userId, choices: {}, over: false, result: '' };
    } else {
        const game = room.game;
        if (!game || game.over || !game.players.includes(userId)) return;
        const db = store.load();
        const [a, b] = game.players;
        if (game.kind === 'ttt') {
            const i = msg.cell;
            if (game.turn !== userId || !Number.isInteger(i) || game.board[i] !== '') return;
            const mark = userId === a ? 'X' : 'O';
            game.board[i] = mark;
            game.turn = userId === a ? b : a;
            if (LINES.some((l) => l.every((c) => game.board[c] === mark))) {
                game.over = true;
                game.result = `Победил(а) ${db.users[userId].name} (+5 XP)`;
                reward(db, [userId], 5);
            } else if (game.board.every(Boolean)) {
                game.over = true;
                game.result = 'Ничья (+2 XP обоим)';
                reward(db, game.players, 2);
            }
        } else {
            if (!Object.hasOwn(BEATS, msg.choice) || game.choices[userId]) return;
            game.choices[userId] = msg.choice;
            if (game.choices[a] && game.choices[b]) {
                game.over = true;
                if (game.choices[a] === game.choices[b]) {
                    game.result = 'Ничья (+1 XP обоим)';
                    reward(db, game.players, 1);
                } else {
                    const winner = BEATS[game.choices[a]] === game.choices[b] ? a : b;
                    game.result = `Победил(а) ${db.users[winner].name} (+2 XP)`;
                    reward(db, [winner], 2);
                }
            }
        }
    }
    toRoom(room, { type: 'game', game: gameView(room.game) });
}

// ---------- сообщения от клиента ----------
function handle(ws, userId, msg) {
    const db = store.load();
    const user = db.users[userId];
    if (!user) return ws.close();
    const room = rooms.get(ws.roomId);
    const error = (text) => send(ws, { type: 'error', text });

    switch (msg.type) {
        case 'find': // рулетка
            if (!R.canRandom(user)) return error('Рулетка доступна только взрослым с проверенным возрастом');
            leave(userId);
            queue.add(userId);
            send(ws, { type: 'searching' });
            return match();

        case 'create': { // комната для друзей
            leave(userId);
            const fresh = { id: uid(4).toUpperCase(), type: 'friends', host: userId, members: new Set(), game: null };
            rooms.set(fresh.id, fresh);
            return enter(db, fresh, userId);
        }

        case 'join': {
            const target = rooms.get(String(msg.room || '').trim().toUpperCase());
            const host = target && db.users[target.host];
            // Войти можно, только если вы друг создателя и подходите всем по возрасту
            const allowed = target?.type === 'friends' && host && user.friends.includes(host.id)
                && [...target.members].every((id) => R.sameGroup(user, db.users[id])
                    && !db.users[id].blocked.includes(userId) && !user.blocked.includes(id));
            if (!allowed) return error('Комната не найдена. Войти можно только к другу');
            if (target.members.has(userId)) return;
            if (target.members.size >= MAX_ROOM) return error('Комната заполнена');
            leave(userId);
            return enter(db, target, userId);
        }

        case 'leave':
            return leave(userId);
    }

    if (!room) return;

    switch (msg.type) {
        case 'signal': // настройка видеосвязи WebRTC
            if (room.members.has(msg.to)) notify(msg.to, { type: 'signal', from: userId, data: msg.data });
            return;

        case 'chat': {
            const text = String(msg.text || '').trim().slice(0, 500);
            if (text) toRoom(room, { type: 'chat', from: userId, name: user.name, text });
            return;
        }

        case 'like': {
            const other = room.members.has(msg.to) && msg.to !== userId && db.users[msg.to];
            if (!other) return;
            if (user.likesGiven[other.id] === R.today()) return error('Сегодня вы уже лайкнули этого человека');
            user.likesGiven[other.id] = R.today();
            other.xp += 1;
            store.save(db);
            notify(other.id, { type: 'xp', gained: 1 });
            return send(ws, { type: 'info', text: 'Лайк отправлен' });
        }

        case 'report': {
            const other = room.members.has(msg.to) && msg.to !== userId && db.users[msg.to];
            if (!other || !['abuse', 'sexual', 'underage', 'spam'].includes(msg.reason)) return;
            db.reports.push({ from: userId, to: other.id, reason: msg.reason, date: new Date().toISOString() });
            user.blocked.push(other.id);
            user.friends = user.friends.filter((id) => id !== other.id);
            other.friends = other.friends.filter((id) => id !== userId);
            // Подозрение в возрасте: сразу закрываем рулетку до новой проверки
            if (msg.reason === 'underage') other.ageVerified = false;
            // Жалобы от 3 разных людей: бан в рулетке
            if (new Set(db.reports.filter((r) => r.to === other.id).map((r) => r.from)).size >= 3) other.banned = true;
            store.save(db);
            send(ws, { type: 'info', text: 'Жалоба отправлена, человек заблокирован' });
            send(ws, { type: 'reported' });
            leave(userId);
            if (!R.canRandom(other) && rooms.get(online.get(other.id)?.roomId)?.type === 'random') leave(other.id);
            return;
        }

        case 'game':
            return playGame(userId, room, msg);
    }
}

function connect(ws, userId) {
    const old = online.get(userId);
    if (old) { leave(userId); old.close(4000); }
    online.set(userId, ws);
    ws.on('message', (raw) => {
        if (online.get(userId) !== ws) return;
        try { handle(ws, userId, JSON.parse(raw)); } catch (e) { console.error(e.message); }
    });
    ws.on('close', () => {
        if (online.get(userId) !== ws) return;
        leave(userId);
        online.delete(userId);
    });
    ws.on('error', () => ws.close());
}

// VERIFIED_LOGINS=login1,login2 : взрослые, чей возраст ты лично проверил
function applyVerified() {
    const logins = (process.env.VERIFIED_LOGINS || '').toLowerCase().split(',').map((x) => x.trim());
    const db = store.load();
    let changed = false;
    for (const u of Object.values(db.users)) {
        // Один раз на аккаунт, чтобы перезапуск не отменял жалобы
        if (logins.includes(u.login) && R.isAdult(u) && !u.verifiedByList) {
            u.ageVerified = u.verifiedByList = true;
            changed = true;
        }
    }
    if (changed) store.save(db);
}

store.init().then(() => {
    applyVerified();
    server.listen(PORT, () => console.log(`AjonixRulete: http://localhost:${PORT}`));
}).catch((e) => {
    console.error('Не удалось подключиться к базе:', e.message);
    process.exit(1);
});
