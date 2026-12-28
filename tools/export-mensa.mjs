#!/usr/bin/env node
/**
 * Prepara il file con i dati della vecchia app della mensa, da caricare in GESDI (Mensa → Importa dalla vecchia app).
 * Legge soltanto: sulla vecchia app non scrive nulla. Password, email e telefoni non vengono copiati.
 *
 *   node tools/export-mensa.mjs --project <progetto Firebase> --api-key <chiave web> [--token <token>] [--out mensa.json]
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { fetchCollection } from './migrate-firestore.mjs';

const FUND = 'SHIFT_FUND', CARD = 'TESSERA_TURNO';
/** Nella vecchia app le sostituzioni sono utenti finti: in GESDI sono righe del turnario. */
const SUBSTITUTES = { SOSTITUZIONE: 'sub_1', '2_SOSTITUZIONE': 'sub_2' };
const cents = (n) => Math.round(n * 100) / 100;

export function buildExport({ users, expenses, fund_movements: movements, attendance, settings }, now = new Date()) {
    const cfg = settings.find((s) => s.id === 'config')?.data ?? {};
    const present = attendance.map((a) => a.data).filter((a) => a.isPresent);
    const payers = new Set(expenses.flatMap((e) => e.data.splits ?? []).map((s) => s.userId));
    const people = users
        .filter((u) => u.id !== CARD && !SUBSTITUTES[u.id])
        .filter((u) => u.data.voucherBalance || payers.has(u.id) || present.some((a) => a.userId === u.id))
        .map((u) => ({
            id: u.id, name: `${u.data.name ?? ''} ${u.data.surname ?? ''}`.trim(), vouchers: u.data.voucherBalance ?? 0,
        }));
    const audit = (d) => (d.isCancelled ? { isCancelled: true, cancelledBy: d.cancelledBy ?? '', cancelledAt: d.cancelledAt ?? '' } : {});
    return {
        format: 'gesdi-mensa-1',
        exportedAt: now.toISOString(),
        lastPresence: present.map((a) => a.date).sort().at(-1) ?? null,
        voucherValue: cfg.voucherValue ?? 7,
        cash: cents(cfg.shiftFundBalance ?? 0),
        cardVouchers: users.find((u) => u.id === CARD)?.data.voucherBalance ?? 0,
        people,
        expenses: expenses.map(({ id, data: d, createTime }) => {
            const paid = {};
            let fundAmount = 0, fundVouchers = 0;
            for (const s of d.splits ?? []) {
                if (s.userId === FUND) fundAmount += s.amountContributed;
                else if (s.userId === CARD) fundVouchers += s.vouchersUsed;
                else paid[s.userId] = cents((paid[s.userId] ?? 0) + s.amountContributed);
            }
            return {
                id, date: d.date.slice(0, 10), amount: d.amount, description: d.description || 'Spesa', items: d.items ?? [],
                splits: Object.entries(paid).filter(([, amount]) => amount > 0).map(([personId, amount]) => ({ personId, amount })),
                fundAmount: cents(fundAmount), fundVouchers,
                participants: [...new Set(present.filter((a) => a.date === d.date.slice(0, 10)).map((a) => SUBSTITUTES[a.userId] ?? a.userId))],
                by: d.createdByName ?? '', createdAt: createTime ?? `${d.date.slice(0, 10)}T12:00:00Z`, ...audit(d),
                receipts: (d.imageUrls?.length ? d.imageUrls : [d.imageUrl]).filter(Boolean),
            };
        }),
        movements: movements.map(({ id, data: d }) => ({
            id, date: d.date, amount: cents(d.amount), type: d.type, description: d.description ?? '', by: d.createdByName ?? d.userName ?? '', ...audit(d),
        })),
    };
}

async function main() {
    const arg = (k) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : ''; };
    const project = arg('project'), apiKey = arg('api-key'), token = arg('token');
    if (!project || !(apiKey || token)) { console.error('Servono --project e --api-key (o --token).'); process.exit(1); }
    const base = process.env.FIRESTORE_BASE || 'https://firestore.googleapis.com';
    const names = ['users', 'expenses', 'fund_movements', 'attendance', 'settings'];
    const docs = await Promise.all(names.map((collection) => fetchCollection({ base, project, apiKey, token, collection })));
    const out = buildExport(Object.fromEntries(names.map((n, i) => [n, docs[i]])));
    const file = resolve(arg('out') || 'mensa.json');
    writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
    console.log(`${file}: ${out.people.length} persone, ${out.expenses.length} spese, ${out.movements.length} movimenti, ultima presenza ${out.lastPresence}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main().catch((e) => { console.error('Errore:', e.message); process.exit(1); });
}
