/**
 * Test end-to-end: i SERVIZI REALI dell'app (Bar, Tombola, Analotto, Promemoria...)
 * usati attraverso il nuovo livello dati contro l'API PHP + MySQL.
 *
 * Prerequisiti: server PHP e DB di prova avviati e seedati (vedi server/tests/seed.php).
 * Uso: GD_TEST_URL=http://127.0.0.1:8099/index.php npx tsx tests/e2e-services.ts
 */
import assert from 'node:assert/strict';
import { configureApi, AuthApi, db, __stopSync } from '../lib/db';
import { BarService } from '../services/barService';
import { TombolaService } from '../services/tombolaService';
import { CreditService, creditBalances } from '../services/creditService';
import { AnalottoService } from '../services/analottoService';
import { ReminderService } from '../services/reminderService';
import { InterventionService } from '../services/interventionService';

const URL_BASE = process.env.GD_TEST_URL || 'http://127.0.0.1:8099/index.php';

function cookieFetch() {
    let cookie = '';
    const f: typeof fetch = async (input, init) => {
        const headers = new Headers(init?.headers);
        if (cookie) headers.set('Cookie', cookie);
        const res = await fetch(input, { ...init, headers });
        for (const c of res.headers.getSetCookie?.() ?? []) {
            const kv = c.split(';')[0];
            cookie = kv.endsWith('=') ? '' : kv;
        }
        return res;
    };
    return { f, get cookie() { return cookie; }, set cookie(v: string) { cookie = v; } };
}

const jar = cookieFetch();
configureApi({ endpoint: URL_BASE, fetchImpl: jar.f, pollMs: 150 });

const results: string[] = [];
let failed = 0;
async function test(name: string, fn: () => Promise<void>) {
    try { await fn(); results.push(`  ok   ${name}`); }
    catch (e: any) { failed++; results.push(`  FAIL ${name}\n       ${String(e.message).split('\n').join('\n       ')}`); }
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | undefined | false, ms = 4000): Promise<T> {
    const t0 = Date.now();
    for (;;) {
        const v = fn();
        if (v) return v as T;
        if (Date.now() - t0 > ms) throw new Error('timeout in attesa di aggiornamento dal server');
        await sleep(50);
    }
}

await test('login tramite AuthApi', async () => {
    const u = await AuthApi.login('admin', 'superpw');
    assert.equal(u.id, 'u-super');
    assert.equal((await AuthApi.me()).id, 'u-super');
});

// --- Bar: prodotti, ordini con decremento scorte (batch + increment) -----------
let products: any[] = [];
let orders: any[] = [];
let cash: any[] = [];
const unsubs = [
    BarService.subscribeToProducts(p => { products = p; }),
    BarService.subscribeToOrders(o => { orders = o; }),
    BarService.subscribeToCashMovements(c => { cash = c; }),
];

let prodId = '';
await test('addProduct: il listener riceve il nuovo prodotto con id generato', async () => {
    await BarService.addProduct({ name: 'Caffè E2E', price: 1.2, stock: 10, category: 'bar' });
    const p = await waitFor(() => products.find(x => x.name === 'Caffè E2E'));
    assert.equal(p.id.length, 20);
    prodId = p.id;
});
await test('addOrder: ordine salvato e scorta decrementata atomicamente', async () => {
    const product = products.find(p => p.id === prodId);
    await BarService.addOrder({
        items: [{ product, quantity: 3 }, { product: { id: 'LOTTERY_TICKET_FAKE_ID' }, quantity: 1 }],
        total: 3.6, timestamp: '2026-10-28T10:00:00.000Z', staffId: 'u-super', tillId: 'a',
    });
    await waitFor(() => orders.length >= 1);
    await waitFor(() => products.find(p => p.id === prodId)?.stock === 7);
    assert.equal(orders[0].total, 3.6);
});
await test('ordini ordinati per timestamp decrescente (orderBy lato server)', async () => {
    await BarService.addOrder({ items: [], total: 1, timestamp: '2026-10-29T10:00:00.000Z', staffId: 'u-super', tillId: 'a' });
    await BarService.addOrder({ items: [], total: 2, timestamp: '2026-10-27T10:00:00.000Z', staffId: 'u-super', tillId: 'a' });
    await waitFor(() => orders.length >= 3);
    assert.deepEqual(orders.map(o => o.timestamp), ['2026-10-29T10:00:00.000Z', '2026-10-28T10:00:00.000Z', '2026-10-27T10:00:00.000Z']);
});
await test('soft delete ordine (update con campi extra)', async () => {
    await BarService.deleteOrder(orders[0].id, 'Tester');
    const o = await waitFor(() => orders.find(x => x.isDeleted));
    assert.equal(o.deletedBy, 'Tester');
});
await test('impostazioni (settings/doc) : set + listener documento', async () => {
    let colors: any;
    const u = BarService.subscribeToTillColors(c => { colors = c; });
    await BarService.updateTillColors({ a: '#ff0000' } as any);
    await waitFor(() => colors?.a === '#ff0000');
    await BarService.updateTillColors({ a: '#00ff00', b: '#0000ff' } as any);
    await waitFor(() => colors?.b === '#0000ff' && colors?.a === '#00ff00');
    u();
});

