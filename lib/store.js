// Хранение данных.
// На своём компьютере: файл data/db.json.
// В интернете: база Postgres (если задана переменная DATABASE_URL).
const fs = require('fs');
const path = require('path');

const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'db.json');
const URL = process.env.DATABASE_URL;
const empty = () => ({ users: {}, sessions: {}, reports: [] });

let pool = null;
let memory = empty();
let dirty = false;
let writing = null;

async function init() {
    if (!URL) return;
    const { Pool } = require('pg');
    pool = new Pool({ connectionString: URL });
    pool.on('error', (e) => console.error('База:', e.message));
    await pool.query('CREATE TABLE IF NOT EXISTS app_data (id int PRIMARY KEY, data jsonb NOT NULL)');
    const { rows } = await pool.query('SELECT data FROM app_data WHERE id = 1');
    if (rows.length) memory = { ...empty(), ...rows[0].data };
}

function load() {
    if (pool) return memory;
    if (!fs.existsSync(FILE)) return empty();
    return { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
}

// Записывает в базу по очереди, всегда самое новое состояние
function flush() {
    if (writing) return writing;
    writing = (async () => {
        while (dirty) {
            dirty = false;
            try {
                await pool.query(
                    'INSERT INTO app_data (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = $1',
                    [JSON.stringify(memory)],
                );
            } catch (e) {
                console.error('Не удалось сохранить:', e.message);
                dirty = true;
                setTimeout(flush, 5000);
                break;
            }
        }
        writing = null;
    })();
    return writing;
}

function save(db) {
    if (pool) {
        memory = db;
        dirty = true;
        flush();
        return;
    }
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(db, null, 2));
    fs.renameSync(FILE + '.tmp', FILE);
}

// Перед выключением сервера дописываем данные
process.once('SIGTERM', async () => {
    if (pool) await flush();
    process.exit(0);
});

module.exports = { init, load, save };
