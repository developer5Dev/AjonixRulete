// Команды администратора:
//   npm run admin -- list           все пользователи
//   npm run admin -- verify ЛОГИН   подтвердить, что человеку есть 18 (только после проверки!)
//   npm run admin -- unverify ЛОГИН
//   npm run admin -- ban ЛОГИН / unban ЛОГИН
//   npm run admin -- reports        жалобы
const store = require('./lib/store');
const R = require('./lib/rules');

const [command, login] = process.argv.slice(2);
const db = store.load();
const users = Object.values(db.users);
const name = (id) => db.users[id]?.login || 'удалён';

if (command === 'list') {
    console.table(users.map((u) => ({ login: u.login, age: R.ageOf(u.birthdate), verified: u.ageVerified, banned: u.banned, xp: u.xp })));
} else if (command === 'reports') {
    console.table(db.reports.map((r) => ({ from: name(r.from), to: name(r.to), reason: r.reason, date: r.date })));
} else {
    const user = users.find((u) => u.login === String(login).toLowerCase());
    const actions = {
        verify: () => {
            if (!R.isAdult(user)) { console.log('Отказ: по дате рождения нет 18 лет'); return false; }
            user.ageVerified = true; return true;
        },
        unverify: () => { user.ageVerified = false; return true; },
        ban: () => { user.banned = true; return true; },
        unban: () => { user.banned = false; return true; },
    };
    if (!user || !Object.hasOwn(actions, command)) console.log('Команды: list, reports, verify, unverify, ban, unban (+ логин)');
    else if (actions[command]()) { store.save(db); console.log('Готово'); }
}