// --- Tombola di Natale -------------------------------------------------------------
let tConfig: any, tTickets: any[] = [];
unsubs.push(TombolaService.subscribeToConfig(c => { tConfig = c; }));
unsubs.push(TombolaService.subscribeToTickets(t => { tTickets = t; }));

await test('tombola: configurazione predefinita se assente', async () => {
    await waitFor(() => tConfig && tConfig.status === 'pending');
    assert.equal(tConfig.prizes.length, 6);
    assert.equal(tConfig.salesOpen, false);
});
await test('tombola: vendite chiuse -> la cassa non genera cartelle', async () => {
    await assert.rejects(TombolaService.createTicketsForOrder({ orderId: 'o-x', playerId: 'u-std', playerName: 'Mario', singles: 1, series: 0 }), /chiuse/);
});
await test('tombola: cartelle comprate in cassa (singole + serie) collegate allo scontrino', async () => {
    await TombolaService.updateConfig({ visible: true, salesOpen: true, ticketPriceSingle: 1, ticketPriceBundle: 5 });
    await waitFor(() => tConfig.salesOpen === true);
    await TombolaService.createTicketsForOrder({ orderId: 'o-1', playerId: 'u-std', playerName: 'Mario', singles: 2, series: 1 });
    await waitFor(() => tTickets.length === 8);
    const serie = tTickets.filter(t => t.serieId);
    assert.equal(new Set(serie.flatMap(t => t.numbers)).size, 90);
    for (const t of tTickets) { assert.equal(t.rows.length, 3); t.rows.forEach((r: number[]) => assert.equal(r.length, 5)); assert.equal(t.orderId, 'o-1'); }
});
await test('tombola: scontrino annullato -> cartelle rimosse', async () => {
    await TombolaService.createTicketsForOrder({ orderId: 'o-2', playerId: 'u-free', playerName: 'Libero', singles: 1, series: 0 });
    await waitFor(() => tTickets.length === 9);
    await TombolaService.removeTicketsForOrders(['o-2']);
    await waitFor(() => tTickets.length === 8);
});
await test('tombola: avvio, estrazione casuale e scelta (sacchetto), annulla ultimo', async () => {
    await TombolaService.startGame();
    await waitFor(() => tConfig.status === 'active' && tConfig.salesOpen === false);
    await TombolaService.extract(42);
    await assert.rejects(TombolaService.extract(42), /già uscito/);
    for (let i = 0; i < 10; i++) await TombolaService.extract();
    await waitFor(() => tConfig.extractedNumbers.length === 11);
    assert.equal(new Set(tConfig.extractedNumbers).size, 11);
    await TombolaService.undoLast();
    await waitFor(() => tConfig.extractedNumbers.length === 10);
});
await test('tombola: premio in contanti -> uscita dalla cassa bar, una volta sola', async () => {
    const w = [{ ticketId: 't1', playerId: 'u-std', playerName: 'Mario' }];
    await TombolaService.payPrize({ prizeId: 'ambo', method: 'cash', amount: 1.2, share: 1.2, winners: w, title: 'Tombola' });
    await waitFor(() => tConfig.paidPrizes.includes('ambo') && tConfig.prizePayments.ambo === 'cash');
    await waitFor(() => cash.some(c => /Ambo: Mario/.test(c.reason) && c.type === 'withdrawal' && c.amount === 1.2));
    await assert.rejects(TombolaService.payPrize({ prizeId: 'ambo', method: 'credit', amount: 1.2, share: 1.2, winners: w, title: 'Tombola' }), /già consegnato/);
});
await test('tombola: premio come credito bar (pari merito) -> credito a ciascuno, nessuna uscita di cassa', async () => {
    const before = cash.length;
    let credits: any[] = [];
    const u = CreditService.subscribe(c => { credits = c; });
    const w = [{ ticketId: 't2', playerId: 'u-std', playerName: 'Mario' }, { ticketId: 't3', playerId: 'u-free', playerName: 'Libero' }];
    await TombolaService.payPrize({ prizeId: 'terno', method: 'credit', amount: 3, share: 1.5, winners: w, title: 'Tombola' });
    await waitFor(() => credits.length === 2);
    assert.deepEqual(creditBalances(credits), { 'u-std': 1.5, 'u-free': 1.5 });
    assert.equal(cash.length, before);
    // acquisto al bar con il credito: scontrino al netto + movimento negativo
    const id = await BarService.addOrder({ items: [], total: 0.5, creditUsed: 1, timestamp: new Date().toISOString(), staffId: 'u-std', staffName: 'Mario', tillId: 'TA' });
    await waitFor(() => creditBalances(credits)['u-std'] === 0.5);
    // scontrino annullato -> credito restituito
    await CreditService.restoreForOrders([{ id: id as string, staffId: 'u-std', staffName: 'Mario', creditUsed: 1 }]);
    await waitFor(() => creditBalances(credits)['u-std'] === 1.5);
    u();
});
await test('tombola: premio già pagato in contanti convertito in credito (uscita annullata, una volta sola)', async () => {
    let credits: any[] = [];
    const u = CreditService.subscribe(c => { credits = c; });
    await waitFor(() => credits.length > 0);
    const before = creditBalances(credits)['u-std'] || 0;
    const args = { gameId: 'config', prizeId: 'ambo' as const, title: 'Tombola', credits: [{ key: 'tombola_ambo_t1', staffId: 'u-std', staffName: 'Mario', amount: 1.2 }], cashReason: 'Tombola – Ambo: Mario' };
    const r = await TombolaService.convertPrizeToCredit(args);
    assert.equal(r.cashReversed, true);
    await waitFor(() => Math.abs((creditBalances(credits)['u-std'] || 0) - (before + 1.2)) < 1e-9);
    await waitFor(() => cash.some(c => c.reason === 'Tombola – Ambo: Mario' && c.isDeleted === true));
    await waitFor(() => tConfig.prizePayments.ambo === 'credit');
    await assert.rejects(TombolaService.convertPrizeToCredit(args), /già accreditato/);
    u();
});
await test('tombola: premio di una partita archiviata convertito in credito', async () => {
    await db.collection('tombola').doc('storico_test').set({ title: 'Natale 2025', winners: [{ prize: 'Cinquina', amount: 2, winners: ['Mario Rossi'] }] });
    await db.collection('cash_movements').add({ amount: 2, reason: 'Natale 2025 – Cinquina: Mario Rossi', type: 'withdrawal', category: 'bar', timestamp: new Date().toISOString() });
    const args = { gameId: 'storico_test', prizeId: 'cinquina' as const, title: 'Natale 2025', credits: [{ key: 'tombola_storico_test_cinquina_0', staffId: 'u-std', staffName: 'Mario Rossi', amount: 2 }], cashReason: 'Natale 2025 – Cinquina: Mario Rossi' };
    const r = await TombolaService.convertPrizeToCredit(args);
    assert.equal(r.cashReversed, true);
    const g = await db.collection('tombola').doc('storico_test').get();
    assert.deepEqual(g.data()!.creditedPrizes, ['cinquina']);
    await assert.rejects(TombolaService.convertPrizeToCredit(args), /già accreditato/);
});
await test('tombola: nuova partita azzera cartelle e numeri, salva lo storico', async () => {
    await TombolaService.endGame();
    await TombolaService.newGame({ title: 'Tombola' });
    await waitFor(() => tTickets.length === 0 && tConfig.status === 'pending' && tConfig.extractedNumbers.length === 0);
    const hist = await db.collection('tombola').get();
    assert.ok(hist.docs.some(d => d.id.startsWith('storico_')));
});

