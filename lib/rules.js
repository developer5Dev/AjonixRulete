// Правила сайта: возраст, уровни, XP
const ADULT_AGE = 18;
const DAILY_GAME_XP = 50; // максимум XP за игры в день

function ageOf(birthdate, now = new Date()) {
    const b = new Date(birthdate + 'T00:00:00Z');
    let age = now.getUTCFullYear() - b.getUTCFullYear();
    const m = now.getUTCMonth() - b.getUTCMonth();
    if (m < 0 || (m === 0 && now.getUTCDate() < b.getUTCDate())) age--;
    return age;
}

const isAdult = (user) => ageOf(user.birthdate) >= ADULT_AGE;

// Рулетка: только 18+, возраст проверен, нет бана
const canRandom = (user) => isAdult(user) && user.ageVerified === true && !user.banned;

// Дружить и созваниваться можно только внутри своей возрастной группы
const sameGroup = (a, b) => isAdult(a) === isAdult(b);

// Уровень 1 -> нужно 10 XP, уровень 2 -> 20 XP, уровень 3 -> 30 XP ...
function levelInfo(xp) {
    let level = 1;
    let rest = xp;
    while (rest >= level * 10) {
        rest -= level * 10;
        level++;
    }
    return { level, current: rest, need: level * 10 };
}

const today = () => new Date().toISOString().slice(0, 10);

function addGameXp(user, amount) {
    if (user.gameDay !== today()) {
        user.gameDay = today();
        user.gameXpToday = 0;
    }
    const given = Math.max(0, Math.min(amount, DAILY_GAME_XP - user.gameXpToday));
    user.gameXpToday += given;
    user.xp += given;
    return given;
}

module.exports = { ageOf, isAdult, canRandom, sameGroup, levelInfo, addGameXp, today };
