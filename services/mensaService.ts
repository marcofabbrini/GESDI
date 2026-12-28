import { useEffect, useState } from 'react';
import { apiAction, apiCall, db } from '../lib/db';
import type { MensaAccess, MensaCard, MensaExpense, MensaMovement, MensaSettings, Shift } from '../types';

/**
 * Mensa di turno. I dati letti sono sempre e solo quelli del turno dell'utente collegato: li sceglie il server.
 * Le modifiche passano dalle azioni mensa.*, che aggiornano spese, buoni e cassa in un colpo solo.
 */
type Params = Record<string, unknown>;
const act = (op: string, params: Params = {}) => apiAction('mensa.' + op, params);

export interface ReceiptData { amount: number; description: string; items: string[] }
export interface NewExpense {
    date: string; amount: number; description: string; items: string[];
    splits: { personId: string; amount: number }[];
    /** Buoni della cassa turno usati per la differenza; il resto sono contanti. */
    fundVouchers: number;
    participants: string[];
    /** Foto JPEG (data URL). */
    receipts: string[];
}
export interface ImportData {
    expenses: Record<string, unknown>[];
    movements: Record<string, unknown>[];
    opening: { startDate: string; voucherValue: number; cash: number; vouchers: number; cards: { personId: string; due: number }[] };
}
/** Perché la mensa non è disponibile per l'utente: null = lo è. */
export type MensaBlock = 'password' | 'sede' | 'shift' | 'cashbox' | null;

export const MensaService = {
    info: () => apiCall<{ shift: Shift | null; reason: MensaBlock }>('mensa.info'),
    requestAccess: () => act('access.request'),
    setAccess: (shift: Shift, active: boolean) => act('access.set', { shift, active }),

    addExpense: (e: NewExpense) => act('expense.add', e as unknown as Params),
    cancelExpense: (id: string) => act('expense.cancel', { id }),
    updateExpense: (id: string, data: { date: string; amount: number; description: string }) => act('expense.update', { id, ...data }),
    deleteExpense: (id: string) => act('expense.delete', { id }),

    addMovement: (type: 'DEPOSIT' | 'WITHDRAWAL', amount: number, description: string) => act('movement.add', { type, amount, description }),
    cancelMovement: (id: string) => act('movement.cancel', { id }),
    deleteMovement: (id: string) => act('movement.delete', { id }),
    /** Primo avvio: contanti e buoni che ci sono in cassa. */
    openFund: (balance: number, vouchers: number) => act('fund.open', { balance, vouchers }),
    adjustFund: (balance: number, vouchers: number) => act('fund.adjust', { balance, vouchers }),
    /** Pagamento di fine mese: buoni e contanti lasciati in cassa turno. */
    addPayment: (personId: string, month: string, vouchers: number, cash: number) => act('payment.add', { personId, month, vouchers, cash }),

    saveVoucherValue: (voucherValue: number) => act('settings', { voucherValue }),
    /** Quanto deve ancora versare una persona, in euro. */
    saveCard: (personId: string, due: number) => act('card', { personId, due }),

    /** Porta nel turno i dati della vecchia app (solo Super Admin). Ripetibile finché il turno non registra qualcosa di suo. */
    async importOld(d: ImportData, onProgress: (done: number, total: number) => void): Promise<void> {
        await apiCall('mensa.import.begin');
        await apiCall('mensa.import.history', { movements: d.movements });
        for (let i = 0; i < d.expenses.length; i++) {
            onProgress(i, d.expenses.length);
            await apiCall('mensa.import.history', { expenses: [d.expenses[i]] });
        }
        await act('import.finish', d.opening as unknown as Params);
    },

    readReceipt: (image: string) => apiCall<ReceiptData>('mensa.receipt.read', { image }),
    /** Le foto si scaricano solo quando si apre la spesa. */
    async receipts(e: MensaExpense): Promise<string[]> {
        const docs = await Promise.all(Array.from({ length: e.receipts || 0 }, (_, i) => db.collection('mensa_receipts').doc(`${e.id}_${i}`).get()));
        return docs.map(d => d.data()?.image as string).filter(Boolean);
    },
};

/** Stato di attivazione dei quattro turni (null = non ancora caricato). */
export function useMensaAccess(enabled: boolean): Partial<Record<Shift, MensaAccess>> | null {
    const [access, setAccess] = useState<Partial<Record<Shift, MensaAccess>> | null>(null);
    useEffect(() => {
        if (!enabled) { setAccess(null); return; }
        return db.collection('mensa_access').onSnapshot(s => {
            const all: Partial<Record<Shift, MensaAccess>> = {};
            s.docs.forEach(d => { all[d.id as Shift] = d.data() as MensaAccess; });
            setAccess(all);
        });
    }, [enabled]);
    return access;
}

export interface MensaData {
    settings: MensaSettings;
    cards: Record<string, MensaCard>;
    expenses: MensaExpense[];
    movements: MensaMovement[];
}

/** Dati della mensa del proprio turno. Da usare solo quando la mensa è attiva. */
export function useMensaData(): MensaData | null {
    const [settings, setSettings] = useState<MensaSettings | null>(null);
    const [cards, setCards] = useState<Record<string, MensaCard> | null>(null);
    const [expenses, setExpenses] = useState<MensaExpense[] | null>(null);
    const [movements, setMovements] = useState<MensaMovement[] | null>(null);
    useEffect(() => {
        const stops = [
            db.collection('mensa_settings').doc('config').onSnapshot(s => setSettings({ voucherValue: 7, fundBalance: 0, fundVouchers: 0, ...s.data() })),
            db.collection('mensa_cards').onSnapshot(s => setCards(Object.fromEntries(s.docs.map(d => [d.id, d.data() as MensaCard])))),
            db.collection('mensa_expenses').onSnapshot(s => setExpenses(
                s.docs.map(d => ({ ...d.data(), id: d.id }) as MensaExpense)
                    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt)))),
            db.collection('mensa_movements').onSnapshot(s => setMovements(
                s.docs.map(d => ({ ...d.data(), id: d.id }) as MensaMovement).sort((a, b) => b.date.localeCompare(a.date)))),
        ];
        return () => stops.forEach(stop => stop());
    }, []);
    return settings && cards && expenses && movements ? { settings, cards, expenses, movements } : null;
}