// --- Analotto ----------------------------------------------------------------------
let aConfig: any, aBets: any[] = [];
unsubs.push(AnalottoService.subscribeToConfig(c => { aConfig = c; }));
unsubs.push(AnalottoService.subscribeToBets(b => { aBets = b; }));
await test('analotto: config iniziale + giocata (transazione set/merge)', async () => {
    await waitFor(() => aConfig && aConfig.jackpot === 0);
    await AnalottoService.placeBet({ playerId: 'u-std', playerName: 'Mario', amount: 5, numbers: [1, 2], wheels: ['APS'], status: 'active' } as any);
    await waitFor(() => aBets.length === 1 && aConfig.jackpot === 4);
    assert.ok(aBets[0].timestamp);
});
await test('analotto: estrazione e trasferimento fondi', async () => {
    await AnalottoService.runExtraction();
    await AnalottoService.transferFunds(4);
    await waitFor(() => aConfig.jackpot === 0 && aConfig.lastExtraction);
    assert.ok(cash.some(c => c.reason === 'Versamento utile Analotto'));
});

// --- Promemoria: arrayUnion/arrayRemove -----------------------------------------------
let reminders: any[] = [];
unsubs.push(ReminderService.subscribeToReminders(r => { reminders = r; }));
await test('promemoria: undefined rimossi + toggle completamento (arrayUnion/Remove)', async () => {
    await ReminderService.addReminder({ title: 'Controllo estintori', frequency: 'daily', description: undefined } as any);
    const r = await waitFor(() => reminders[0]);
    assert.equal('description' in r, false);
    await ReminderService.toggleCompletion(r.id, '2026-10-28', r.completedDates);
    await waitFor(() => reminders[0].completedDates.includes('2026-10-28'));
    await ReminderService.toggleCompletion(r.id, '2026-10-28', ['2026-10-28']);
    await waitFor(() => reminders[0].completedDates.length === 0);
});

