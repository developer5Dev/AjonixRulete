// Новый пароль: node reset.js ЛОГИН НОВЫЙ_ПАРОЛЬ
const crypto = require('crypto');
const store = require('./lib/store');

const [login, password] = process.argv.slice(2);
const db = store.load();
const user = Object.values(db.users).find((u) => u.login === String(login).toLowerCase());

if (!user) console.log('Такого логина нет');
else if (!password || password.length < 8) console.log('Пароль: минимум 8 символов');
else {
    user.password = crypto.scryptSync(password, user.salt, 64).toString('hex');
    store.save(db);
    console.log('Пароль изменён');
}