import React, { useMemo, useRef, useState } from 'react';
import { AttendanceRecord, MensaCard, MensaSettings, StaffMember } from '../types';
import { MensaService } from '../services/mensaService';
import { CASSA_TURNO, compressPhoto, dayLabel, euro, MensaPerson, parseAmount, presentPeople, quotasDue, quoteLabel, SOSTITUZIONI } from '../utils/mensa';
import { useScrollTop } from '../utils/useScrollTop';

interface Props {
    people: StaffMember[];
    records: AttendanceRecord[];
    cards: Record<string, MensaCard>;
    settings: MensaSettings;
    startDate: string;
    today: string;
    onOpenAttendance: () => void;
    onDone: () => void;
    run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
}

const STEPS = ['Chi mangia', 'Spesa', 'Buoni', 'Riepilogo'];
const MAX_VOUCHERS = 8;
const MAX_PHOTOS = 6;
const card = 'bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6';
const field = 'w-full border border-slate-300 rounded-lg p-3 text-base font-bold text-slate-700 bg-white focus:ring-2 focus:ring-orange-200 outline-none';
const label = 'text-xs font-bold text-slate-500 uppercase block mb-1';

/** Nuova spesa in quattro passi: presenti dal turnario, importo e scontrini, buoni, conferma. */
const MensaExpenseForm: React.FC<Props> = ({ people, records, cards, settings, startDate, today, onOpenAttendance, onDone, run }) => {
    const [step, setStep] = useState(0);
    useScrollTop(step);

    // Il turno di notte finisce il giorno dopo: si parte dall'ultimo servizio registrato, se è di oggi o di ieri.
    const [date, setDate] = useState(() => {
        const y = new Date(today + 'T12:00:00Z');
        y.setUTCDate(y.getUTCDate() - 1);
        const recent = records.map(r => r.date).filter(d => d <= today && d >= y.toISOString().slice(0, 10)).sort();
        return recent[recent.length - 1] ?? today;
    });
    const record = records.find(r => r.date === date);
    const present = useMemo(() => presentPeople(record, people), [record, people]);

    // Si salvano solo le scelte fatte a mano, così la lista segue il turnario anche se cambia nel frattempo.
    const [excluded, setExcluded] = useState<Set<string>>(new Set());
    const [added, setAdded] = useState<Set<string>>(new Set());
    const extra: MensaPerson[] = people.filter(p => added.has(p.id) && !present.some(x => x.id === p.id));
    const eating = [...present.filter(p => !excluded.has(p.id)), ...extra];
    const others = people.filter(p => !present.some(x => x.id === p.id) && !added.has(p.id));

    const [amountText, setAmountText] = useState('');
    const [description, setDescription] = useState('');
    const [items, setItems] = useState<string[]>([]);
    const [photos, setPhotos] = useState<string[]>([]);
    const [reading, setReading] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const amount = parseAmount(amountText);
    const validAmount = amount !== null && amount > 0;

    const [vouchers, setVouchers] = useState<Record<string, number>>({});
    const [saving, setSaving] = useState(false);
    const value = settings.voucherValue;
    const payers: MensaPerson[] = [
        ...eating.filter(p => !p.isSubstitute),
        // Le sostituzioni hanno un conto unico.
        ...(eating.some(p => p.isSubstitute) ? [{ id: SOSTITUZIONI, name: 'Sostituzioni' }] : []),
        ...(settings.fundVouchers > 0 ? [{ id: CASSA_TURNO, name: 'Buoni in cassa turno' }] : []),
    ];
    const limit = (id: string) => id === CASSA_TURNO ? Math.min(MAX_VOUCHERS, settings.fundVouchers) : MAX_VOUCHERS;
    const splits = payers.filter(p => vouchers[p.id] > 0).map(p => ({ personId: p.id, name: p.name, vouchers: vouchers[p.id] }));
    const count = splits.reduce((n, s) => n + s.vouchers, 0);
    const covered = Math.round(count * value * 100) / 100;
    const rest = Math.round(((amount ?? 0) - covered) * 100) / 100;

    const toggle = (p: MensaPerson) => {
        if (added.has(p.id)) return setAdded(s => new Set([...s].filter(x => x !== p.id)));
        setExcluded(s => s.has(p.id) ? new Set([...s].filter(x => x !== p.id)) : new Set(s).add(p.id));
    };
    const change = (id: string, delta: number) =>
        setVouchers(v => ({ ...v, [id]: Math.min(limit(id), Math.max(0, (v[id] ?? 0) + delta)) }));
    const oneEach = () => {
        let left = amount ?? 0;
        const next: Record<string, number> = {};
        for (const p of payers) {
            if (p.id === CASSA_TURNO || p.id === SOSTITUZIONI || left <= 0) continue;
            next[p.id] = 1;
            left -= value;
        }
        setVouchers(next);
    };

    const addPhotos = (files: FileList | null) => run(async () => {
        const jpegs = await Promise.all(Array.from(files ?? []).slice(0, MAX_PHOTOS - photos.length).map(compressPhoto));
        setPhotos(p => [...p, ...jpegs].slice(0, MAX_PHOTOS));
    });
    const readPhotos = async () => {
        setReading(true);
        await run(async () => {
            const found = await Promise.all(photos.map(p => MensaService.readReceipt(p)));
            const total = found.reduce((n, f) => n + f.amount, 0);
            if (total > 0) setAmountText(total.toFixed(2).replace('.', ','));
            const shops = [...new Set(found.map(f => f.description).filter(Boolean))].join(' + ');
            if (shops) setDescription(shops.slice(0, 120));
            setItems(found.flatMap(f => f.items));
        }, 'Scontrino letto: controlla importo e descrizione.');
        setReading(false);
    };
    const save = async () => {
        setSaving(true);
        const ok = await run(() => MensaService.addExpense({
            date, amount: amount!, description, items,
            splits: splits.map(({ personId, vouchers: n }) => ({ personId, vouchers: n })),
            participants: eating.map(p => p.id), receipts: photos,
        }), 'Spesa registrata.');
        setSaving(false);
        if (ok) onDone();
    };

    const canContinue = [eating.length > 0, validAmount, true, true][step];

    return (
        <div className="max-w-2xl mx-auto w-full space-y-4">
            <ol className="flex gap-1" aria-label="Passaggi">
                {STEPS.map((s, i) => (
                    <li key={s} aria-current={i === step ? 'step' : undefined} className={`flex-1 text-center text-[11px] font-bold uppercase pt-2 border-t-4 ${i <= step ? 'border-orange-500 text-orange-700' : 'border-slate-200 text-slate-400'}`}>{s}</li>
                ))}
            </ol>

            {step === 0 && (
                <div className={card}>
                    <label className={label} htmlFor="mensa-date">Giorno di servizio</label>
                    <input id="mensa-date" type="date" className={field} value={date} max={today}
                        onChange={e => { if (e.target.value) { setDate(e.target.value); setExcluded(new Set()); setAdded(new Set()); setVouchers({}); } }} />
                    {record ? (
                        <p className="text-sm text-slate-600 mt-4 mb-2">Presenti nel turnario. Tocca chi <b>non</b> partecipa al pasto per toglierlo.</p>
                    ) : (
                        <div className="mt-4 mb-2 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900">
                            <p>Per questo giorno le presenze del turno non sono ancora state inserite.</p>
                            <button onClick={onOpenAttendance} className="mt-2 font-bold underline">Apri le Presenze</button>
                        </div>
                    )}
                    <div className="grid sm:grid-cols-2 gap-2">
                        {[...present, ...extra].map(p => {
                            const on = eating.some(x => x.id === p.id);
                            return (
                                <button key={p.id} onClick={() => toggle(p)} aria-pressed={on}
                                    className={`flex items-center gap-3 text-left rounded-lg border-2 px-3 py-3 font-bold ${on ? 'border-orange-400 bg-orange-50 text-slate-800' : 'border-slate-200 bg-white text-slate-400'}`}>
                                    <span className={`w-6 h-6 rounded-md flex items-center justify-center text-sm flex-shrink-0 ${on ? 'bg-orange-500 text-white' : 'border-2 border-slate-300'}`}>{on ? '✓' : ''}</span>
                                    <span className="min-w-0 truncate">{p.name}{p.isSubstitute && <span className="block text-[11px] font-medium text-slate-500">Sostituzione</span>}</span>
                                </button>
                            );
                        })}
                    </div>
                    {others.length > 0 && (
                        <select aria-label="Aggiungi una persona del turno" value="" onChange={e => setAdded(s => new Set(s).add(e.target.value))} className="mt-3 w-full border border-dashed border-slate-300 rounded-lg p-3 text-sm font-bold text-slate-600 bg-white">
                            <option value="">Aggiungi un'altra persona del turno…</option>
                            {others.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </select>
                    )}
                </div>
            )}

            {step === 1 && (
                <div className={`${card} space-y-4`}>
                    <div>
                        <span className={label}>Scontrino (facoltativo)</span>
                        <div className="flex flex-wrap gap-2">
                            {photos.map((p, i) => (
                                <div key={i} className="relative">
                                    <img src={p} alt={`Scontrino ${i + 1}`} className="w-20 h-24 object-cover rounded-lg border border-slate-200" />
                                    <button onClick={() => setPhotos(ps => ps.filter((_, x) => x !== i))} aria-label={`Togli scontrino ${i + 1}`} className="absolute -top-2 -right-2 w-7 h-7 rounded-full bg-red-600 text-white font-bold">×</button>
                                </div>
                            ))}
                            {photos.length < MAX_PHOTOS && (
                                <button onClick={() => fileRef.current?.click()} className="w-20 h-24 rounded-lg border-2 border-dashed border-slate-300 text-slate-500 text-xs font-bold">📷<br />Aggiungi foto</button>
                            )}
                        </div>
                        <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { addPhotos(e.target.files).finally(() => { if (fileRef.current) fileRef.current.value = ''; }); }} />
                        {photos.length > 0 && (
                            <button onClick={readPhotos} disabled={reading} className="mt-3 bg-slate-800 text-white text-sm font-bold rounded-lg px-4 py-2 disabled:opacity-50">{reading ? 'Lettura in corso…' : 'Compila dalla foto'}</button>
                        )}
                    </div>
                    <div>
                        <label className={label} htmlFor="mensa-amount">Importo totale (€)</label>
                        <input id="mensa-amount" inputMode="decimal" placeholder="0,00" value={amountText} onChange={e => setAmountText(e.target.value)} className={`${field} text-2xl`} />
                    </div>
                    <div>
                        <label className={label} htmlFor="mensa-desc">Descrizione</label>
                        <input id="mensa-desc" maxLength={120} placeholder="Es. Spesa per la cena" value={description} onChange={e => setDescription(e.target.value)} className={field} />
                    </div>
                    {items.length > 0 && <p className="text-xs text-slate-500"><b>Prodotti letti:</b> {items.join(', ')}</p>}
                </div>
            )}

            {step === 2 && (
                <div className={card}>
                    <div className="flex items-start justify-between gap-3 mb-3">
                        <p className="text-sm text-slate-600">Quanti buoni da {euro(value)} mette ciascuno? Su {euro(amount ?? 0)}.</p>
                        <button onClick={oneEach} className="text-sm font-bold text-orange-700 border border-orange-300 rounded-lg px-3 py-2 flex-shrink-0">Uno a testa</button>
                    </div>
                    <div className="divide-y divide-slate-100">
                        {payers.map(p => {
                            const n = vouchers[p.id] ?? 0;
                            const left = (p.id === CASSA_TURNO ? settings.fundVouchers : quotasDue(p.id, cards, records, startDate)) - n;
                            return (
                                <div key={p.id} className="flex items-center gap-3 py-2">
                                    <div className="flex-1 min-w-0">
                                        <p className="font-bold text-slate-800 truncate">{p.name}</p>
                                        <p className="text-xs text-slate-500">{p.id === CASSA_TURNO ? `Ne restano ${left}` : left > 0 ? `Ancora da versare: ${left}` : left < 0 ? `In credito di ${-left}` : 'In pari'}</p>
                                    </div>
                                    <button onClick={() => change(p.id, -1)} disabled={n === 0} aria-label={`Togli un buono a ${p.name}`} className="w-11 h-11 rounded-full bg-slate-100 text-xl font-black text-slate-700 disabled:opacity-30">−</button>
                                    <span className="w-6 text-center text-lg font-black tabular-nums">{n}</span>
                                    <button onClick={() => change(p.id, 1)} disabled={rest <= 0 || n >= limit(p.id)} aria-label={`Aggiungi un buono a ${p.name}`} className="w-11 h-11 rounded-full bg-orange-500 text-xl font-black text-white disabled:opacity-30">+</button>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            {step === 3 && (
                <div className={`${card} space-y-3 text-sm text-slate-700`}>
                    <div className="flex justify-between items-baseline gap-3">
                        <h2 className="text-lg font-black text-slate-800 min-w-0">{description.trim() || 'Spesa generica'}</h2>
                        <span className="text-2xl font-black">{euro(amount ?? 0)}</span>
                    </div>
                    <p>{dayLabel(date)}{photos.length > 0 && `, ${photos.length} foto dello scontrino`}</p>
                    <p><b>A tavola ({eating.length}):</b> {eating.map(p => p.name).join(', ')}</p>
                    {splits.length > 0 && (
                        <ul className="border-t border-slate-100 pt-3 space-y-1">
                            {splits.map(s => <li key={s.personId} className="flex justify-between"><span>{s.name}</span><b>{quoteLabel(s.vouchers)}</b></li>)}
                        </ul>
                    )}
                </div>
            )}

            {step >= 2 && (
                <div className={`rounded-xl p-4 font-bold text-sm ${rest > 0 ? 'bg-amber-50 text-amber-900 border border-amber-200' : 'bg-green-50 text-green-900 border border-green-200'}`}>
                    <p>{quoteLabel(count)}: {euro(covered)}</p>
                    <p>{rest > 0 ? `Dalla cassa turno: ${euro(rest)}` : rest < 0 ? `Avanzo che va in cassa turno: ${euro(-rest)}` : 'Coperta interamente dai buoni'}</p>
                </div>
            )}

            <div className="flex gap-3 pb-6">
                <button onClick={() => step ? setStep(step - 1) : onDone()} className="flex-1 bg-white border border-slate-300 text-slate-600 font-bold py-3 rounded-xl">{step ? 'Indietro' : 'Annulla'}</button>
                {step < 3
                    ? <button onClick={() => setStep(step + 1)} disabled={!canContinue} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl shadow-lg disabled:opacity-40">Avanti</button>
                    : <button onClick={save} disabled={saving} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl shadow-lg disabled:opacity-40">{saving ? 'Salvataggio…' : 'Registra la spesa'}</button>}
            </div>
        </div>
    );
};

export default MensaExpenseForm;
