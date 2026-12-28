import type { AttendanceRecord, AttendanceStatus, MensaCard, MensaExpense, Shift, StaffMember } from '../types';
import { VVF_GRADES } from '../constants';
import { isCashbox } from './staff';

/** Tessera a cui vanno i buoni delle righe "Sostituzione" del turnario. */
export const TESSERA_TURNO = 'TESSERA_TURNO';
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

/** Buoni maturati: uno per presenza dalla data di avvio, tra due date comprese. */
export const earnedVouchers = (personId: string, records: AttendanceRecord[], from: string, to = '9999'): number => {
    const ids = personId === TESSERA_TURNO ? SUBSTITUTES : [personId];
    return records.filter(r => r.date >= from && r.date <= to)
        .reduce((n, r) => n + ids.filter(id => isPresent(r, id)).length, 0);
};

/** Buoni disponibili. Segue da sola le correzioni fatte nel turnario. */
export const voucherBalance = (personId: string, cards: Record<string, MensaCard>, records: AttendanceRecord[], startDate: string): number =>
    (cards[personId]?.vouchers ?? 0) + earnedVouchers(personId, records, startDate);

/** Buoni usati in un mese (AAAA-MM). */
export const spentVouchers = (personId: string, expenses: MensaExpense[], month: string): number =>
    expenses.filter(e => !e.isCancelled && e.date.startsWith(month))
        .reduce((n, e) => n + (e.splits.find(s => s.personId === personId)?.vouchers ?? 0), 0);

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
