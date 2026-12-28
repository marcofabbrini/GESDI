// Test end-to-end dell'API. Richiede un server PHP + DB di prova già avviati e seedati.
// Uso: GD_TEST_URL=http://127.0.0.1:8099/index.php node tests/api.test.mjs
import assert from 'node:assert/strict';

const URL_BASE = process.env.GD_TEST_URL || 'http://127.0.0.1:8099/index.php';
let passed = 0;
const results = [];

class Client {
    constructor() { this.cookie = ''; }
    async call(action, body = {}, { headers = {}, raw = false } = {}) {
        const res = await fetch(`${URL_BASE}?action=${action}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers },
            body: JSON.stringify(body),
        });
        const set = res.headers.getSetCookie?.() ?? [];
        for (const c of set) {
            const kv = c.split(';')[0];
            if (kv.endsWith('=')) this.cookie = ''; else this.cookie = kv;
        }
        const json = await res.json();
        return raw ? { status: res.status, json, res } : { status: res.status, ...json };
    }
    async login(username, password) { return this.call('auth.login', { username, password }); }
    async commit(writes, reads = []) { return this.call('commit', { reads, writes }); }
    async query(collection, extra = {}) { return (await this.call('getQuery', { collection, ...extra })).docs; }
}

async function test(name, fn) {
    try { await fn(); passed++; results.push(`  ok   ${name}`); }
    catch (e) { results.push(`  FAIL ${name}\n       ${e.message.split('\n').join('\n       ')}`); process.exitCode = 1; }
}

const set = (c, id, data, merge = false) => ({ op: 'set', c, id, data, merge });
const upd = (c, id, data) => ({ op: 'update', c, id, data });
const del = (c, id) => ({ op: 'delete', c, id });

// (nei test generici sui documenti si usano collezioni di prova libere: 'gentest_*')
// --- Autenticazione -----------------------------------------------------------
const anon = new Client();
await test('me senza sessione -> user null', async () => {
    const r = await anon.call('auth.me');
    assert.equal(r.status, 200); assert.equal(r.user, null);
});
await test('sync senza sessione -> 401', async () => {
    const r = await anon.call('sync', { subs: [] });
    assert.equal(r.status, 401);
});
await test('commit senza sessione -> 401', async () => {
    const r = await anon.commit([set('products', 'x', { a: 1 })]);
    assert.equal(r.status, 401);
});
await test('login con password errata -> 401', async () => {
    const r = await new Client().login('mario', 'sbagliata');
    assert.equal(r.status, 401);
});

const std = new Client();
await test('login utente standard (per username)', async () => {
    const r = await std.login('MARIO', 'mariopw');
    assert.equal(r.status, 200);
    assert.equal(r.user.id, 'u-std'); assert.equal(r.user.name, 'Mario Rossi');
    assert.equal('password' in r.user, false); assert.equal(r.user.hasPassword, true);
    assert.ok(r.user.lastSeen);
});
await test('me dopo il login restituisce l\'utente', async () => {
    const r = await std.call('auth.me'); assert.equal(r.user.id, 'u-std');
});
const mgr = new Client();
await test('login per nome (senza username) con password', async () => {
    const r = await mgr.login('marco manager', 'mgrpw'); assert.equal(r.status, 200); assert.equal(r.user.id, 'u-mgr');
});
await test('accesso libero consentito a utente standard senza password', async () => {
    const r = await new Client().login('Libero Accesso', ''); assert.equal(r.status, 200); assert.equal(r.user.hasPassword, false);
});
await test('omonimi: con password si entra nell\'account giusto, non in quello senza password', async () => {
    const r = await new Client().login('Pippo Omonimo', 'pippopw'); assert.equal(r.status, 200); assert.equal(r.user.id, 'u-zzz-omonimo');
});
await test('omonimi: password errata non entra nell\'account senza password', async () => {
    const r = await new Client().login('Pippo Omonimo', 'sbagliata'); assert.equal(r.status, 401);
});
await test('accesso libero NEGATO a manager senza password', async () => {
    const r = await new Client().login('Manager Senza Password', ''); assert.equal(r.status, 401);
});
await test('password in chiaro importata: login ok e poi convertita in hash', async () => {
    const c = new Client();
    const r = await c.login('vecchio', 'plainpw'); assert.equal(r.status, 200);
    const r2 = await new Client().login('vecchio', 'plainpw'); assert.equal(r2.status, 200);
    const r3 = await new Client().login('vecchio', 'altra'); assert.equal(r3.status, 401);
});
const admin = new Client(), sup = new Client();
await admin.login('anna', 'annapw'); await sup.login('admin', 'superpw');

// --- Scritture ----------------------------------------------------------------
await test('set / update / lettura documento', async () => {
    let r = await std.commit([set('gentest_p', 'p1', { name: 'Caffè', price: 1.2, stock: 10, tags: ['a'], empty: {}, list: [], note: 'è così ☕' })]);
    assert.equal(r.status, 200);
    r = await std.call('getDoc', { c: 'gentest_p', id: 'p1' });
    assert.equal(r.exists, true); assert.equal(r.version, 1);
    assert.deepEqual(r.data, { name: 'Caffè', price: 1.2, stock: 10, tags: ['a'], empty: {}, list: [], note: 'è così ☕' });
    r = await std.commit([upd('gentest_p', 'p1', { price: 1.5 })]);
    r = await std.call('getDoc', { c: 'gentest_p', id: 'p1' });
    assert.equal(r.data.price, 1.5); assert.equal(r.version, 2); assert.equal(r.data.name, 'Caffè');
});
await test('oggetti vuoti {} e array vuoti [] restano distinti', async () => {
    const r = await std.call('getDoc', { c: 'gentest_p', id: 'p1' });
    assert.deepEqual(r.data.empty, {}); assert.deepEqual(r.data.list, []);
});
await test('update su documento inesistente -> 404', async () => {
    const r = await std.commit([upd('gentest_p', 'nope', { a: 1 })]); assert.equal(r.status, 404);
});
await test('increment (anche negativo) e campo mancante', async () => {
    await std.commit([upd('gentest_p', 'p1', { stock: { __op: 'increment', value: -3 } })]);
    await std.commit([upd('gentest_p', 'p1', { sold: { __op: 'increment', value: 2 } })]);
    const r = await std.call('getDoc', { c: 'gentest_p', id: 'p1' });
    assert.equal(r.data.stock, 7); assert.equal(r.data.sold, 2);
});
await test('arrayUnion / arrayRemove', async () => {
    await std.commit([set('reminders', 'r1', { completedDates: [] })]);
    await std.commit([upd('reminders', 'r1', { completedDates: { __op: 'arrayUnion', values: ['2026-10-01'] } })]);
    await std.commit([upd('reminders', 'r1', { completedDates: { __op: 'arrayUnion', values: ['2026-10-01', '2026-10-02'] } })]);
    let r = await std.call('getDoc', { c: 'reminders', id: 'r1' });
    assert.deepEqual(r.data.completedDates, ['2026-10-01', '2026-10-02']);
    await std.commit([upd('reminders', 'r1', { completedDates: { __op: 'arrayRemove', values: ['2026-10-01'] } })]);
    r = await std.call('getDoc', { c: 'reminders', id: 'r1' });
    assert.deepEqual(r.data.completedDates, ['2026-10-02']);
});
await test('set con merge: unisce anche gli oggetti annidati', async () => {
    await std.commit([set('gentest_s', 'general', { a: 1, nested: { x: 1, y: 2 } })]);
    await std.commit([set('gentest_s', 'general', { b: 2, nested: { y: 9, z: 3 } }, true)]);
    const r = await std.call('getDoc', { c: 'gentest_s', id: 'general' });
    assert.deepEqual(r.data, { a: 1, b: 2, nested: { x: 1, y: 9, z: 3 } });
});
await test('set con merge su documento nuovo lo crea', async () => {
    await std.commit([set('gentest_s', 'fresh', { k: 1 }, true)]);
    assert.equal((await std.call('getDoc', { c: 'gentest_s', id: 'fresh' })).data.k, 1);
});
await test('set senza merge sostituisce il documento', async () => {
    await std.commit([set('gentest_s', 'general', { only: true })]);
    assert.deepEqual((await std.call('getDoc', { c: 'gentest_s', id: 'general' })).data, { only: true });
});
await test('delete', async () => {
    await std.commit([del('gentest_s', 'fresh')]);
    assert.equal((await std.call('getDoc', { c: 'gentest_s', id: 'fresh' })).exists, false);
});
await test('batch atomico: se una scrittura fallisce non viene applicata nessuna', async () => {
    const before = (await std.call('getDoc', { c: 'gentest_p', id: 'p1' })).version;
    const r = await std.commit([upd('gentest_p', 'p1', { price: 99 }), upd('gentest_p', 'manca', { a: 1 })]);
    assert.equal(r.status, 404);
    const after = await std.call('getDoc', { c: 'gentest_p', id: 'p1' });
    assert.equal(after.version, before); assert.notEqual(after.data.price, 99);
});
await test('nomi collezione/id non validi -> 422', async () => {
    assert.equal((await std.commit([set('a/b', 'x', {})])).status, 422);
    assert.equal((await std.commit([set('gentest_p', 'a/b', {})])).status, 422);
    assert.equal((await std.commit([set('gentest_p', '', {})])).status, 422);
});

// --- Concorrenza (transazioni ottimistiche) ------------------------------------
await test('lettura con versione: commit ok se invariata, 409 se cambiata', async () => {
    await std.commit([set('demo_cfg', 'config', { jackpot: 10 })]);
    const d = await std.call('getDoc', { c: 'demo_cfg', id: 'config' });
    let r = await std.commit([upd('demo_cfg', 'config', { jackpot: 20 })], [{ c: 'demo_cfg', id: 'config', v: d.version }]);
    assert.equal(r.status, 200);
    r = await std.commit([upd('demo_cfg', 'config', { jackpot: 30 })], [{ c: 'demo_cfg', id: 'config', v: d.version }]);
    assert.equal(r.status, 409);
    assert.equal((await std.call('getDoc', { c: 'demo_cfg', id: 'config' })).data.jackpot, 20);
});
await test('lettura di documento inesistente (v=0): 409 se nel frattempo è stato creato', async () => {
    let r = await std.commit([set('x_new', 'a', { v: 1 })], [{ c: 'x_new', id: 'a', v: 0 }]);
    assert.equal(r.status, 200);
    r = await std.commit([set('x_new', 'a', { v: 2 })], [{ c: 'x_new', id: 'a', v: 0 }]);
    assert.equal(r.status, 409);
});
await test('incrementi concorrenti non si perdono (30 richieste parallele)', async () => {
    await std.commit([set('counters', 'c', { n: 0 })]);
    const rs = await Promise.all(Array.from({ length: 30 }, () => std.commit([upd('counters', 'c', { n: { __op: 'increment', value: 1 } })])));
    assert.ok(rs.every(r => r.status === 200), JSON.stringify(rs.filter(r => r.status !== 200)));
    assert.equal((await std.call('getDoc', { c: 'counters', id: 'c' })).data.n, 30);
});

// --- Interrogazioni --------------------------------------------------------------
await test('orderBy desc + limit + where; esclude i documenti senza il campo', async () => {
    await std.commit([
        set('gentest_o', 'o1', { timestamp: '2026-10-01T10:00:00Z', total: 5, who: 'a' }),
        set('gentest_o', 'o2', { timestamp: '2026-10-03T10:00:00Z', total: 7, who: 'b' }),
        set('gentest_o', 'o3', { timestamp: '2026-10-02T10:00:00Z', total: 9, who: 'a' }),
        set('gentest_o', 'o4', { total: 1, who: 'a' }),
    ]);
    let docs = await std.query('gentest_o', { orderBy: [['timestamp', 'desc']] });
    assert.deepEqual(docs.map(d => d.id), ['o2', 'o3', 'o1']);
    docs = await std.query('gentest_o', { orderBy: [['timestamp', 'desc']], limit: 2 });
    assert.deepEqual(docs.map(d => d.id), ['o2', 'o3']);
    docs = await std.query('gentest_o', { where: [['who', '==', 'a']], orderBy: [['timestamp', 'asc']] });
    assert.deepEqual(docs.map(d => d.id), ['o1', 'o3']);
    docs = await std.query('gentest_o', { where: [['total', '>=', 7]] });
    assert.deepEqual(docs.map(d => d.id).sort(), ['o2', 'o3']);
    docs = await std.query('gentest_o', { where: [['who', 'in', ['b', 'z']]] });
    assert.deepEqual(docs.map(d => d.id), ['o2']);
    docs = await std.query('gentest_o');
    assert.deepEqual(docs.map(d => d.id), ['o1', 'o2', 'o3', 'o4']);
});

// --- Sync (polling) -------------------------------------------------------------
await test('sync: invia i dati la prima volta, poi "unchanged" finché non cambia', async () => {
    const sub = { id: 1, kind: 'query', collection: 'gentest_o', where: [], orderBy: [['timestamp', 'desc']], limit: null, rev: null };
    let r = await std.call('sync', { subs: [sub] });
    const a = r.results[0];
    assert.equal(a.changed, true); assert.equal(a.docs.length, 3); assert.equal(typeof a.rev, 'number');
    r = await std.call('sync', { subs: [{ ...sub, rev: a.rev }] });
    assert.equal(r.results[0].changed, false);
    await std.commit([upd('gentest_o', 'o1', { total: 6 })]);
    r = await std.call('sync', { subs: [{ ...sub, rev: a.rev }] });
    assert.equal(r.results[0].changed, true); assert.ok(r.results[0].rev > a.rev);
    assert.equal(r.results[0].docs.find(d => d.id === 'o1').data.total, 6);
});
await test('sync: documento singolo, esistente e inesistente', async () => {
    const r = await std.call('sync', { subs: [
        { id: 'a', kind: 'doc', collection: 'demo_cfg', docId: 'config', rev: null },
        { id: 'b', kind: 'doc', collection: 'demo_cfg', docId: 'nonesiste', rev: null },
    ] });
    assert.equal(r.results[0].exists, true); assert.equal(r.results[0].data.jackpot, 20);
    assert.equal(r.results[1].exists, false);
});
await test('sync: collezione mai scritta -> lista vuota, poi unchanged', async () => {
    let r = await std.call('sync', { subs: [{ id: 1, kind: 'query', collection: 'mai_scritta', rev: null }] });
    assert.deepEqual(r.results[0].docs, []);
    r = await std.call('sync', { subs: [{ id: 1, kind: 'query', collection: 'mai_scritta', rev: r.results[0].rev }] });
    assert.equal(r.results[0].changed, false);
});

// --- Password mai esposte ------------------------------------------------------
await test('la lista staff non contiene mai password', async () => {
    const r = await std.call('sync', { subs: [{ id: 1, kind: 'query', collection: 'staff', rev: null }] });
    const docs = r.results[0].docs;
    assert.ok(docs.length >= 6);
    for (const d of docs) { assert.equal('password' in d.data, false); assert.equal(typeof d.data.hasPassword, 'boolean'); }
    const q = await std.query('staff');
    for (const d of q) assert.equal('password' in d.data, false);
    const one = await std.call('getDoc', { c: 'staff', id: 'u-super' });
    assert.equal('password' in one.data, false);
});

// --- Permessi -------------------------------------------------------------------
await test('utente standard può modificare il proprio profilo (anche password), non il ruolo', async () => {
    let r = await std.commit([upd('staff', 'u-std', { username: 'mario2', rcSubGroup: 2, role: 'standard', hasPassword: true })]);
    assert.equal(r.status, 200);
    r = await std.commit([upd('staff', 'u-std', { role: 'admin' })]);
    assert.equal(r.status, 403);
    r = await std.commit([upd('staff', 'u-std', { password: 'nuovapw' })]);
    assert.equal(r.status, 200);
    assert.equal((await new Client().login('mario2', 'mariopw')).status, 401);
    assert.equal((await new Client().login('mario2', 'nuovapw')).status, 200);
    const me = await std.call('auth.me'); assert.equal(me.user.hasPassword, true);
});
await test('aggiornare lo staff senza campo password non cancella la password', async () => {
    await std.commit([upd('staff', 'u-std', { icon: '🔥' })]);
    assert.equal((await new Client().login('mario2', 'nuovapw')).status, 200);
});
await test('set completo su staff esistente preserva la password', async () => {
    await mgr.commit([set('staff', 'u-std', { name: 'Mario Rossi', username: 'mario2', role: 'standard', shift: 'a' })]);
    assert.equal((await new Client().login('mario2', 'nuovapw')).status, 200);
});
await test('password vuota esplicita = rimozione (accesso libero per standard)', async () => {
    await std.commit([upd('staff', 'u-std', { password: '' })]);
    assert.equal((await new Client().login('mario2', '')).status, 200);
    // senza password chiunque entra col solo nome: la prima password la dà un admin del turno o il Super Admin
    assert.equal((await std.commit([upd('staff', 'u-std', { password: 'mariopw' })])).status, 403);
    const boss = new Client(); await boss.login('admin', 'superpw');
    assert.equal((await boss.commit([upd('staff', 'u-std', { password: 'mariopw' })])).status, 200);
});
await test('utente standard NON può modificare/eliminare/creare altri utenti', async () => {
    assert.equal((await std.commit([upd('staff', 'u-mgr', { icon: 'x' })])).status, 403);
    assert.equal((await std.commit([del('staff', 'u-mgr')])).status, 403);
    assert.equal((await std.commit([set('staff', 'nuovo', { name: 'Hacker', role: 'standard' })])).status, 403);
});
await test('utente standard NON può toccare admins e custom_roles', async () => {
    assert.equal((await std.commit([set('admins', 'a1', { email: 'x@y.z' })])).status, 403);
    assert.equal((await std.commit([set('custom_roles', 'r1', { label: 'X', level: 1 })])).status, 403);
});
await test('manager può creare standard ma non admin/super-admin', async () => {
    assert.equal((await mgr.commit([set('staff', 'n1', { name: 'Nuovo', role: 'standard', shift: 'c' })])).status, 200);
    assert.equal((await mgr.commit([set('staff', 'n2', { name: 'Boss', role: 'admin' })])).status, 403);
    assert.equal((await mgr.commit([set('staff', 'n3', { name: 'Boss', role: 'super-admin' })])).status, 403);
});
await test('manager NON può modificare né eliminare un super-admin', async () => {
    assert.equal((await mgr.commit([upd('staff', 'u-super', { icon: 'x' })])).status, 403);
    assert.equal((await mgr.commit([upd('staff', 'u-super', { password: 'rubata' })])).status, 403);
    assert.equal((await mgr.commit([del('staff', 'u-super')])).status, 403);
    assert.equal((await new Client().login('admin', 'rubata')).status, 401);
});
await test('manager NON può promuovere sé stesso o altri sopra il proprio livello', async () => {
    assert.equal((await mgr.commit([upd('staff', 'u-mgr', { role: 'super-admin' })])).status, 403);
    assert.equal((await mgr.commit([upd('staff', 'n1', { role: 'admin' })])).status, 403);
});
await test('admin può creare un manager, non un super-admin', async () => {
    assert.equal((await admin.commit([set('staff', 'n4', { name: 'M2', role: 'manager', shift: 'b' })])).status, 200);
    assert.equal((await admin.commit([set('staff', 'n5', { name: 'S2', role: 'super-admin' })])).status, 403);
    assert.equal((await admin.commit([set('admins', 'a1', { email: 'x@y.z' })])).status, 403);
});
await test('super-admin può gestire utenti, admins e ruoli personalizzati', async () => {
    assert.equal((await sup.commit([set('staff', 'n6', { name: 'S3', role: 'super-admin', password: 'xx' })])).status, 200);
    assert.equal((await sup.commit([set('admins', 'a1', { email: 'x@y.z' })])).status, 200);
    assert.equal((await sup.commit([set('custom_roles', 'cr1', { label: 'Cuoco', level: 2 })])).status, 200);
    assert.equal((await sup.commit([del('staff', 'n6')])).status, 200);
});
await test('ruolo personalizzato: il livello viene rispettato nei permessi', async () => {
    assert.equal((await admin.commit([set('custom_roles', 'cr2', { label: 'Troppo', level: 4 })])).status, 403);
    assert.equal((await admin.commit([set('staff', 'n7', { name: 'Cuoco', role: 'cr1', shift: 'b' })])).status, 200);
    assert.equal((await admin.commit([set('custom_roles', 'cr3', { label: 'Ok', level: 2 })])).status, 200);
});
await test('non puoi eliminare il tuo stesso utente', async () => {
    assert.equal((await admin.commit([del('staff', 'u-admin')])).status, 403);
});

// --- Sicurezza richieste ---------------------------------------------------------
await test('Content-Type non JSON -> 415', async () => {
    const res = await fetch(`${URL_BASE}?action=auth.me`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    assert.equal(res.status, 415);
});
await test('metodo GET -> 405', async () => {
    const res = await fetch(`${URL_BASE}?action=auth.me`); assert.equal(res.status, 405);
});
await test('Origin diversa dall\'host -> 403 (anti-CSRF)', async () => {
    const r = await std.call('auth.me', {}, { headers: { Origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
});
await test('Origin uguale all\'host -> ok', async () => {
    const u = new URL(URL_BASE);
    const r = await std.call('auth.me', {}, { headers: { Origin: `http://${u.host}` } });
    assert.equal(r.status, 200);
});
await test('azione sconosciuta -> 404; JSON malformato -> 400', async () => {
    assert.equal((await std.call('boh')).status, 404);
    const res = await fetch(`${URL_BASE}?action=auth.login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{rotto' });
    assert.equal(res.status, 400);
});
await test('analyze senza chiave configurata -> 503 (con sessione); senza sessione -> 401', async () => {
    assert.equal((await std.call('analyze', { prompt: 'ciao' })).status, 503);
    assert.equal((await new Client().call('analyze', { prompt: 'ciao' })).status, 401);
    assert.equal((await std.call('analyze', { prompt: '' })).status, 400);
});
await test('logout invalida la sessione', async () => {
    const c = new Client(); await c.login('Libero Accesso', '');
    const old = c.cookie;
    await c.call('auth.logout');
    const again = new Client(); again.cookie = old;
    const r = await again.call('auth.me'); assert.equal(r.user, null);
});
await test('cookie di sessione: HttpOnly e SameSite=Lax', async () => {
    const r = await new Client().call('auth.login', { username: 'Libero Accesso', password: '' }, { raw: true });
    const sc = r.res.headers.getSetCookie().join(';').toLowerCase();
    assert.ok(sc.includes('httponly')); assert.ok(sc.includes('samesite=lax'));
});
await test('limite tentativi: dopo 10 errori sullo stesso utente -> 429', async () => {
    const c = new Client(); let last;
    for (let i = 0; i < 11; i++) last = await c.login('bersaglio', 'x' + i);
    assert.equal(last.status, 429);
    // un login corretto di un altro utente (stesso IP) resta possibile
    assert.equal((await new Client().login('anna', 'annapw')).status, 200);
});

// --- Permessi per collezione (livelli) -----------------------------------------------
const adm = new Client();
await test('login admin', async () => { assert.equal((await adm.login('anna', 'annapw')).status, 200); });
const code = async (c, writes) => (await c.commit(writes)).status;

await test('standard: NON può scrivere impostazioni né creare prodotti', async () => {
    assert.equal(await code(std, [set('settings', 'general', { x: 1 })]), 403);
    assert.equal(await code(std, [set('products', 'pz', { name: 'X', price: 1, stock: 1 })]), 403);
});
await test('manager: può creare prodotti e impostazioni', async () => {
    assert.equal(await code(mgr, [set('products', 'pz', { name: 'Acqua', price: 1, stock: 10 })]), 200);
    assert.equal(await code(mgr, [set('settings', 'general', { waterQuotaPrice: 1 })]), 200);
});
await test('standard: vendita = crea ordine + scala le scorte', async () => {
    const r = await std.commit([
        set('orders', 'oz', { total: 1, items: [] }),
        upd('products', 'pz', { stock: { __op: 'increment', value: -2 } }),
    ]);
    assert.equal(r.status, 200);
    assert.equal((await std.call('getDoc', { c: 'products', id: 'pz' })).data.stock, 8);
});
await test('standard: NON può cambiare il prezzo di un prodotto', async () => {
    assert.equal(await code(std, [upd('products', 'pz', { price: 0.01 })]), 403);
    assert.equal(await code(std, [upd('products', 'pz', { stock: 5, price: 0.01 })]), 403);
});
await test('standard: NON può modificare/eliminare ordini né movimenti di cassa esistenti', async () => {
    assert.equal(await code(std, [upd('orders', 'oz', { total: 0 })]), 403);
    assert.equal(await code(std, [del('orders', 'oz')]), 403);
    assert.equal(await code(std, [set('cash_movements', 'mz', { amount: 5 })]), 200);
    assert.equal(await code(std, [upd('cash_movements', 'mz', { amount: 0 })]), 403);
    assert.equal(await code(std, [del('cash_movements', 'mz')]), 403);
});
await test('manager: modifica ma NON elimina ordini; admin elimina', async () => {
    assert.equal(await code(mgr, [upd('orders', 'oz', { total: 2 })]), 200);
    assert.equal(await code(mgr, [del('orders', 'oz')]), 403);
    assert.equal(await code(adm, [del('orders', 'oz')]), 200);
});
await test('mezzi, tipologie, lavanderia (anagrafica): solo dal livello 2', async () => {
    for (const c of ['vehicles', 'operational_vehicles', 'intervention_typologies', 'duty_officers', 'laundry_items']) {
        assert.equal(await code(std, [set(c, 'z1', { name: 'n' })]), 403, c);
        assert.equal(await code(mgr, [set(c, 'z1', { name: 'n' })]), 200, c);
    }
});
await test('chiusure mensili e spedizioni lavanderia: solo dal livello 3', async () => {
    assert.equal(await code(mgr, [set('monthly_closures', 'c1', { m: 1 })]), 403);
    assert.equal(await code(adm, [set('monthly_closures', 'c1', { m: 1 })]), 200);
    assert.equal(await code(mgr, [set('laundry_shipments', 's1', { st: 'a' })]), 403);
    assert.equal(await code(adm, [set('laundry_shipments', 's1', { st: 'a' })]), 200);
    assert.equal(await code(std, [upd('laundry_shipments', 's1', { st: 'b' })]), 200);
});
await test('operazioni quotidiane restano aperte a tutti (prenotazioni, presenze, interventi, promemoria)', async () => {
    for (const c of ['vehicle_bookings', 'attendance', 'interventions', 'reminders', 'vehicle_checks', 'laundry_entries', 'tombola_tickets']) {
        assert.equal(await code(std, [set(c, 'q1', { a: 1 })]), 200, c);
    }
    assert.equal(await code(std, [del('attendance', 'q1')]), 403);
    assert.equal(await code(std, [del('interventions', 'q1')]), 403);
    assert.equal(await code(adm, [del('interventions', 'q1')]), 200);
});

// --- Sedi (multi-tenant) ----------------------------------------------------------------
await test('sede: senza indicazione si entra nella sede predefinita', async () => {
    const r = await new Client().login('anna', 'annapw'); assert.equal(r.status, 200);
    assert.equal(r.tenant.id, 'montepulciano');
});
await test('sede: stesso username in un\'altra sede = utente diverso (password della sua sede)', async () => {
    const a = new Client();
    let r = await a.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    assert.equal(r.status, 200); assert.equal(r.user.id, 'a-mario'); assert.equal(r.tenant.id, 'altra');
    r = await new Client().call('auth.login', { username: 'mario', password: 'altrapw' }); // sede predefinita
    assert.equal(r.status, 401);
    r = await new Client().call('auth.login', { username: 'mario', password: 'mariopw', tenant: 'altra' });
    assert.equal(r.status, 401);
});
await test('sede inesistente o non valida: stessa risposta di credenziali errate', async () => {
    for (const t of ['nonesiste', '../x', 'A B', 'x'.repeat(50)]) {
        const r = await new Client().call('auth.login', { username: 'mario', password: 'mariopw', tenant: t });
        assert.equal(r.status, 401, t);
    }
});
await test('sede: i dati sono separati (lettura, query, sync)', async () => {
    const a = new Client();
    await a.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    // la sede "altra" vede solo i propri promemoria
    const rem = await a.query('reminders');
    assert.deepEqual(rem.map(d => d.id), ['r-altra']);
    assert.equal((await a.call('getDoc', { c: 'reminders', id: 'r-altra' })).exists, true);
    // la sede predefinita non vede quel documento
    assert.equal((await std.call('getDoc', { c: 'reminders', id: 'r-altra' })).exists, false);
    assert.equal((await std.query('reminders')).some(d => d.id === 'r-altra'), false);
    const sy = await std.call('sync', { subs: [{ id: 1, kind: 'doc', collection: 'reminders', docId: 'r-altra', rev: null }] });
    assert.equal(sy.results[0].exists, false);
});
await test('sede: una scrittura in una sede non compare nell\'altra (stesso id documento)', async () => {
    const a = new Client();
    await a.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    assert.equal((await a.commit([set('reminders', 'cond', { v: 'altra' })])).status, 200);
    assert.equal((await std.commit([set('reminders', 'cond', { v: 'mont' })])).status, 200);
    assert.equal((await a.call('getDoc', { c: 'reminders', id: 'cond' })).data.v, 'altra');
    assert.equal((await std.call('getDoc', { c: 'reminders', id: 'cond' })).data.v, 'mont');
    assert.equal((await a.commit([del('reminders', 'cond')])).status, 200);
    assert.equal((await std.call('getDoc', { c: 'reminders', id: 'cond' })).exists, true);
});
await test('sede: gli utenti (staff) di una sede non compaiono nell\'altra', async () => {
    const a = new Client();
    await a.call('auth.login', { username: 'capo', password: 'altrapw1', tenant: 'altra' });
    const names = (await a.query('staff')).map(d => d.id).sort();
    assert.deepEqual(names, ['a-mario', 'a-super']);
    assert.equal((await std.query('staff')).some(d => d.id.startsWith('a-')), false);
});
await test('sede: il Super Admin di una sede non ha poteri sull\'altra (id utente altrui)', async () => {
    const a = new Client();
    await a.call('auth.login', { username: 'capo', password: 'altrapw1', tenant: 'altra' });
    // tenta di modificare un utente della sede predefinita: per lui quell\'id non esiste
    const r = await a.commit([upd('staff', 'u-std', { name: 'Hack' })]);
    assert.equal(r.status, 404);
    assert.equal((await std.call('getDoc', { c: 'staff', id: 'u-std' })).data.name, 'Mario Rossi');
});
await test('sede: auth.me restituisce la sede della sessione', async () => {
    const a = new Client();
    await a.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    const me = await a.call('auth.me');
    assert.equal(me.tenant.id, 'altra'); assert.equal(me.user.id, 'a-mario');
});
await test('sede: limite tentativi separato per sede', async () => {
    for (let i = 0; i < 10; i++) await new Client().call('auth.login', { username: 'capo', password: 'x', tenant: 'altra' });
    assert.equal((await new Client().call('auth.login', { username: 'capo', password: 'altrapw1', tenant: 'altra' })).status, 429);
    // lo stesso username nella sede predefinita non è bloccato dagli errori fatti nell'altra
    assert.equal((await new Client().call('auth.login', { username: 'anna', password: 'annapw' })).status, 200);
});



// ---- Passo 3: moduli per sede e gestione sedi -------------------------------------------
const lib = new Client(); await lib.login('Libero Accesso', ''); await sup.login('admin', 'superpw');
const platform = async () => sup; // Super Admin della sede predefinita
const cfgOf = (modules, extra = {}) => ({ modules, displayName: '', municipalities: ['ROMA', 'roma', 'Latina'], weather: { label: 'Roma', lat: 41.9, lon: 12.5 }, ...extra });
await test('sedi: solo il Super Admin della sede predefinita le gestisce', async () => {
    assert.equal((await new Client().call('tenants.list')).status, 401);
    assert.equal((await lib.call('tenants.list')).status, 403);
    const adm = new Client(); await adm.call('auth.login', { username: 'anna', password: 'annapw' });
    assert.equal((await adm.call('tenants.list')).status, 403);
    const other = new Client(); await other.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    assert.equal((await other.call('tenants.list')).status, 403);
    assert.equal((await other.call('tenants.create', { id: 'x1', name: 'X', adminUser: 'x', adminPassword: 'password1' })).status, 403);
    const p = await platform(); const r = await p.call('tenants.list');
    assert.equal(r.status, 200);
    const ids = r.tenants.map(t => t.id); assert.ok(ids.includes('montepulciano') && ids.includes('altra'));
    const mp = r.tenants.find(t => t.id === 'montepulciano');
    assert.equal(mp.isDefault, true); assert.ok(mp.staffCount >= 5);
    assert.ok(Object.values(mp.config.modules).every(v => v === true)); // sede storica: tutto attivo
    assert.ok(mp.config.municipalities.includes('MONTEPULCIANO'));
});
await test('sedi: creazione con moduli, Super Admin di sede e login', async () => {
    const p = await platform();
    const mods = { bar: false, games: false, calendar: true, vehicle_booking: true, operational_vehicles: false, laundry: true, interventions: false };
    const r = await p.call('tenants.create', { id: 'roma1', name: 'VVF Roma 1', config: cfgOf(mods), adminUser: 'capo.roma', adminPassword: 'password1' });
    assert.equal(r.status, 200, JSON.stringify(r));
    assert.deepEqual(r.tenant.config.municipalities, ['ROMA', 'LATINA']);
    const c = new Client();
    const l = await c.call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' });
    assert.equal(l.status, 200); assert.equal(l.tenant.id, 'roma1'); assert.equal(l.tenant.config.modules.bar, false);
    assert.equal(l.user.role, 'super-admin');
    // non esiste nella sede storica
    assert.equal((await new Client().call('auth.login', { username: 'capo.roma', password: 'password1' })).status, 401);
    assert.equal((await p.call('tenants.create', { id: 'roma1', name: 'dup', adminUser: 'a', adminPassword: 'password1' })).status, 409);
});
await test('sedi: validazione di codice, nome, password e moduli', async () => {
    const p = await platform();
    for (const bad of [{ id: 'Roma 1' }, { id: '../x' }, { id: '' }, { name: '' }, { adminPassword: 'corta' }, { config: { modules: { inesistente: true } } }, { config: { modules: { games: true, bar: false } } }, { config: { weather: { lat: 999, lon: 0 } } }]) {
        const r = await p.call('tenants.create', { id: 'ok1', name: 'Ok', adminUser: 'u', adminPassword: 'password1', ...bad });
        assert.equal(r.status, 422, JSON.stringify(bad) + ' -> ' + JSON.stringify(r));
    }
    assert.equal((await p.call('auth.login', { username: 'u', password: 'password1', tenant: 'ok1' })).status, 401);
});
await test('moduli: collezioni di un modulo spento sono vuote e non scrivibili', async () => {
    const c = new Client(); await c.call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' });
    // bar spento
    assert.equal((await c.commit([set('products', 'p1', { name: 'Caffè', price: 1 })])).status, 403);
    assert.deepEqual(await c.query('products'), []);
    assert.equal((await c.call('getDoc', { c: 'products', id: 'p1' })).exists, false);
    // lavanderia accesa
    assert.equal((await c.commit([set('laundry_items', 'l1', { name: 'Tuta' })])).status, 200);
    assert.equal((await c.query('laundry_items')).length, 1);
    // staff sempre disponibile
    assert.ok((await c.query('staff')).length >= 1);
});
await test('moduli: anche il Super Admin della sede non può scrivere su un modulo spento (nemmeno via sync)', async () => {
    const c = new Client(); await c.call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' });
    const sy = await c.call('sync', { subs: [{ id: 1, kind: 'collection', collection: 'orders', rev: null }] });
    assert.equal(sy.status, 200); assert.deepEqual(sy.results[0].docs ?? [], []);
    assert.equal((await c.commit([set('orders', 'o1', { total: 1 })])).status, 403);
    assert.equal((await c.commit([set('interventions', 'i1', { x: 1 })])).status, 403);
});
await test('moduli: modifica configurazione, riattivazione e dati conservati', async () => {
    const p = await platform();
    const r = await p.call('tenants.update', { id: 'roma1', name: 'VVF Roma 1 bis', config: cfgOf({ bar: true, games: false, calendar: true, vehicle_booking: true, operational_vehicles: false, laundry: false, interventions: false }) });
    assert.equal(r.status, 200); assert.equal(r.tenant.name, 'VVF Roma 1 bis');
    const c = new Client(); await c.call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' });
    assert.equal((await c.commit([set('products', 'p1', { name: 'Caffè', price: 1 })])).status, 200);
    assert.deepEqual(await c.query('laundry_items'), []);                 // spenta: nascosta, non cancellata
    await p.call('tenants.update', { id: 'roma1', name: 'VVF Roma 1', config: cfgOf({ bar: true, games: false, calendar: true, vehicle_booking: true, operational_vehicles: false, laundry: true, interventions: false }) });
    assert.equal((await c.query('laundry_items')).length, 1);             // riattivata: i dati ci sono ancora
    assert.equal((await p.call('tenants.update', { id: 'nonesiste', name: 'x', config: {} })).status, 404);
});
await test('moduli: la sede storica (config assente) ha tutto attivo e le altre sedi non sono toccate', async () => {
    assert.equal((await lib.commit([set('gentest_ok', 'a', { v: 1 })])).status, 200);
    const c = new Client(); await c.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    assert.equal((await c.call('getQuery', { collection: 'products' })).status, 200); // moduli attivi: nessun blocco
    assert.notEqual((await c.commit([set('products', 'p9', { name: 'Tè', price: 1 })])).error, undefined); // solo i permessi di ruolo
});
await test('sedi: reimpostare il Super Admin di una sede (crea o promuove) e chiude le sessioni', async () => {
    const p = await platform();
    const old = new Client(); await old.call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' });
    let r = await p.call('tenants.setAdmin', { id: 'roma1', username: 'capo.roma', password: 'nuovapass1' });
    assert.equal(r.status, 200); assert.equal(r.created, false);
    assert.equal((await old.call('auth.me')).user, null);
    assert.equal((await new Client().call('auth.login', { username: 'capo.roma', password: 'password1', tenant: 'roma1' })).status, 401);
    assert.equal((await new Client().call('auth.login', { username: 'capo.roma', password: 'nuovapass1', tenant: 'roma1' })).status, 200);
    r = await p.call('tenants.setAdmin', { id: 'roma1', username: 'secondo', password: 'password22' });
    assert.equal(r.created, true);
    assert.equal((await p.call('tenants.setAdmin', { id: 'roma1', username: 'x', password: 'corta' })).status, 422);
    assert.equal((await p.call('tenants.setAdmin', { id: 'zzz', username: 'x', password: 'password1' })).status, 404);
    // la sede storica non è stata toccata
    assert.equal((await sup.call('auth.me')).user.id, 'u-super');
});
await test('sedi: flag piattaforma e email lavanderia nella configurazione', async () => {
    const l = await sup.call('auth.me'); assert.equal(l.tenant.platform, true);
    const o = new Client(); const r = await o.call('auth.login', { username: 'capo.roma', password: 'nuovapass1', tenant: 'roma1' });
    assert.equal(r.tenant.platform, false); assert.equal(r.tenant.config.laundryEmail, '');
    const p = await platform();
    const bad = await p.call('tenants.update', { id: 'roma1', name: 'VVF Roma 1', config: cfgOf({ bar: true, games: false, calendar: true, vehicle_booking: true, operational_vehicles: false, laundry: true, interventions: false }, { laundryEmail: 'non-una-email' }) });
    assert.equal(bad.status, 422);
    const ok = await p.call('tenants.update', { id: 'roma1', name: 'VVF Roma 1', config: cfgOf({ bar: true, games: false, calendar: true, vehicle_booking: true, operational_vehicles: false, laundry: true, interventions: false }, { laundryEmail: 'lav@esempio.it' }) });
    assert.equal(ok.tenant.config.laundryEmail, 'lav@esempio.it');
    const mp = (await p.call('tenants.list')).tenants.find(t => t.id === 'montepulciano');
    assert.equal(mp.config.laundryEmail, 'marcofabbrini@gmail.com'); // valore storico della sede principale
});
await test('lavanderia: invio mail dal server (solo admin, destinatario dalla sede, richiede capi)', async () => {
    const items = [{ staffName: 'Mario Rossi', name: 'Pantalone', totalQuantity: 2 }];
    const r = await sup.call('laundry.sendMail', { items });
    assert.equal(r.status === undefined || r.status === 200, true); assert.equal(r.to, 'marcofabbrini@gmail.com');
    const pdf = Buffer.from('%PDF-1.4 test').toString('base64');
    assert.equal((await sup.call('laundry.sendMail', { items, pdf })).attached, true);
    assert.equal((await sup.call('laundry.sendMail', { items, pdf: Buffer.from('non un pdf').toString('base64') })).status, 400);
    assert.equal((await sup.call('laundry.sendMail', { items: [] })).status, 400);
    assert.equal((await std.call('laundry.sendMail', { items })).status, 403);
});
await test('sedi: l\'amministratore di piattaforma lavora su un\'altra sede (X-Sede) e i dati restano separati', async () => {
    const p = await platform();
    const me = await p.call('auth.me'); assert.equal(me.tenant.canSwitch, true); assert.equal(me.tenant.home, undefined);
    const h = { 'X-Sede': 'roma1' };
    const mv = await p.call('auth.me', {}, { headers: h });
    assert.equal(mv.tenant.id, 'roma1'); assert.equal(mv.tenant.home.id, 'montepulciano'); assert.equal(mv.user.id, 'u-super');
    // vede il personale della sede visitata, non quello di Montepulciano
    const staffRoma = (await p.call('getQuery', { collection: 'staff' }, { headers: h })).docs.map(d => d.id);
    assert.ok(!staffRoma.includes('u-std'));
    // scrive nella sede visitata
    const w = await p.call('commit', { reads: [], writes: [set('laundry_items', 'visita1', { name: 'Da visita' })] }, { headers: h });
    assert.equal(w.status, 200, JSON.stringify(w));
    assert.equal((await p.call('getDoc', { c: 'laundry_items', id: 'visita1' }, { headers: h })).exists, true);
    assert.equal((await p.call('getDoc', { c: 'laundry_items', id: 'visita1' })).exists, false); // non in Montepulciano
    // anche mentre visita può gestire le sedi
    assert.equal((await p.call('tenants.list', {}, { headers: h })).status, 200);
    // moduli della sede visitata rispettati
    assert.equal((await p.call('commit', { reads: [], writes: [set('interventions', 'x', { a: 1 })] }, { headers: h })).status, 403);
    // sede inesistente
    assert.equal((await p.call('auth.me', {}, { headers: { 'X-Sede': 'nonesiste' } })).status, 404);
    // stessa sede di casa = nessun cambio
    assert.equal((await p.call('auth.me', {}, { headers: { 'X-Sede': 'montepulciano' } })).tenant.id, 'montepulciano');
});
await test('sedi: chi non è amministratore di piattaforma non può usare X-Sede', async () => {
    const o = new Client(); await o.call('auth.login', { username: 'mario', password: 'altrapw', tenant: 'altra' });
    assert.equal((await o.call('auth.me', {}, { headers: { 'X-Sede': 'roma1' } })).status, 403);
    assert.equal((await o.call('auth.me', {}, { headers: { 'X-Sede': 'montepulciano' } })).status, 403);
    assert.equal((await o.call('auth.me', {}, { headers: { 'X-Sede': 'altra' } })).tenant.id, 'altra');
    assert.equal((await lib.call('auth.me', {}, { headers: { 'X-Sede': 'roma1' } })).status, 403);
    const adm = new Client(); await adm.login('anna', 'annapw');
    assert.equal((await adm.call('auth.me', {}, { headers: { 'X-Sede': 'roma1' } })).status, 403);
    assert.equal((await adm.call('tenants.list')).status, 403);
});
await test('duplicati: stesso nominativo o nome utente nella stessa sede rifiutato (409)', async () => {
    const adm = new Client(); await adm.login('anna', 'annapw');
    let r = await adm.commit([set('staff', 'dup1', { name: '  mario   ROSSI ', role: 'standard', shift: 'b' })]);
    assert.equal(r.status, 409); assert.equal(r.error, 'duplicate-name');
    r = await adm.commit([set('staff', 'dup2', { name: 'Persona Nuova', username: 'ANNA', role: 'standard', shift: 'b' })]);
    assert.equal(r.status, 409); assert.equal(r.error, 'duplicate-username');
    r = await adm.commit([set('staff', 'dup3', { name: 'Persona Nuova Davvero', username: 'pnd', role: 'standard', shift: 'b' })]);
    assert.equal(r.status, 200);
    // rinominare in un nome già usato: no; modificare altri campi di un omonimo storico: sì
    assert.equal((await adm.commit([upd('staff', 'dup3', { name: 'Anna Admin' })])).error, 'duplicate-name');
    assert.equal((await adm.commit([upd('staff', 'u-aaa-omonimo', { grade: 'VV' })])).status, 200);
    assert.equal((await adm.commit([upd('staff', 'dup3', { grade: 'CS' })])).status, 200);
    // lo stesso nome in un'altra sede è permesso (sono sedi separate)
    const o = new Client(); await o.call('auth.login', { username: 'capo.roma', password: 'nuovapass1', tenant: 'roma1' });
    assert.equal((await o.commit([set('staff', 'dupx', { name: 'Persona Nuova Davvero', role: 'standard', shift: 'a' })])).status, 200);
    await adm.commit([{ op: 'delete', c: 'staff', id: 'dup3' }]);
});
await test('personale: elenco di tutte le sedi con segnalazione dei nominativi duplicati', async () => {
    assert.equal((await lib.call('tenants.staff')).status, 403);
    const r = await platform().then(p => p.call('tenants.staff'));
    assert.equal(r.status, 200);
    const mar = r.staff.filter(x => x.name === 'Mario Rossi');
    assert.ok(mar.length >= 2 && mar.every(x => x.duplicate), 'Mario Rossi in due sedi = duplicato');
    assert.ok(r.staff.every(x => x.password === undefined));
    const tenants = new Set(r.staff.map(x => x.tenant)); assert.ok(tenants.has('montepulciano') && tenants.has('altra'));
});
await test('personale: spostamento tra sedi con controllo dei duplicati', async () => {
    const p = await platform();
    await p.commit([set('staff', 'mv1', { name: 'Persona Spostabile', username: 'spost', password: 'spostapw1', role: 'cr-inesistente', shift: 'b', rcSubGroup: 3 })]);
    const l = new Client(); assert.equal((await l.call('auth.login', { username: 'spost', password: 'spostapw1' })).status, 200);
    // non super admin
    assert.equal((await lib.call('tenants.moveStaff', { id: 'mv1', from: 'montepulciano', to: 'roma1' })).status, 403);
    // super admin non spostabile, stessa sede, sede inesistente, persona inesistente
    assert.equal((await p.call('tenants.moveStaff', { id: 'u-super', from: 'montepulciano', to: 'roma1' })).error, 'cannot-move-superadmin');
    assert.equal((await p.call('tenants.moveStaff', { id: 'mv1', from: 'montepulciano', to: 'montepulciano' })).status, 422);
    assert.equal((await p.call('tenants.moveStaff', { id: 'mv1', from: 'montepulciano', to: 'zzz' })).status, 404);
    assert.equal((await p.call('tenants.moveStaff', { id: 'nonce', from: 'montepulciano', to: 'roma1' })).status, 404);
    // duplicato nella sede di destinazione: bloccato e nulla cambia
    const o = new Client(); await o.call('auth.login', { username: 'capo.roma', password: 'nuovapass1', tenant: 'roma1' });
    await o.commit([set('staff', 'rm-dup', { name: 'persona spostabile', role: 'standard', shift: 'a' })]);
    let r = await p.call('tenants.moveStaff', { id: 'mv1', from: 'montepulciano', to: 'roma1' });
    assert.equal(r.status, 409); assert.equal(r.error, 'duplicate-name');
    assert.equal((await p.call('getDoc', { c: 'staff', id: 'mv1' })).exists, true);
    await o.commit([{ op: 'delete', c: 'staff', id: 'rm-dup' }]);
    // spostamento riuscito
    r = await p.call('tenants.moveStaff', { id: 'mv1', from: 'montepulciano', to: 'roma1' });
    assert.equal(r.status, 200); assert.equal(r.to, 'roma1');
    assert.equal((await p.call('getDoc', { c: 'staff', id: 'mv1' })).exists, false);
    const inRoma = await p.call('getDoc', { c: 'staff', id: r.id }, { headers: { 'X-Sede': 'roma1' } });
    assert.equal(inRoma.exists, true); assert.equal(inRoma.data.role, 'standard'); assert.equal(inRoma.data.rcSubGroup, 3);
    // le sessioni nella vecchia sede sono chiuse; l'accesso ora è nella nuova sede
    assert.equal((await l.call('auth.me')).user, null);
    assert.equal((await new Client().call('auth.login', { username: 'spost', password: 'spostapw1' })).status, 401);
    assert.equal((await new Client().call('auth.login', { username: 'spost', password: 'spostapw1', tenant: 'roma1' })).status, 200);
});
await test('sedi: tenant.public restituisce solo il nome (anche senza accesso)', async () => {
    const r = await new Client().call('tenant.public', { tenant: 'roma1' });
    assert.equal(r.status, 200); assert.equal(r.name, 'VVF Roma 1');
    assert.equal((await new Client().call('tenant.public', {})).name, 'Distaccamento VVF Montepulciano');
    assert.equal((await new Client().call('tenant.public', { tenant: 'inesistente' })).name, null);
    assert.equal((await new Client().call('tenant.public', { tenant: "x' OR 1=1" })).name, null);
});

await test('credito bar: in cassa si può solo spendere, accrediti dal responsabile in su', async () => {
    const u = new Client(); assert.equal((await u.login('Mario Rossi', 'mariopw')).status, 200);
    const m = new Client(); await m.login('marco manager', 'mgrpw');
    const a = new Client(); await a.login('anna', 'annapw');
    const entry = (id, amount) => ({ op: 'set', c: 'bar_credits', id, data: { staffId: 'u-std', amount, reason: 'x', timestamp: '2026-12-27T10:00:00Z' } });
    assert.equal((await u.commit([entry('c1', 5)])).status, 403);
    assert.equal((await u.commit([entry('c2', -1)])).status, 200);
    assert.equal((await u.commit([entry('c3', 'abc')])).status, 422);
    assert.equal((await m.commit([entry('c4', 5)])).status, 200);
    assert.equal((await m.commit([{ op: 'delete', c: 'bar_credits', id: 'c4' }])).status, 403);
    assert.equal((await u.commit([{ op: 'update', c: 'bar_credits', id: 'c2', data: { amount: 100 } }])).status, 403);
    assert.equal((await a.commit([{ op: 'delete', c: 'bar_credits', id: 'c4' }])).status, 200);
});
await test('tombola: configurazione ed estrazioni solo a chi la gestisce, cartelle create da tutti', async () => {
    const u = new Client(); assert.equal((await u.login('Mario Rossi', 'mariopw')).status, 200);
    const a = new Client(); await a.login('anna', 'annapw');
    const m = new Client(); await m.login('marco manager', 'mgrpw');
    const cfg = { op: 'set', c: 'tombola', id: 'config', data: { status: 'active', extractedNumbers: [7] }, merge: true };
    assert.equal((await u.commit([cfg])).status, 403);
    assert.equal((await m.commit([cfg])).status, 403);
    assert.equal((await a.commit([cfg])).status, 200);
    const tk = { op: 'set', c: 'tombola_tickets', id: 'tk1', data: { playerId: 'u-std', numbers: [1] } };
    assert.equal((await u.commit([tk])).status, 200);
    assert.equal((await u.commit([{ op: 'delete', c: 'tombola_tickets', id: 'tk1' }])).status, 403);
    assert.equal((await u.commit([{ ...tk, data: { playerId: 'u-std', numbers: [2] } }])).status, 403);
    assert.equal((await m.commit([{ op: 'delete', c: 'tombola_tickets', id: 'tk1' }])).status, 200);
});


// --- Mensa: riservata per turno -------------------------------------------------
const loginAs = async (u, p, extra = {}) => { const c = new Client(); const r = await c.call('auth.login', { username: u, password: p, ...extra }); assert.equal(r.status, 200, u); return c; };
const mSuper = await loginAs('admin', 'superpw'); // turno a
await mSuper.commit([
    set('staff', 'ma1', { name: 'Aldo A', username: 'ma1', password: 'ma1pw', role: 'admin', shift: 'a' }),
    set('staff', 'mb1', { name: 'Bruno Bi', username: 'mb1', password: 'mb1pw', role: 'standard', shift: 'b' }),
    set('staff', 'mb2', { name: 'Bea Bi', username: 'mb2', password: 'mb2pw', role: 'manager', shift: 'b' }),
    set('staff', 'mc1', { name: 'Ciro Ci', username: 'mc1', password: 'mc1pw', role: 'admin', shift: 'c' }),
    set('staff', 'mb0', { name: 'Senza Password', username: 'mb0', role: 'standard', shift: 'b' }),
    set('staff', 'mbcassa', { name: 'Cassa Comune B', username: 'cassab', password: 'cassapw', role: 'standard', shift: 'b', isCashbox: true }),
]);
const [b1, b2, bAdm, c1, a1] = await Promise.all([loginAs('mb1', 'mb1pw'), loginAs('mb2', 'mb2pw'), loginAs('anna', 'annapw'), loginAs('mc1', 'mc1pw'), loginAs('ma1', 'ma1pw')]);
const today = new Date(Date.now() + 3600e3).toISOString().slice(0, 10);
const MENSA = ['mensa_settings', 'mensa_cards', 'mensa_expenses', 'mensa_receipts', 'mensa_movements'];
const fund = async (c) => (await c.query('mensa_settings'))[0]?.data.fundBalance;
const cardOf = async (c, id) => (await c.query('mensa_cards')).find(x => x.id === id)?.data.offset;

await test('mensa: spenta finché il turno non la chiede e il Super Admin non la attiva', async () => {
    assert.equal((await b1.call('mensa.movement.add', { type: 'DEPOSIT', amount: 5 })).error, 'mensa-inactive');
    assert.equal((await b1.call('mensa.access.request')).changed, true);
    assert.equal((await b2.call('mensa.access.request')).changed, false);
    for (const c of [b1, b2, bAdm]) assert.equal((await c.call('mensa.access.set', { shift: 'b', active: true })).status, 403);
    assert.equal((await mSuper.call('mensa.access.set', { shift: 'b', active: true })).status, 200);
    assert.equal((await mSuper.call('mensa.access.set', { shift: 'b@', active: true })).status, 422);
    assert.equal((await b1.call('mensa.movement.add', { type: 'DEPOSIT', amount: 50, description: 'segreto-b' })).status, 200);
    // l'attivazione di B non apre C
    assert.equal((await c1.call('mensa.movement.add', { type: 'DEPOSIT', amount: 5 })).error, 'mensa-inactive');
});
await test('mensa: nessun altro turno legge i dati, nemmeno admin e Super Admin, con qualunque lettura', async () => {
    await mSuper.call('mensa.access.set', { shift: 'c', active: true });
    await mSuper.call('mensa.access.set', { shift: 'a', active: true });
    const img = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50)]).toString('base64');
    const e = await b1.call('mensa.expense.add', { date: today, amount: 20, description: 'spesa-b', splits: [{ personId: 'mb1', amount: 14 }], participants: ['mb1', 'sub_1'], receipts: [img] });
    assert.equal(e.status, 200, e.message);
    for (const c of [c1, a1, mSuper]) {
        for (const col of MENSA) {
            assert.deepEqual(await c.query(col), [], col);
            const s = await c.call('sync', { subs: [{ id: 1, kind: 'query', collection: col, rev: null }] });
            assert.deepEqual(s.results[0].docs, []); assert.equal(s.results[0].rev, 0);
        }
        assert.equal((await c.call('getDoc', { c: 'mensa_receipts', id: `${e.id}_0` })).exists, false);
        assert.equal((await c.call('getDoc', { c: 'mensa_expenses@b', id: e.id })).status, 422);
        assert.equal((await c.call('getQuery', { collection: 'mensa_expenses@b' })).status, 422);
        assert.equal((await c.call('mensa.expense.cancel', { id: e.id })).status, 404);
        assert.equal((await c.call('mensa.expense.add', { date: today, amount: 5, splits: [{ personId: 'mb1', amount: 5 }] })).status, 422);
    }
    assert.equal((await b2.query('mensa_expenses')).length, 1); // i colleghi del turno sì
    assert.equal((await b2.call('getDoc', { c: 'mensa_receipts', id: `${e.id}_0` })).exists, true);
    assert.equal((await b1.call('mensa.expense.cancel', { id: e.id })).changed, true);
});
await test('mensa: account senza password, casse e altre sedi restano fuori', async () => {
    const free = await loginAs('mb0', ''); assert.equal((await free.call('mensa.info')).reason, 'password');
    const till = await loginAs('cassab', 'cassapw'); assert.equal((await till.call('mensa.info')).reason, 'cashbox');
    for (const c of [free, till]) assert.deepEqual(await c.query('mensa_movements'), []);
    const other = await loginAs('capo.roma', 'nuovapass1', { tenant: 'roma1' });
    assert.deepEqual(await other.query('mensa_movements'), []);
    const r = await mSuper.call('mensa.info', {}, { headers: { 'X-Sede': 'altra' } }); assert.equal(r.reason, 'sede');
});
await test('mensa: scritture dirette rifiutate', async () => {
    for (const c of [b1, bAdm, mSuper]) for (const col of [...MENSA, 'mensa_access']) assert.equal((await c.commit([set(col, 'x', { status: 'active' })])).status, 403);
});
await test('turno: lo cambia solo il Super Admin, e non si aggira con password o nuovi utenti', async () => {
    assert.equal((await b1.commit([upd('staff', 'mb1', { shift: 'c' })])).status, 403);   // utente su se stesso
    assert.equal((await bAdm.commit([upd('staff', 'u-admin', { shift: 'c' })])).status, 403); // admin su se stesso
    assert.equal((await bAdm.commit([upd('staff', 'mb1', { shift: 'c' })])).status, 403);
    assert.equal((await bAdm.commit([set('staff', 'spia', { name: 'Spia', password: 'x', role: 'standard', shift: 'c' })])).status, 403);
    assert.equal((await bAdm.commit([upd('staff', 'u-std', { password: 'rubata' })])).status, 403);
    assert.equal((await bAdm.commit([upd('staff', 'mb1', { password: 'mb1pw' })])).status, 200);
    const free = await loginAs('mb0', '');
    assert.equal((await free.commit([upd('staff', 'mb0', { password: 'miapw' })])).status, 403);
    assert.equal((await b1.commit([upd('staff', 'mb1', { password: 'mb1pw' })])).status, 200);
    assert.equal((await bAdm.commit([upd('staff', 'u-std', { grade: 'VE' })])).status, 200); // altri campi come prima
    assert.equal((await mSuper.commit([upd('staff', 'mb0', { shift: 'd' })])).status, 200);
});
await test('mensa: conti di spese, annulli, correzioni e cassa', async () => {
    assert.equal(await fund(b1), 50); assert.equal(await cardOf(b1, 'mb1'), 0);
    const e = await b1.call('mensa.expense.add', { date: today, amount: 40.5, splits: [{ personId: 'mb1', amount: 14.5 }, { personId: 'mb2', amount: 20.5 }] });
    assert.equal(await fund(b1), 44.5); assert.equal(await cardOf(b1, 'mb1'), -14.5); assert.equal(await cardOf(b1, 'mb2'), -20.5);
    assert.equal((await b1.call('mensa.expense.update', { id: e.id, date: today, amount: 45.5 })).status, 403);
    assert.equal((await b2.call('mensa.expense.update', { id: e.id, date: today, amount: 45.5 })).status, 200);
    assert.equal(await fund(b1), 39.5);
    // due annulli insieme: si rimborsa una volta sola
    const rs = await Promise.all([b1, b2, bAdm].map(c => c.call('mensa.expense.cancel', { id: e.id })));
    assert.equal(rs.filter(r => r.changed).length, 1);
    assert.equal(await fund(b1), 50); assert.equal(await cardOf(b1, 'mb1'), 0);
    assert.equal((await b2.call('mensa.expense.delete', { id: e.id })).status, 403);
    assert.equal((await bAdm.call('mensa.expense.delete', { id: e.id })).status, 200); assert.equal(await fund(b1), 50);
    // pagata per intero da una persona: la cassa non si muove
    const x = await b1.call('mensa.expense.add', { date: today, amount: 10, splits: [{ personId: 'mb1', amount: 10 }] });
    assert.equal(await fund(b1), 50); assert.equal(await cardOf(b1, 'mb1'), -10); await bAdm.call('mensa.expense.delete', { id: x.id }); assert.equal(await cardOf(b1, 'mb1'), 0);
    await b2.call('mensa.fund.adjust', { balance: 47.25 }); assert.equal(await fund(b1), 47.25);
    assert.equal((await b2.query('mensa_movements')).filter(m => m.data.type === 'ADJUST').length, 1);
    for (const bad of [{ amount: -5 }, { amount: 'x' }, { amount: 5, splits: [{ personId: 'mb1', amount: 5.01 }] }, { amount: 5, splits: [{ personId: 'mb1', amount: 0 }] }, { amount: 5, splits: [{ personId: 'mb1', amount: 1 }, { personId: 'mb1', amount: 1 }] }, { amount: 5, splits: [{ personId: 'mc1', amount: 1 }] }, { amount: 50, fundVouchers: 1 }, { amount: 5, date: '2026-02-31' }, { amount: 5, receipts: ['aGVsbG8='] }])
        assert.equal((await b1.call('mensa.expense.add', { date: today, ...bad })).status, 422, JSON.stringify(bad));
});
await test('mensa: versamenti contemporanei non si perdono', async () => {
    const before = await fund(b1);
    const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => [b1, b2, bAdm][i % 3].call('mensa.movement.add', { type: 'DEPOSIT', amount: 1 })));
    assert.ok(rs.every(r => r.status === 200)); assert.equal(await fund(b1), before + 12);
});
await test('mensa: quanto si deve segue le presenze del turnario', async () => {
    const rec = (details) => b1.commit([set('attendance', `${today}_TB`, { id: `${today}_TB`, date: today, tillId: 'TB', presentStaffIds: Object.keys(details), attendanceDetails: details })]);
    await rec({ mb1: 'present', mb2: 'rest', sub_1: 'present' });
    await b2.call('mensa.card', { personId: 'mb1', due: 70 });
    assert.equal(await cardOf(b1, 'mb1'), 63); // 63 + una presenza da 7 = 70 da versare
    await b2.call('mensa.card', { personId: 'mb2', due: 28 }); assert.equal(await cardOf(b1, 'mb2'), 28); // riposo: non paga
    // la sostituzione mette un buono sulla tessera della cassa, che si può spendere; se sparisce dal turnario sparisce anche il buono
    const buy = () => b1.call('mensa.expense.add', { date: today, amount: 7, fundVouchers: 1 });
    const e = await buy(); assert.equal(e.status, 200, e.message); assert.equal((await buy()).status, 422);
    await b1.call('mensa.expense.cancel', { id: e.id });
    await rec({ mb1: 'present', mb2: 'rest', sub_1: 'absent' }); assert.equal((await buy()).status, 422);
    await rec({ mb1: 'present', mb2: 'rest', sub_1: 'present' });
});
await test('mensa: a fine mese si paga in buoni o contanti, con traccia e annullo', async () => {
    await b2.call('mensa.card', { personId: 'mb1', due: 56 });
    const month = today.slice(0, 7), cash = await fund(b1), card = await cardOf(b1, 'mb1');
    const cfg = async () => (await b1.query('mensa_settings'))[0].data;
    const v0 = (await cfg()).fundVouchers ?? 0;
    const pay = d => b1.call('mensa.payment.add', { personId: 'mb1', month, vouchers: 3, cash: 14, ...d });
    for (const bad of [{ vouchers: 0, cash: 0 }, { vouchers: -1 }, { cash: -3 }, { vouchers: 0, cash: 56.01 }, { month: '2999-01' }, { month: '2026-13' }, { personId: 'mc1' }]) assert.equal((await pay(bad)).status, 422, JSON.stringify(bad));
    assert.equal((await pay({})).status, 200);
    assert.equal((await pay({})).status, 422); // restano 21 €: un secondo invio uguale non passa
    const value = (await cfg()).voucherValue;
    assert.equal(await fund(b1), cash + 14); assert.equal((await cfg()).fundVouchers, v0 + 3); assert.equal(await cardOf(b1, 'mb1'), card - 35);
    const m = (await b1.query('mensa_movements')).find(x => x.data.type === 'PAYMENT');
    assert.equal(m.data.by.length > 0, true); assert.equal(m.data.month, month);
    // i buoni lasciati in cassa pagano una spesa, ma non più di quanti ce ne sono
    const buy = n => b1.call('mensa.expense.add', { date: today, amount: n * value, fundVouchers: n });
    assert.equal((await buy(v0 + 5)).status, 422); // 3 pagati più 1 della sostituzione
    const e = await buy(2); assert.equal(e.status, 200); assert.equal((await cfg()).fundVouchers, v0 + 1); assert.equal(await fund(b1), cash + 14);
    await b1.call('mensa.expense.cancel', { id: e.id }); assert.equal((await cfg()).fundVouchers, v0 + 3);
    await b2.call('mensa.movement.cancel', { id: m.id }); await b2.call('mensa.movement.cancel', { id: m.id });
    assert.equal(await fund(b1), cash); assert.equal((await cfg()).fundVouchers, v0); assert.equal(await cardOf(b1, 'mb1'), card);
});
await test('mensa: cambiare il valore del buono non tocca le presenze passate', async () => {
    const y = new Date(Date.now() - 26 * 3600e3).toISOString().slice(0, 10);
    await b2.call('mensa.settings', { voucherValue: 8 });
    await b2.call('mensa.settings', { voucherValue: 9 });
    const s = (await b1.query('mensa_settings'))[0].data;
    assert.equal(s.voucherValue, 9); assert.deepEqual(s.values.map(v => v.value), [7, 9]); assert.ok(s.values[0].from < y);
    await b2.call('mensa.card', { personId: 'mb1', due: 20 }); assert.equal(await cardOf(b1, 'mb1'), 11); // la presenza di oggi ne costa 9
});
await test('mensa: gli acquisti al bar della cassa del turno contano nel saldo contato', async () => {
    const till = (await b1.query('staff')).find(s => s.data.username === 'cassab' || s.data.name === 'cassab').id;
    const ts = new Date().toISOString();
    assert.equal((await b1.commit([set('orders', 'mb-o1', { staffId: till, total: 12.5, timestamp: ts, items: [], tillId: 'TB' }), set('orders', 'mb-o2', { staffId: till, total: 99, timestamp: ts, items: [], tillId: 'TB', isDeleted: true }), set('orders', 'mb-o3', { staffId: 'mb1', total: 7, timestamp: ts, items: [], tillId: 'TB' })])).status, 200);
    await b2.call('mensa.fund.adjust', { balance: 100, vouchers: 6 });
    assert.equal(await fund(b1), 112.5); assert.equal((await b1.query('mensa_settings'))[0].data.fundVouchers, 5); // 6 contati = 5 + 1 sostituzione; 112,50 meno 12,50 spesi al bar
});
await test('mensa: al primo avvio ogni turno inserisce il suo fondo cassa e i suoi buoni, una volta sola', async () => {
    const cfg = async c => (await c.query('mensa_settings'))[0].data;
    const std = await (async () => { await mSuper.commit([set('staff', 'mc2', { name: 'Cino Ci', username: 'mc2', password: 'mc2pw', role: 'standard', shift: 'c' })]); return loginAs('mc2', 'mc2pw'); })();
    assert.equal((await std.call('mensa.fund.open', { balance: 80, vouchers: 4 })).status, 403);
    const before = await fund(b1);
    const o = await c1.call('mensa.fund.open', { balance: 80.5, vouchers: 4 }); assert.equal(o.status, 200, o.message);
    assert.equal(await fund(c1), 80.5); assert.equal((await cfg(c1)).fundVouchers, 4);
    assert.equal((await c1.query('mensa_movements'))[0].data.description, 'Fondo iniziale');
    assert.equal((await c1.call('mensa.fund.open', { balance: 1, vouchers: 1 })).status, 422);
    assert.equal(await fund(b1), before); // gli altri turni non cambiano
    // cassa vuota: vale lo stesso come inserita
    assert.equal((await a1.call('mensa.fund.open', { balance: 0, vouchers: 0 })).status, 200); assert.equal((await cfg(a1)).opened, true);
});
await test('mensa: importazione dalla vecchia app', async () => {
    const img = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(50)]).toString('base64');
    const old = { id: 'e1', date: '2026-01-10', amount: 40, description: 'Vecchia', items: ['pane'], splits: [{ personId: 'mc1', amount: 14 }], fundAmount: 19, fundVouchers: 1, participants: ['mc1', 'sub_1'], by: 'Tizio', createdAt: '2026-01-10T10:00:00Z', receipts: [img] };
    const mov = { id: 'm1', date: '2026-01-11T10:00:00Z', amount: -5, type: 'WITHDRAWAL', description: 'Prelievo', by: 'Tizio' };
    const open = { startDate: today, voucherValue: 7, cash: -23.94, vouchers: 20, cards: [{ personId: 'mc1', due: 273 }] };
    // solo il Super Admin, e solo nel proprio turno: si prova con un Super Admin del turno C
    for (const op of ['begin', 'history', 'finish']) assert.equal((await c1.call('mensa.import.' + op, open)).status, 403);
    await mSuper.commit([set('staff', 'mcs', { name: 'Capo Ci', username: 'mcs', password: 'mcspw', role: 'super-admin', shift: 'c' })]);
    const cs = await loginAs('mcs', 'mcspw');
    assert.equal((await cs.call('mensa.import.history', { expenses: [{ ...old, splits: [{ personId: 'mb1', amount: 1 }] }] })).status, 422); // altro turno
    for (let i = 0; i < 2; i++) { // ripetibile, senza doppioni
        assert.equal((await cs.call('mensa.import.begin')).status, 200);
        const h = await cs.call('mensa.import.history', { expenses: [old], movements: [mov] }); assert.equal(h.status, 200, h.message);
        const f = await cs.call('mensa.import.finish', open); assert.equal(f.status, 200, f.message);
    }
    assert.equal(await fund(c1), -23.94); assert.equal(await cardOf(c1, 'mc1'), 273);
    assert.equal((await c1.query('mensa_settings'))[0].data.fundVouchers, 20);
    assert.equal((await c1.query('mensa_expenses')).length, 1); assert.equal((await c1.query('mensa_movements')).length, 2);
    assert.equal((await c1.call('getDoc', { c: 'mensa_receipts', id: 'v_e1_0' })).exists, true);
    assert.deepEqual((await b1.query('mensa_expenses')).filter(x => x.id === 'v_e1'), []);
    // lo storico non si tocca
    for (const [op, id] of [['expense.cancel', 'v_e1'], ['expense.update', 'v_e1'], ['expense.delete', 'v_e1'], ['movement.cancel', 'v_m1'], ['movement.delete', 'v_saldo-iniziale']])
        assert.equal((await cs.call('mensa.' + op, { id, date: today, amount: 1 })).status, 422, op);
    assert.equal(await fund(c1), -23.94);
    // appena il turno registra qualcosa, non si importa più
    await c1.call('mensa.movement.add', { type: 'DEPOSIT', amount: 5 });
    for (const op of ['begin', 'finish']) assert.equal((await cs.call('mensa.import.' + op, open)).status, 422);
    assert.equal(await fund(c1), -18.94);
});
await test('mensa: spegnerla nasconde i dati senza cancellarli', async () => {
    const before = await fund(b1);
    await mSuper.call('mensa.access.set', { shift: 'b', active: false }); assert.deepEqual(await b1.query('mensa_settings'), []);
    await mSuper.call('mensa.access.set', { shift: 'b', active: true }); assert.equal(await fund(b1), before);
});


console.log(results.join('\n'));
console.log(`\n${passed}/${results.length} test superati`);

