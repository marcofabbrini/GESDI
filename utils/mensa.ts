import type { AttendanceRecord, AttendanceStatus, MensaCard, MensaExpense, MensaMovement, MensaSettings, Order, Shift, StaffMember } from '../types';
import { VVF_GRADES } from '../constants';
import { isCashbox } from './staff';

/** Righe "Sostituzione" del turnario: chi non è del turno non ha un conto, il suo buono va sulla tessera della cassa. */
const SUBSTITUTES = ['sub_1', 'sub_2', 'sub_3'];
/** Stati che valgono come presenza. Stesso elenco sul server: Mensa::PRESENT. */
const PRESENT: AttendanceStatus[] = ['present', 'substitution', 'sub1', 'sub2', 'sub3'];

export interface MensaPerson { id: string; name: string; isSubstitute?: boolean }

const isPresent = (rec: AttendanceRecord, id: string): boolean => {
    const status = rec.attendanceDetails?.[id];
    return status ? PRESENT.includes(status) : (rec.presentStaffIds ?? []).includes(id);
};

/** Presenze del turnario di un turno. */
export const shiftRecords = (records: AttendanceRecord[], shift: Shift) =>
    records.filter(r => r.tillId === 'T' + shift.toUpperCase());

/** Persone del turno, dal grado più alto. */
export const shiftPeople = (staff: StaffMember[], shift: Shift): StaffMember[] => {
    const rank = (s: StaffMember) => VVF_GRADES.findIndex(g => g.id === s.grade);
    return staff.filter(s => (s.shift ?? '').toLowerCase() === shift && !isCashbox(s))
        .sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
};

/** Tutti i conti del turno: persone e chi ha cambiato turno (resta finché ha un saldo aperto). */
export const accountHolders = (people: StaffMember[], cards: Record<string, MensaCard>): (MensaPerson & { isFormer?: boolean })[] => [
    ...people.map(p => ({ id: p.id, name: p.name })),
    ...Object.entries(cards).filter(([id]) => !people.some(p => p.id === id))
        .map(([id, c]) => ({ id, name: `${c.name} (non più nel turno)`, isFormer: true })),
];

/** Chi risulta presente nel turnario, sostituzioni comprese. */
export const presentPeople = (rec: AttendanceRecord | undefined, people: StaffMember[]): MensaPerson[] => {
    if (!rec) return [];
    return [
        ...people.filter(p => isPresent(rec, p.id)).map(p => ({ id: p.id, name: p.name })),
        ...SUBSTITUTES.filter(id => isPresent(rec, id)).map((id, i) => ({
            id, name: rec.substitutionNames?.[id]?.trim() || `Sostituzione ${i + 1}`, isSubstitute: true,
        })),
    ];
};

export const cents = (n: number) => Math.round(n * 100) / 100;

/** Valore del buono in un certo giorno. Stessa regola sul server: Mensa::valueOn. */
const valueOn = (settings: MensaSettings, day: string): number =>
    [...(settings.values ?? [])].reverse().find(v => v.from <= day)?.value ?? settings.values?.[0]?.value ?? settings.voucherValue;

/** Presenze tra due date comprese e loro costo (un buono ciascuna). */
export const presences = (personId: string, records: AttendanceRecord[], settings: MensaSettings, from: string, to = '9999') => {
    return records.filter(r => r.date >= from && r.date <= to).reduce((sum, r) => {
        return isPresent(r, personId) ? { count: sum.count + 1, cost: cents(sum.cost + valueOn(settings, r.date)) } : sum;
    }, { count: 0, cost: 0 });
};

export interface Accounts { settings: MensaSettings; cards: Record<string, MensaCard> }

/** Quanto deve ancora versare una persona, in euro (negativo: in credito). Segue da sola le correzioni del turnario. */
export const amountDue = (personId: string, { settings, cards }: Accounts, records: AttendanceRecord[], startDate: string): number =>
    cents((cards[personId]?.offset ?? 0) + presences(personId, records, settings, startDate).cost);

/** Quanto ha pagato una persona nelle spese (nei mesi scelti da `inMonth`, AAAA-MM). */
const paidInExpenses = (personId: string, expenses: MensaExpense[], inMonth: (month: string) => boolean): number =>
    cents(expenses.filter(e => !e.isCancelled && !e.imported && inMonth(e.date.slice(0, 7)))
        .reduce((n, e) => n + (e.splits.find(s => s.personId === personId)?.amount ?? 0), 0));

/** Pagamenti di fine mese di una persona, annullati esclusi. */
export const personPayments = (personId: string, movements: MensaMovement[], inMonth: (month: string) => boolean): MensaMovement[] =>
    movements.filter(m => m.type === 'PAYMENT' && !m.isCancelled && m.personId === personId && inMonth(m.month ?? ''));

export interface MonthRow {
    id: string; name: string;
    presences: number;
    /** Costo delle presenze del mese. */
    cost: number;
    /** Già pagato facendo la spesa. */
    advanced: number;
    /** Pagato a fine mese. */
    paidVouchers: number; paidCash: number;
    /** Rimasto indietro (o in credito) dai mesi prima. */
    carried: number;
    /** Da pagare, arretrati compresi. */
    due: number;
}

