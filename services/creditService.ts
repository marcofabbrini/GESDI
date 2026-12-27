import { db } from '../lib/db';
import { BarCreditEntry } from '../types';

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Saldo del credito bar per persona. */
export function creditBalances(entries: BarCreditEntry[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const e of entries) out[e.staffId] = round2((out[e.staffId] || 0) + (Number(e.amount) || 0));
    return out;
}

export const CreditService = {
    subscribe: (onUpdate: (entries: BarCreditEntry[]) => void) => {
        return db.collection('bar_credits').orderBy('timestamp', 'desc').onSnapshot((snap) => {
            onUpdate(snap.docs.map(d => ({ ...d.data(), id: d.id } as BarCreditEntry)));
        });
    },

    /** Scontrini annullati: restituisce il credito usato. */
    restoreForOrders: async (orders: { id: string; staffId: string; staffName?: string; creditUsed?: number }[]) => {
        const withCredit = orders.filter(o => (o.creditUsed || 0) > 0);
        if (withCredit.length === 0) return;
        const batch = db.batch();
        for (const o of withCredit) {
            batch.set(db.collection('bar_credits').doc(`storno_${o.id}`), {
                staffId: o.staffId, staffName: o.staffName || '', amount: round2(o.creditUsed!),
                reason: 'Storno scontrino annullato', source: 'storno', orderId: o.id, timestamp: new Date().toISOString(),
            });
        }
        await batch.commit();
    },
};
