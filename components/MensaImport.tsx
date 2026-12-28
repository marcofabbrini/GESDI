import React, { useState } from 'react';
import { Shift, StaffMember } from '../types';
import { MensaService } from '../services/mensaService';
import { amountInput, cents, dayLabel, euro, localDay, parseAmount } from '../utils/mensa';

/** File preparato da tools/export-mensa.mjs */
interface OldExpense { splits: { personId: string; amount: number }[]; participants: string[]; [k: string]: unknown }
interface OldData {
    format: string; exportedAt: string; lastPresence: string | null; voucherValue: number; cash: number; cardVouchers: number;
    people: { id: string; name: string; vouchers: number }[];
    expenses: OldExpense[]; movements: Record<string, unknown>[];
}

interface Props { people: StaffMember[]; shift: Shift; run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean> }

const field = 'w-full border border-slate-300 rounded-lg p-2 font-bold text-slate-700 bg-white';
const label = 'text-xs font-bold text-slate-500 uppercase block mb-1';
const words = (name: string) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z]+/).filter(Boolean).sort().join(' ');
const dayAfter = (iso: string) => { const d = new Date(`${iso}T12:00:00`); d.setDate(d.getDate() + 1); return localDay(d); };

/** Porta nel turno i dati della vecchia app: il Super Admin controlla nomi e saldi, poi conferma. */
const MensaImport: React.FC<Props> = ({ people, shift, run }) => {
    const [old, setOld] = useState<OldData | null>(null);
    const [match, setMatch] = useState<Record<string, string>>({});
    const [due, setDue] = useState<Record<string, string>>({});
    const [cash, setCash] = useState('');
    const [vouchers, setVouchers] = useState('');
    const [start, setStart] = useState('');
    const [progress, setProgress] = useState<string | null>(null);

    const load = (file: File) => run(async () => {
        let d: OldData;
        try { d = JSON.parse(await file.text()); } catch { throw new Error('Il file non è leggibile.'); }
        if (d.format !== 'gesdi-mensa-1') throw new Error('Non è il file della vecchia app della mensa.');
        setMatch(Object.fromEntries(d.people.map(p => [p.id, people.find(s => words(s.name) === words(p.name))?.id ?? ''])));
        setDue(Object.fromEntries(d.people.map(p => [p.id, amountInput(cents(p.vouchers * d.voucherValue))])));
        setCash(amountInput(d.cash));
        setVouchers(String(d.cardVouchers));
        setStart(d.lastPresence ? dayAfter(d.lastPresence) : localDay(new Date()));
        setOld(d);
    });

    if (!old) return (
        <section className="bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6">
            <h2 className="font-black text-slate-800">Importa dalla vecchia app</h2>
            <p className="text-sm text-slate-500 mb-3">Carica il file preparato dalla vecchia mensa. Prima di salvare controlli nomi e saldi.</p>
            <input aria-label="File della vecchia app" type="file" accept=".json,application/json" onChange={e => { const f = e.target.files?.[0]; if (f) load(f); }} className="text-sm" />
        </section>
    );

    const chosen = old.people.map(p => match[p.id]);
    const amounts = old.people.map(p => parseAmount(due[p.id]));
    const cashValue = parseAmount(cash);
    const problem = chosen.some(id => !id) ? 'Abbina tutte le persone.'
        : new Set(chosen).size !== chosen.length ? 'La stessa persona è abbinata due volte.'
        : amounts.some(a => a === null) || cashValue === null || !/^-?\d+$/.test(vouchers.trim()) ? 'Controlla gli importi.'
        : !start || (old.lastPresence !== null && start <= old.lastPresence) ? `Le presenze della vecchia app arrivano al ${dayLabel(old.lastPresence ?? '')}: GESDI deve partire dopo, altrimenti si contano due volte.`
        : null;

    const save = async () => {
        if (!window.confirm(`Importare i dati nella mensa del turno ${shift.toUpperCase()}?`)) return;
        const id = (oldId: string) => match[oldId] ?? oldId; // le righe "Sostituzione" hanno già il nome giusto
        const ok = await run(() => MensaService.importOld({
            movements: old.movements,
            expenses: old.expenses.map(e => ({ ...e, splits: e.splits.map(s => ({ ...s, personId: id(s.personId) })), participants: e.participants.map(id) })),
            opening: { startDate: start, voucherValue: old.voucherValue, cash: cashValue!, vouchers: Number(vouchers), cards: old.people.map((p, i) => ({ personId: match[p.id], due: amounts[i]! })) },
        }, (n, total) => setProgress(`Spesa ${n + 1} di ${total}…`)), 'Dati della vecchia app importati.');
        setProgress(null);
        if (ok) setOld(null);
    };

    return (
        <section className="bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6 space-y-4">
            <div>
                <h2 className="font-black text-slate-800">Importa dalla vecchia app</h2>
                <p className="text-sm text-slate-500">{old.expenses.length} spese e {old.movements.length} movimenti di cassa, file del {dayLabel(localDay(new Date(old.exportedAt)))}. Un buono vale {euro(old.voucherValue)}.</p>
            </div>
            <div className="space-y-3">
                {old.people.map(p => (
                    <div key={p.id} className="grid grid-cols-[1fr_7rem] sm:grid-cols-[1fr_1fr_8rem] gap-2 items-center border-b border-slate-100 pb-3">
                        <p className="col-span-2 sm:col-span-1 text-sm"><b className="text-slate-800">{p.name}</b><span className="block text-xs text-slate-500">nella vecchia app: {p.vouchers} buoni</span></p>
                        <select aria-label={`${p.name} in GESDI`} value={match[p.id]} onChange={e => setMatch({ ...match, [p.id]: e.target.value })} className={`${field} ${match[p.id] ? '' : 'border-red-400'}`}>
                            <option value="">Scegli…</option>
                            {people.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <input aria-label={`Da versare: ${p.name}`} inputMode="text" value={due[p.id]} onChange={e => setDue({ ...due, [p.id]: e.target.value })} className={`${field} text-right`} />
                    </div>
                ))}
                <p className="text-xs text-slate-500">L'importo è quanto ognuno deve ancora versare, in euro. Con il meno davanti è un credito; con 0 si riparte da zero.</p>
            </div>
            <div className="grid sm:grid-cols-3 gap-3">
                <div><label className={label} htmlFor="imp-cash">Contanti in cassa (€)</label><input id="imp-cash" value={cash} onChange={e => setCash(e.target.value)} className={field} /></div>
                <div><label className={label} htmlFor="imp-vouchers">Buoni sulla tessera</label><input id="imp-vouchers" value={vouchers} onChange={e => setVouchers(e.target.value)} className={field} /></div>
                <div><label className={label} htmlFor="imp-start">Primo giorno in GESDI</label><input id="imp-start" type="date" value={start} onChange={e => setStart(e.target.value)} className={field} /></div>
            </div>
            {problem && <p className="text-sm font-bold text-red-700">{problem}</p>}
            <div className="flex gap-3">
                <button disabled={progress !== null} onClick={() => setOld(null)} className="font-bold px-4 py-3 rounded-xl border border-slate-300 text-slate-600">Chiudi</button>
                <button disabled={problem !== null || progress !== null} onClick={save} className="flex-1 bg-orange-600 text-white font-bold px-4 py-3 rounded-xl shadow-md disabled:opacity-40">{progress ?? 'Importa'}</button>
            </div>
        </section>
    );
};

export default MensaImport;