// --- Interventi (orderBy + limit + where) ------------------------------------------------
let interventions: any[] = [];
unsubs.push(InterventionService.subscribeToInterventions(i => { interventions = i; }));
await test('interventi: ordinamento data+ora uscita lato client sui dati del server', async () => {
    await InterventionService.addIntervention({ date: '2026-10-01', exitTime: '10:00' } as any);
    await InterventionService.addIntervention({ date: '2026-10-01', exitTime: '12:00' } as any);
    await InterventionService.addIntervention({ date: '2026-09-30', exitTime: '23:00' } as any);
    await waitFor(() => interventions.length === 3);
    assert.deepEqual(interventions.map(i => i.exitTime), ['12:00', '10:00', '23:00']);
});

// --- Staff: nessuna password esposta ----------------------------------------------------------
await test('lista staff via listener: nessuna password, solo hasPassword', async () => {
    let staff: any[] = [];
    const u = BarService.subscribeToStaff(s => { staff = s; });
    await waitFor(() => staff.length >= 6);
    assert.ok(staff.every(s => !('password' in s)));
    assert.ok(staff.find(s => s.id === 'u-super').hasPassword === true);
    u();
});

// --- Sessione scaduta: il poller segnala 401 ---------------------------------------------------
await test('sessione invalidata altrove -> onUnauthorized scatta', async () => {
    let fired = false;
    const off = AuthApi.onUnauthorized(() => { fired = true; });
    // un secondo "browser" fa logout con lo stesso cookie
    const other = cookieFetch(); other.cookie = jar.cookie;
    await other.f(URL_BASE + '?action=auth.logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    await waitFor(() => fired, 5000);
    off();
});

unsubs.forEach(u => u());
__stopSync();
console.log(results.join('\n'));
console.log(`\n${results.length - failed}/${results.length} test superati`);
process.exit(failed ? 1 : 0);