/** Conto di una persona per un mese (AAAA-MM), in euro. */
export const monthRow = (
    person: MensaPerson, month: string, startDate: string,
    data: Accounts & { expenses: MensaExpense[]; movements: MensaMovement[] }, records: AttendanceRecord[],
): MonthRow => {
    const { id, name } = person;
    const paid = (inMonth: (m: string) => boolean) => personPayments(id, data.movements, inMonth).reduce((n, m) => n + (m.total ?? 0), 0);
    const first = `${month}-01` > startDate ? `${month}-01` : startDate;
    const { count, cost } = presences(id, records, data.settings, first, `${month}-31`);
    const advanced = paidInExpenses(id, data.expenses, m => m === month);
    const payments = personPayments(id, data.movements, m => m === month);
    const later = (m: string) => m > month;
    // Dal totale di oggi si toglie quello che riguarda i mesi successivi.
    const due = cents(amountDue(id, data, records, startDate)
        - presences(id, records, data.settings, startDate > `${month}-32` ? startDate : `${month}-32`).cost
        + paidInExpenses(id, data.expenses, later) + paid(later));
    return {
        id, name, presences: count, cost, advanced, due,
        paidVouchers: payments.reduce((n, m) => n + (m.vouchers ?? 0), 0),
        paidCash: cents(payments.reduce((n, m) => n + m.amount, 0)),
        carried: cents(due - (cost - advanced - paid(m => m === month))),
    };
};

/** Sostituzioni nel turnario dalla data di avvio: ognuna mette un buono sulla tessera. Stessa regola sul server: Mensa::cardVouchers. */
export const substitutions = (records: AttendanceRecord[], startDate: string): { id: string; date: string; name: string }[] =>
    records.filter(r => r.date >= startDate).flatMap(r => presentPeople(r, []).map(p => ({ id: `${r.id}_${p.id}`, date: r.date, name: p.name })));

/** Acquisti al bar fatti con l'utente "Cassa" del turno: li paga la cassa turno. Stessa regola sul server: Mensa::barSpent. */
export const barPurchases = (orders: Order[], staff: StaffMember[], shift: Shift, startDate: string): Order[] => {
    const tills = new Set(staff.filter(s => isCashbox(s) && (s.shift ?? '').toLowerCase() === shift).map(s => s.id));
    const from = new Date(`${startDate}T00:00:00`).getTime();
    return orders.filter(o => tills.has(o.staffId) && !o.isDeleted && new Date(o.timestamp).getTime() >= from);
};

export const voucherLabel = (n: number) => `${n} ${Math.abs(n) === 1 ? 'buono' : 'buoni'}`;
/** Un importo espresso in buoni interi più l'eventuale resto in contanti: "6 buoni + 3,40 €". */
export const inVouchers = (amount: number, value: number): string => {
    const n = Math.floor(cents(amount / value) + 1e-9);
    const rest = cents(amount - n * value);
    return [n > 0 && voucherLabel(n), (rest > 0 || n === 0) && euro(rest)].filter(Boolean).join(' + ');
};
export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });

/** Partecipanti a una spesa che nel turnario non risultano presenti (presenze corrette dopo la registrazione). */
export const notPresent = (e: MensaExpense, records: AttendanceRecord[]): string[] => {
    const rec = records.find(r => r.date === e.date);
    if (!rec || e.isCancelled || e.imported) return [];
    return e.participants.filter(p => !isPresent(rec, p.personId)).map(p => p.name);
};

export const euro = (n: number) => n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
export const dayLabel = (iso: string) => new Date(iso.length === 10 ? iso + 'T12:00:00' : iso)
    .toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
/** Giorno locale AAAA-MM-GG. */
export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** Importo da mettere in un campo di testo. */
export const amountInput = (n: number) => n.toFixed(2).replace('.', ',');
/** Legge "12,50" o "12.50"; null se non è un numero. */
export const parseAmount = (s: string): number | null => {
    const t = s.trim().replace(',', '.');
    return /^-?\d+(\.\d{1,2})?$/.test(t) ? Number(t) : null;
};

/** Riduce la foto dello scontrino a un JPEG leggibile che il server accetta. */
export const compressPhoto = async (file: File): Promise<string> => {
    const url = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((ok, ko) => {
            const el = new Image();
            el.onload = () => ok(el);
            el.onerror = () => ko(new Error('Immagine non leggibile: prova con un\'altra foto.'));
            el.src = url;
        });
        for (let side = 1600, quality = 0.75; side >= 600; side -= 250, quality -= 0.05) {
            const k = Math.min(1, side / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * k));
            canvas.height = Math.max(1, Math.round(img.height * k));
            const ctx = canvas.getContext('2d')!;
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            const jpeg = canvas.toDataURL('image/jpeg', quality);
            if (jpeg.length < 950000) return jpeg;
        }
        throw new Error('Foto troppo grande: prova con un\'altra foto.');
    } finally {
        URL.revokeObjectURL(url);
    }
};
