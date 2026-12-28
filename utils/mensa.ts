import type { AttendanceRecord, AttendanceStatus, MensaCard, MensaExpense, MensaMovement, Order, Shift, StaffMember } from '../types';
import { VVF_GRADES } from '../constants';
import { isCashbox } from './staff';

/** Voce unica per le righe "Sostituzione" del turnario. */
export const SOSTITUZIONI = 'TESSERA_TURNO';
/** Nelle spese: buoni presi da quelli lasciati in cassa turno. */
export const CASSA_TURNO = 'CASSA_TURNO';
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

/** Tutti i conti del turno: persone, sostituzioni e chi ha cambiato turno (resta finché ha un saldo aperto). */
export const accountHolders = (people: StaffMember[], cards: Record<string, MensaCard>): (MensaPerson & { isFormer?: boolean })[] => [
    ...people.map(p => ({ id: p.id, name: p.name })),
    { id: SOSTITUZIONI, name: 'Sostituzioni' },
    ...Object.entries(cards).filter(([id]) => id !== SOSTITUZIONI && !people.some(p => p.id === id))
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

/** Presenze tra due date comprese. Ogni presenza è una quota da un buono. */
export const presenceCount = (personId: string, records: AttendanceRecord[], from: string, to = '9999'): number => {
    const ids = personId === SOSTITUZIONI ? SUBSTITUTES : [personId];
    return records.filter(r => r.date >= from && r.date <= to)
        .reduce((n, r) => n + ids.filter(id => isPresent(r, id)).length, 0);
};

/** Quote ancora da versare (negativo: in credito). Segue da sola le correzioni fatte nel turnario. */
export const quotasDue = (personId: string, cards: Record<string, MensaCard>, records: AttendanceRecord[], startDate: string): number =>
    (cards[personId]?.vouchers ?? 0) + presenceCount(personId, records, startDate);

/** Buoni messi nelle spese (nei mesi scelti da `inMonth`, AAAA-MM). */
const usedVouchers = (personId: string, expenses: MensaExpense[], inMonth: (month: string) => boolean): number =>
    expenses.filter(e => !e.isCancelled && inMonth(e.date.slice(0, 7)))
        .reduce((n, e) => n + (e.splits.find(s => s.personId === personId)?.vouchers ?? 0), 0);

/** Pagamenti di fine mese di una persona, annullati esclusi. */
export const personPayments = (personId: string, movements: MensaMovement[], inMonth: (month: string) => boolean): MensaMovement[] =>
    movements.filter(m => m.type === 'PAYMENT' && !m.isCancelled && m.personId === personId && inMonth(m.month ?? ''));

export interface MonthRow {
    id: string; name: string;
    presences: number;
    /** Buoni già messi nelle spese del mese. */
    used: number;
    paidVouchers: number; paidCash: number;
    /** Quote rimaste indietro (o in credito) dai mesi prima. */
    carried: number;
    /** Quote da pagare a fine mese, arretrati compresi. */
    due: number;
}

/** Conto di una persona per un mese (AAAA-MM). */
export const monthRow = (
    person: MensaPerson, month: string, startDate: string,
    data: { cards: Record<string, MensaCard>; expenses: MensaExpense[]; movements: MensaMovement[] }, records: AttendanceRecord[],
): MonthRow => {
    const { id, name } = person;
    const quotas = (inMonth: (m: string) => boolean) => personPayments(id, data.movements, inMonth)
        .reduce((n, m) => n + (m.vouchers ?? 0) + (m.cashQuotas ?? 0), 0);
    const first = `${month}-01` > startDate ? `${month}-01` : startDate;
    const presences = presenceCount(id, records, first, `${month}-31`);
    const used = usedVouchers(id, data.expenses, m => m === month);
    const payments = personPayments(id, data.movements, m => m === month);
    const later = (m: string) => m > month;
    // Dal totale di oggi si toglie quello che riguarda i mesi successivi.
    const due = quotasDue(id, data.cards, records, startDate)
        - presenceCount(id, records, startDate > `${month}-32` ? startDate : `${month}-32`)
        + usedVouchers(id, data.expenses, later) + quotas(later);
    return {
        id, name, presences, used, due,
        paidVouchers: payments.reduce((n, m) => n + (m.vouchers ?? 0), 0),
        paidCash: payments.reduce((n, m) => n + m.amount, 0),
        carried: due - (presences - used - quotas(m => m === month)),
    };
};

/** Acquisti al bar fatti con l'utente "Cassa" del turno: li paga la cassa turno. Stessa regola sul server: Mensa::barSpent. */
export const barPurchases = (orders: Order[], staff: StaffMember[], shift: Shift, startDate: string): Order[] => {
    const tills = new Set(staff.filter(s => isCashbox(s) && (s.shift ?? '').toLowerCase() === shift).map(s => s.id));
    const from = new Date(`${startDate}T00:00:00`).getTime();
    return orders.filter(o => tills.has(o.staffId) && !o.isDeleted && new Date(o.timestamp).getTime() >= from);
};

export const quoteLabel = (n: number) => `${n} ${Math.abs(n) === 1 ? 'buono' : 'buoni'}`;
export const monthLabel = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });

/** Partecipanti a una spesa che nel turnario non risultano presenti (aggiunti a mano, o presenze corrette dopo). */
export const notPresent = (e: MensaExpense, records: AttendanceRecord[]): string[] => {
    const rec = records.find(r => r.date === e.date);
    if (!rec || e.isCancelled) return [];
    return e.participants.filter(p => !isPresent(rec, p.personId)).map(p => p.name);
};

export const euro = (n: number) => n.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' });
export const dayLabel = (iso: string) => new Date(iso.length === 10 ? iso + 'T12:00:00' : iso)
    .toLocaleDateString('it-IT', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
/** Giorno locale AAAA-MM-GG. */
export const localDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
