import { db } from '../lib/db';
import { TombolaConfig, TombolaPrizeId, TombolaTicket } from '../types';
import { DEFAULT_CONFIG, generateSerie, generateSingle, normalizeConfig, PRIZE_LABELS } from '../utils/tombola';

const configRef = () => db.collection('tombola').doc('config');

/** Prodotti "virtuali" venduti in cassa: non hanno scorte. */
export const TOMBOLA_SINGLE_ID = 'TOMBOLA_CARTELLA';
export const TOMBOLA_SERIE_ID = 'TOMBOLA_SERIE';
export const isTombolaProductId = (id?: string) => id === TOMBOLA_SINGLE_ID || id === TOMBOLA_SERIE_ID;

export const TombolaService = {
    subscribeToConfig: (onUpdate: (config: TombolaConfig) => void) => {
        return configRef().onSnapshot((snapshot) => {
            if (snapshot.exists) {
                onUpdate(normalizeConfig(snapshot.data() as Partial<TombolaConfig>));
            } else {
                onUpdate(normalizeConfig(DEFAULT_CONFIG));
            }
        });
    },

    subscribeToTickets: (onUpdate: (tickets: TombolaTicket[]) => void) => {
        return db.collection('tombola_tickets').onSnapshot((snapshot) => {
            onUpdate(snapshot.docs.map(d => ({ ...d.data(), id: d.id } as TombolaTicket)));
        });
    },

    /**
     * Cartelle acquistate in cassa: vengono generate a nome della persona e collegate allo
     * scontrino (l'importo è già nello scontrino, quindi qui non si muove denaro).
     */
    createTicketsForOrder: async (params: { orderId?: string; playerId: string; playerName: string; singles: number; series: number; }) => {
        const { orderId, playerId, playerName, singles, series } = params;
        if (singles <= 0 && series <= 0) return;
        await db.runTransaction(async (t) => {
            const snap = await t.get(configRef());
            const cfg = normalizeConfig(snap.exists ? (snap.data() as TombolaConfig) : DEFAULT_CONFIG);
            if (cfg.status !== 'pending' || !cfg.salesOpen || !cfg.visible) throw new Error('Le vendite delle cartelle sono chiuse.');
            const now = new Date().toISOString();
            const base = { playerId, playerName, purchaseTime: now, ...(orderId ? { orderId } : {}) };
            for (let s = 0; s < series; s++) {
                const serieId = `S${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
                const price = Math.round((cfg.ticketPriceBundle / 6) * 10000) / 10000;
                for (const rows of generateSerie()) {
                    t.set(db.collection('tombola_tickets').doc(), { ...base, rows, numbers: rows.flat().sort((a, b) => a - b), serieId, pricePaid: price });
                }
            }
            for (let i = 0; i < singles; i++) {
                const rows = generateSingle();
                t.set(db.collection('tombola_tickets').doc(), { ...base, rows, numbers: rows.flat().sort((a, b) => a - b), pricePaid: cfg.ticketPriceSingle });
            }
        });
    },

    /** Scontrini annullati: tolgono le cartelle collegate (solo prima dell'inizio della partita). */
    removeTicketsForOrders: async (orderIds: string[]) => {
        for (const orderId of orderIds) {
            const snap = await db.collection('tombola_tickets').where('orderId', '==', orderId).get();
            if (snap.empty) continue;
            const cfgSnap = await configRef().get();
            const cfg = normalizeConfig(cfgSnap.exists ? (cfgSnap.data() as TombolaConfig) : DEFAULT_CONFIG);
            if (cfg.status !== 'pending') continue;
            const batch = db.batch();
            snap.docs.forEach(d => batch.delete(d.ref));
            await batch.commit();
        }
    },

    /** Revoca una cartella con rimborso dalla cassa bar (solo prima dell'inizio). */
    refundTicket: async (ticket: TombolaTicket) => {
        await db.runTransaction(async (t) => {
            const snap = await t.get(configRef());
            const cfg = normalizeConfig(snap.data() as TombolaConfig);
            if (cfg.status !== 'pending') throw new Error('Impossibile annullare cartelle a gioco iniziato.');
            const ref = db.collection('tombola_tickets').doc(ticket.id);
            const tSnap = await t.get(ref);
            if (!tSnap.exists) throw new Error('Cartella non trovata');
            const amount = typeof ticket.pricePaid === 'number' ? ticket.pricePaid : cfg.ticketPriceSingle;
            t.delete(ref);
            t.set(db.collection('cash_movements').doc(), {
                amount: Math.round(amount * 100) / 100, reason: `Rimborso cartella tombola (${ticket.playerName})`,
                timestamp: new Date().toISOString(), type: 'withdrawal', category: 'bar',
            });
        });
    },

    updateConfig: async (cfg: Partial<TombolaConfig>) => {
        const { jackpot, ...rest } = cfg as TombolaConfig;
        await configRef().set(rest, { merge: true });
    },

    startGame: async () => {
        await configRef().set({
            status: 'active', salesOpen: false, extractedNumbers: [], paidPrizes: [],
            gameStartTime: new Date().toISOString(), lastExtraction: new Date().toISOString(),
            autoRunning: false,
        }, { merge: true });
    },

    /** Estrae un numero: casuale, oppure quello scelto (modalità sacchetto). */
    extract: async (chosen?: number, minIntervalMs = 0) => {
        await db.runTransaction(async (t) => {
            const snap = await t.get(configRef());
            const cfg = normalizeConfig(snap.data() as TombolaConfig);
            if (cfg.status !== 'active') throw new Error('La partita non è in corso.');
            const done = cfg.extractedNumbers;
            if (done.length >= 90) return;
            // Più dispositivi in automatico: evita estrazioni doppie ravvicinate.
            if (minIntervalMs > 0 && cfg.lastExtraction && Date.now() - new Date(cfg.lastExtraction).getTime() < minIntervalMs) return;
            let n: number;
            if (chosen !== undefined) {
                if (!Number.isInteger(chosen) || chosen < 1 || chosen > 90) throw new Error('Numero non valido.');
                if (done.includes(chosen)) throw new Error(`Il ${chosen} è già uscito.`);
                n = chosen;
            } else {
                const left = Array.from({ length: 90 }, (_, i) => i + 1).filter(x => !done.includes(x));
                n = left[Math.floor(Math.random() * left.length)];
            }
            t.update(configRef(), { extractedNumbers: [...done, n], lastExtraction: new Date().toISOString() });
        });
    },

    /** Toglie l'ultimo numero (errore di inserimento). */
    undoLast: async () => {
        await db.runTransaction(async (t) => {
            const snap = await t.get(configRef());
            const cfg = normalizeConfig(snap.data() as TombolaConfig);
            if (cfg.status !== 'active' || cfg.extractedNumbers.length === 0) return;
            t.update(configRef(), { extractedNumbers: cfg.extractedNumbers.slice(0, -1), lastExtraction: new Date().toISOString() });
        });
    },

    endGame: async () => {
        await configRef().set({ status: 'completed', autoRunning: false }, { merge: true });
    },

    /**
     * Consegna di un premio.
     * - credit: il valore va come CREDITO BAR a ciascun vincitore (quota a pari merito), da spendere in cassa;
     * - cash: uscita in contanti dalla cassa bar;
     * - item: premio in natura, si registra solo la consegna.
     * Il premio risulta consegnato una sola volta, qualunque sia il modo.
     */
    payPrize: async (params: { prizeId: TombolaPrizeId; method: 'credit' | 'cash' | 'item'; amount: number; share: number; winners: { ticketId: string; playerId: string; playerName: string }[]; title: string }) => {
        const { prizeId, method, amount, share, winners, title } = params;
        await db.runTransaction(async (t) => {
            const snap = await t.get(configRef());
            const cfg = normalizeConfig(snap.data() as TombolaConfig);
            if (cfg.paidPrizes!.includes(prizeId)) throw new Error('Premio già consegnato.');
            const now = new Date().toISOString();
            const label = `${title} – ${PRIZE_LABELS[prizeId]}`;
            if (method === 'cash' && amount > 0) {
                t.set(db.collection('cash_movements').doc(), {
                    amount: Math.round(amount * 100) / 100,
                    reason: `${label}: ${winners.map(w => w.playerName).join(', ')}`,
                    timestamp: now, type: 'withdrawal', category: 'bar',
                });
            }
            if (method === 'credit' && share > 0) {
                for (const w of winners) {
                    t.set(db.collection('bar_credits').doc(`tombola_${prizeId}_${w.ticketId}`), {
                        staffId: w.playerId, staffName: w.playerName, amount: Math.round(share * 100) / 100,
                        reason: label, source: 'tombola', timestamp: now,
                    });
                }
            }
            t.update(configRef(), {
                paidPrizes: [...cfg.paidPrizes!, prizeId],
                prizePayments: { ...(cfg.prizePayments || {}), [prizeId]: method },
            });
        });
    },

    /**
     * Converte in CREDITO BAR un premio già segnato come consegnato in contanti (prima che esistesse il credito),
     * della partita corrente (gameId = 'config') o di una partita archiviata (gameId = 'storico_...').
     * L'uscita di cassa registrata alla consegna viene annullata, così il denaro resta al bar e si spende come credito.
     * Gli accrediti hanno id fissi: ripetere l'operazione non accredita due volte.
     */
    convertPrizeToCredit: async (params: {
        gameId: string; prizeId: TombolaPrizeId; title: string;
        credits: { key: string; staffId: string; staffName: string; amount: number }[];
        cashReason?: string;
    }) => {
        const { gameId, prizeId, title, credits, cashReason } = params;
        if (credits.length === 0) throw new Error('Nessun vincitore da accreditare.');
        // Uscita in contanti registrata alla consegna (stesso testo usato da payPrize).
        const cashSnap = cashReason ? await db.collection('cash_movements').where('reason', '==', cashReason).get() : null;
        const cashDoc = cashSnap?.docs.find(d => { const m = d.data() as any; return m.type === 'withdrawal' && !m.isDeleted; });
        const gameRef = db.collection('tombola').doc(gameId);
        await db.runTransaction(async (t) => {
            const snap = await t.get(gameRef);
            if (!snap.exists) throw new Error('Partita non trovata.');
            const g = snap.data() as any;
            const already = gameId === 'config' ? g.prizePayments?.[prizeId] === 'credit' : (g.creditedPrizes || []).includes(prizeId);
            if (already) throw new Error('Premio già accreditato come credito.');
            const now = new Date().toISOString();
            for (const c of credits) {
                if (!(c.amount > 0)) continue;
                t.set(db.collection('bar_credits').doc(c.key), {
                    staffId: c.staffId, staffName: c.staffName, amount: Math.round(c.amount * 100) / 100,
                    reason: `${title} – ${PRIZE_LABELS[prizeId]} (convertito in credito)`, source: 'tombola', timestamp: now,
                });
            }
            if (cashDoc) {
                t.update(db.collection('cash_movements').doc(cashDoc.id), { isDeleted: true, deletedBy: 'Premio convertito in credito bar', deletedAt: now });
            }
            if (gameId === 'config') {
                t.update(gameRef, {
                    paidPrizes: Array.from(new Set([...(g.paidPrizes || []), prizeId])),
                    prizePayments: { ...(g.prizePayments || {}), [prizeId]: 'credit' },
                });
            } else {
                t.update(gameRef, { creditedPrizes: [...(g.creditedPrizes || []), prizeId] });
            }
        });
        return { cashReversed: !!cashDoc };
    },

    /** Partite archiviate (riepiloghi salvati da "Prepara nuova partita"). */
    subscribeToArchive: (onUpdate: (games: any[]) => void) => {
        return db.collection('tombola').onSnapshot((snap) => {
            onUpdate(snap.docs.filter(d => d.id.startsWith('storico_')).map(d => ({ ...d.data(), id: d.id })));
        });
    },

    /** Nuova partita: salva un riepilogo, cancella cartelle e numeri, mantiene prezzi e premi. */
    newGame: async (summary: Record<string, unknown>) => {
        const tickets = await db.collection('tombola_tickets').get();
        await db.collection('tombola').doc(`storico_${Date.now()}`).set({ ...summary, archivedAt: new Date().toISOString() });
        const refs = tickets.docs.map(d => d.ref);
        for (let i = 0; i < refs.length; i += 200) {
            const batch = db.batch();
            refs.slice(i, i + 200).forEach(r => batch.delete(r));
            await batch.commit();
        }
        await configRef().set({
            status: 'pending', salesOpen: false, extractedNumbers: [], paidPrizes: [],
            gameStartTime: null, lastExtraction: '', autoRunning: false,
        }, { merge: true });
    },
};
