import React, { useMemo, useRef, useState } from 'react';
import { AttendanceRecord, MensaCard, MensaSettings, StaffMember } from '../types';
import { MensaService } from '../services/mensaService';
import { amountDue, amountInput, cents, compressPhoto, dayLabel, euro, MensaPerson, parseAmount, presentPeople, SOSTITUZIONI, voucherLabel } from '../utils/mensa';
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

const STEPS = ['Presenti', 'Spesa', 'Pagamento', 'Riepilogo'];
const MAX_PHOTOS = 6;
const card = 'bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6';
const field = 'w-full border border-slate-300 rounded-lg p-3 text-base font-bold text-slate-700 bg-white focus:ring-2 focus:ring-orange-200 outline-none';
const label = 'text-xs font-bold text-slate-500 uppercase block mb-1';

/** Nuova spesa in quattro passi: presenti dal turnario, importo e scontrini, chi ha pagato, conferma. */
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
    // Chi è in servizio mangia: a tavola ci sono tutti i presenti del turnario, senza scelte a mano.
    const eating = useMemo(() => presentPeople(record, people), [record, people]);

    const [amountText, setAmountText] = useState('');
    const [description, setDescription] = useState('');
    const [items, setItems] = useState<string[]>([]);
    const [photos, setPhotos] = useState<string[]>([]);
    const [reading, setReading] = useState(false);
    const fileRef = useRef<HTMLInputElement>(null);
    const amount = parseAmount(amountText);
    const validAmount = amount !== null && amount > 0;

    // Chi ha pagato, con l'importo scritto nel campo. Quello che manca al totale lo mette la cassa turno.
    const [paid, setPaid] = useState<Record<string, string>>({});
    const [edited, setEdited] = useState(false);
    const [wantedVouchers, setWantedVouchers] = useState(0);
    const [saving, setSaving] = useState(false);
    const value = settings.voucherValue;
    const payers: MensaPerson[] = [
        ...eating.filter(p => !p.isSubstitute),
        // Le sostituzioni hanno un conto unico.
        ...(eating.some(p => p.isSubstitute) ? [{ id: SOSTITUZIONI, name: 'Sostituzioni' }] : []),
    ];
    const splits = payers.filter(p => p.id in paid).map(p => ({ personId: p.id, name: p.name, amount: parseAmount(paid[p.id]) ?? 0 }));
    const covered = cents(splits.reduce((n, s) => n + s.amount, 0));
    const rest = cents((amount ?? 0) - covered);
    const maxVouchers = Math.max(0, Math.min(settings.fundVouchers, Math.floor(cents(rest / value) + 1e-9)));
    const fundVouchers = Math.min(wantedVouchers, maxVouchers);
    const fundCash = cents(rest - fundVouchers * value);
    const validPayers = rest >= 0 && splits.every(s => s.amount > 0);

    /** Divide il totale in parti uguali; i centesimi che avanzano vanno ai primi. */
    const share = (ids: string[]): Record<string, string> => {
        const total = Math.round((amount ?? 0) * 100);
        const each = Math.floor(total / ids.length);
        return Object.fromEntries(ids.map((id, i) => [id, amountInput((each + (i < total - each * ids.length ? 1 : 0)) / 100)]));
    };
    const toggle = (id: string) => {
        const { [id]: was, ...others } = paid;
        if (!edited) {
            const ids = was === undefined ? [...Object.keys(paid), id] : Object.keys(others);
            return setPaid(share(ids));
        }
        // Dopo una correzione a mano gli importi già scritti non si toccano.
        if (was !== undefined) return setPaid(others);
        setPaid({ ...paid, [id]: rest > 0 ? amountInput(rest) : '' });
    };
    const goTo = (n: number) => {
        // Se il totale è cambiato, le parti uguali si ricalcolano.
        if (n === 2 && !edited && Object.keys(paid).length > 0) setPaid(share(Object.keys(paid)));
        setStep(n);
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
            splits: splits.map(({ personId, amount: a }) => ({ personId, amount: a })), fundVouchers,
            participants: eating.map(p => p.id), receipts: photos,
        }), 'Spesa registrata.');
        setSaving(false);
        if (ok) onDone();
    };

    const canContinue = [eating.length > 0, validAmount, validPayers, true][step];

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
                        onChange={e => { if (e.target.value) { setDate(e.target.value); setPaid({}); setEdited(false); } }} />
                    {eating.length > 0 ? (
                        <>
                            <p className="text-sm text-slate-600 mt-4 mb-2">A tavola ci sono i {eating.length} presenti del turnario. Se manca o c'è qualcuno di troppo, <button onClick={onOpenAttendance} className="font-bold text-orange-700 underline">correggi le Presenze</button>.</p>
                            <ul className="grid sm:grid-cols-2 gap-2">
                                {eating.map(p => (
                                    <li key={p.id} className="rounded-lg border-2 border-orange-200 bg-orange-50 px-3 py-3 font-bold text-slate-800 truncate">{p.name}{p.isSubstitute && <span className="block text-[11px] font-medium text-slate-500">Sostituzione</span>}</li>
                                ))}
                            </ul>
                        </>
                    ) : (
                        <div className="mt-4 bg-amber-50 border border-amber-200 rounded-lg p-3 text-sm text-amber-900">
                            <p>Per questo giorno non risultano presenti nel turnario. Inserisci prima le presenze, poi registra la spesa.</p>
                            <button onClick={onOpenAttendance} className="mt-2 font-bold underline">Apri le Presenze</button>
                        </div>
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
                    <h2 className="font-black text-slate-800">Chi ha pagato?</h2>
                    <p className="text-sm text-slate-600 mb-3">Scegli uno o più nomi: i {euro(amount ?? 0)} si dividono in parti uguali e puoi correggere gli importi. Buoni o contanti non fa differenza.</p>
                    <div className="space-y-2">
                        {payers.map(p => {
                            const on = p.id in paid;
                            const due = amountDue(p.id, { settings, cards }, records, startDate);
                            return (
                                <div key={p.id} className={`flex items-center gap-2 rounded-lg border-2 pr-2 ${on ? 'border-orange-400 bg-orange-50' : 'border-slate-200'}`}>
                                    <button onClick={() => toggle(p.id)} aria-pressed={on} className="flex-1 min-w-0 flex items-center gap-3 text-left px-3 py-3">
                                        <span className={`w-6 h-6 rounded-md flex items-center justify-center text-sm font-bold flex-shrink-0 ${on ? 'bg-orange-500 text-white' : 'border-2 border-slate-300'}`}>{on ? '✓' : ''}</span>
                                        <span className="min-w-0"><b className="block truncate text-slate-800">{p.name}</b><span className="block text-xs text-slate-500">{due < 0 ? `In credito di ${euro(-due)}` : due > 0 ? `Da versare: ${euro(due)}` : 'In pari'}</span></span>
                                    </button>
                                    {on && <label className="flex items-center gap-1 font-bold text-slate-500 flex-shrink-0">
                                        <input inputMode="decimal" aria-label={`Quanto ha pagato ${p.name}`} value={paid[p.id]} onChange={e => { setEdited(true); setPaid({ ...paid, [p.id]: e.target.value }); }} className="w-24 border border-slate-300 rounded-lg p-2 text-right text-base text-slate-800 bg-white" />€
                                    </label>}
                                </div>
                            );
                        })}
                    </div>
                    {splits.length > 0 && edited && <button onClick={() => { setEdited(false); setPaid(share(Object.keys(paid))); }} className="mt-3 text-sm font-bold text-orange-700 underline">Torna a parti uguali</button>}
                </div>
            )}

            {step === 3 && (
                <div className={`${card} space-y-3 text-sm text-slate-700`}>
                    <div className="flex justify-between items-baseline gap-3">
                        <h2 className="text-lg font-black text-slate-800 min-w-0">{description.trim() || 'Spesa generica'}</h2>
                        <span className="text-2xl font-black">{euro(amount ?? 0)}</span>
                    </div>
                    <p>{dayLabel(date)}{photos.length > 0 && `, ${photos.length} foto dello scontrino`}</p>
                    <p><b>Presenti ({eating.length}):</b> {eating.map(p => p.name).join(', ')}</p>
                    {splits.length > 0 && (
                        <ul className="border-t border-slate-100 pt-3 space-y-1" aria-label="Chi ha pagato">
                            {splits.map(s => <li key={s.personId} className="flex justify-between"><span>{s.name}</span><b>{euro(s.amount)}</b></li>)}
                        </ul>
                    )}
                </div>
            )}

            {step >= 2 && (
                <div className={`rounded-xl p-4 text-sm border ${rest < 0 ? 'bg-red-50 text-red-900 border-red-200' : rest > 0 ? 'bg-amber-50 text-amber-900 border-amber-200' : 'bg-green-50 text-green-900 border-green-200'}`}>
                    <p className="font-bold">{rest < 0 ? `Gli importi superano il totale di ${euro(-rest)}` : rest > 0 ? `Differenza pagata con la cassa turno: ${euro(rest)}` : 'Pagata per intero, la cassa turno non mette niente'}</p>
                    {step === 2 && maxVouchers > 0 && (
                        <div className="flex items-center gap-3 mt-2">
                            <span className="flex-1">Di cui in buoni presi dalla cassa ({settings.fundVouchers} disponibili)</span>
                            <button onClick={() => setWantedVouchers(fundVouchers - 1)} disabled={fundVouchers === 0} aria-label="Un buono della cassa in meno" className="w-10 h-10 rounded-full bg-white font-black text-lg disabled:opacity-30">−</button>
                            <b className="w-5 text-center">{fundVouchers}</b>
                            <button onClick={() => setWantedVouchers(fundVouchers + 1)} disabled={fundVouchers >= maxVouchers} aria-label="Un buono della cassa in più" className="w-10 h-10 rounded-full bg-orange-500 text-white font-black text-lg disabled:opacity-30">+</button>
                        </div>
                    )}
                    {fundVouchers > 0 && <p className="mt-1">{voucherLabel(fundVouchers)} e {euro(fundCash)} in contanti</p>}
                </div>
            )}

            <div className="flex gap-3 pb-6">
                <button onClick={() => step ? goTo(step - 1) : onDone()} className="flex-1 bg-white border border-slate-300 text-slate-600 font-bold py-3 rounded-xl">{step ? 'Indietro' : 'Annulla'}</button>
                {step < 3
                    ? <button onClick={() => goTo(step + 1)} disabled={!canContinue} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl shadow-lg disabled:opacity-40">Avanti</button>
                    : <button onClick={save} disabled={saving} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl shadow-lg disabled:opacity-40">{saving ? 'Salvataggio…' : 'Registra la spesa'}</button>}
            </div>
        </div>
    );
};

export default MensaExpenseForm;
