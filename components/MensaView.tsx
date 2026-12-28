import React, { useCallback, useEffect, useState } from 'react';
import { MensaAccess, MensaExpense, Shift } from '../types';
import { useBar } from '../contexts/BarContext';
import { MensaBlock, MensaData, MensaService, useMensaAccess, useMensaData } from '../services/mensaService';
import { dayLabel, earnedVouchers, euro, localDay, notPresent, parseAmount, presentPeople, shiftPeople, shiftRecords, spentVouchers, TESSERA_TURNO, voucherBalance } from '../utils/mensa';
import { useScrollTop } from '../utils/useScrollTop';
import { sedeFullName } from '../utils/tenant';
import { BackArrowIcon } from './Icons';
import MensaExpenseForm from './MensaExpenseForm';

interface MensaViewProps {
    onGoBack: () => void;
    onOpenAttendance: () => void;
}

const SHIFTS: Shift[] = ['a', 'b', 'c', 'd'];
type Tab = 'home' | 'new' | 'expenses' | 'fund' | 'cards' | 'month' | 'settings';
type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;

const card = 'bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6';
const field = 'w-full border border-slate-300 rounded-lg p-3 font-bold text-slate-700 bg-white focus:ring-2 focus:ring-orange-200 outline-none';
const label = 'text-xs font-bold text-slate-500 uppercase block mb-1';
const primary = 'bg-orange-600 text-white font-bold px-4 py-3 rounded-xl shadow-md disabled:opacity-40';
const small = 'text-xs font-bold rounded-lg px-3 py-2 border';

const Spinner = () => <div className="flex justify-center py-16"><div className="animate-spin rounded-full h-12 w-12 border-b-2 border-orange-500" /></div>;

const MensaView: React.FC<MensaViewProps> = ({ onGoBack, onOpenAttendance }) => {
    const { activeBarUser, availableRoles, moduleEnabled } = useBar();
    const access = useMensaAccess(moduleEnabled('mensa'));
    const isSuper = activeBarUser?.role === 'super-admin';
    const level = isSuper ? 4 : availableRoles.find(r => r.id === activeBarUser?.role)?.level ?? 1;

    // Il turno lo dice il server: si richiede di nuovo se quello dell'utente cambia o se imposta una password.
    const [info, setInfo] = useState<{ shift: Shift | null; reason: MensaBlock } | null>(null);
    const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
    const run = useCallback<Run>(async (fn, ok) => {
        setMessage(null);
        try {
            await fn();
            if (ok) setMessage({ ok: true, text: ok });
            return true;
        } catch (e) {
            setMessage({ ok: false, text: e instanceof Error ? e.message : 'Operazione non riuscita.' });
            return false;
        }
    }, []);
    useEffect(() => { run(async () => setInfo(await MensaService.info())); }, [activeBarUser?.shift, activeBarUser?.hasPassword]);

    const shift = info?.shift ?? null;
    const mine = shift ? access?.[shift] : undefined;
    const active = mine?.status === 'active';

    return (
        <div className="min-h-dvh bg-slate-50 flex flex-col">
            <header className="bg-orange-600 text-white p-4 shadow-lg sticky top-0 z-50 flex items-center justify-between mt-[env(safe-area-inset-top)] print:hidden">
                <button onClick={onGoBack} aria-label="Indietro" className="flex items-center gap-2 font-bold">
                    <span className="w-10 h-10 rounded-full bg-orange-800/40 flex items-center justify-center"><BackArrowIcon className="h-5 w-5" /></span>
                    <span className="text-sm hidden md:inline">Indietro</span>
                </button>
                <h1 className="text-xl md:text-2xl font-black uppercase tracking-widest">Mensa</h1>
                <span className="min-w-10 md:w-24 text-right font-black">{shift && `Turno ${shift.toUpperCase()}`}</span>
            </header>
            {message && (
                <div role="status" className={`print:hidden mx-4 mt-4 rounded-xl px-4 py-3 text-sm font-bold flex justify-between gap-3 ${message.ok ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`}>
                    <span>{message.text}</span>
                    <button onClick={() => setMessage(null)} aria-label="Chiudi avviso">×</button>
                </div>
            )}
            {!info || !access
                ? (!message && <Spinner />)
                : active && shift
                    ? <MensaShift key={shift} shift={shift} startDate={mine?.startDate ?? '9999'} level={level} run={run} onOpenAttendance={onOpenAttendance}
                        superPanel={isSuper ? <AccessPanel access={access} run={run} /> : null} />
                    : (
                        <main className="p-4 md:p-8 max-w-2xl mx-auto w-full space-y-4">
                            <Gate shift={shift} reason={info.reason} access={mine} isSuper={isSuper} run={run} />
                            {isSuper && <AccessPanel access={access} run={run} />}
                        </main>
                    )}
        </div>
    );
};

/** Prima dell'attivazione: spiega perché la mensa non si apre e, se si può, fa partire la richiesta. */
const Gate: React.FC<{ shift: Shift | null; reason: MensaBlock; access?: MensaAccess; isSuper: boolean; run: Run }> = ({ shift, reason, access, isSuper, run }) => {
    const [busy, setBusy] = useState(false);
    const box = (icon: string, title: string, body: React.ReactNode) => (
        <div className={`${card} text-center space-y-3 py-8`}>
            <div className="text-5xl" aria-hidden>{icon}</div>
            <h2 className="text-xl font-black text-slate-800">{title}</h2>
            <div className="text-slate-600 space-y-4">{body}</div>
        </div>
    );
    if (reason === 'password') return box('🔒', 'Serve una password', <p>La mensa è riservata al tuo turno, quindi il tuo accesso deve avere una password. Chiedi a un admin del tuo turno di impostarla.</p>);
    if (reason === 'sede') return box('🏠', 'Stai lavorando su un altro distaccamento', <p>La mensa si apre solo dal proprio distaccamento.</p>);
    if (reason === 'cashbox') return box('🔒', 'Accesso non disponibile', <p>La mensa si apre con il proprio nome, non con l'utente della cassa.</p>);
    if (!shift) return box('❓', 'Turno mancante', <p>Al tuo nome non è assegnato un turno. Lo può impostare il Super Admin.</p>);
    const T = shift.toUpperCase();
    if (isSuper) return box('🍽️', `La mensa del turno ${T} non è attiva`, <p>È il tuo turno: puoi attivarla qui sotto.</p>);
    if (access?.status === 'requested') return box('⏳', 'Richiesta inviata', <p>{access.requestedBy} ha chiesto di usare la mensa per il turno {T}. Si aprirà per tutto il turno appena il Super Admin la approva.</p>);
    return box('🍽️', `La mensa del turno ${T} non è attiva`, <>
        <p>Per usarla serve il permesso del Super Admin. Basta una richiesta per tutto il turno. Spese, buoni e cassa saranno visibili solo al turno {T}.</p>
        <button disabled={busy} className={primary} onClick={async () => { setBusy(true); await run(() => MensaService.requestAccess()); setBusy(false); }}>Chiedi il permesso al Super Admin</button>
    </>);
};

/** Il Super Admin decide quali turni usano la mensa. Non dà accesso ai loro dati. */
const AccessPanel: React.FC<{ access: Partial<Record<Shift, MensaAccess>>; run: Run }> = ({ access, run }) => (
    <section className={card}>
        <h2 className="font-black text-slate-800">Turni che usano la mensa</h2>
        <p className="text-sm text-slate-500 mb-3">Solo il Super Admin può attivarla. I dati restano visibili al solo turno interessato.</p>
        <div className="divide-y divide-slate-100">
            {SHIFTS.map(s => {
                const a = access[s];
                const T = s.toUpperCase();
                const on = a?.status === 'active';
                const set = (v: boolean) => run(() => MensaService.setAccess(s, v), `Mensa del turno ${T} ${v ? 'attivata' : 'disattivata'}.`);
                return (
                    <div key={s} className="flex items-center gap-3 py-3">
                        <span className="w-10 h-10 rounded-full bg-slate-800 text-white font-black flex items-center justify-center">{T}</span>
                        <p className="flex-1 text-sm text-slate-600">
                            {on ? `Attiva dal ${a?.startDate ? dayLabel(a.startDate) : ''}` : a?.status === 'requested' ? <b className="text-orange-700">Richiesta da {a.requestedBy}</b> : 'Non attiva'}
                        </p>
                        {on
                            ? <button className={`${small} border-slate-300 text-slate-600`} onClick={() => { if (window.confirm(`Disattivare la mensa del turno ${T}? I dati restano salvati.`)) set(false); }}>Disattiva</button>
                            : <>
                                {a?.status === 'requested' && <button className={`${small} border-slate-300 text-slate-600`} onClick={() => set(false)}>Rifiuta</button>}
                                <button className={`${small} border-orange-600 bg-orange-600 text-white`} onClick={() => set(true)}>{a?.status === 'requested' ? 'Approva' : 'Attiva'}</button>
                            </>}
                    </div>
                );
            })}
        </div>
    </section>
);

interface SectionProps { data: MensaData; level: number; run: Run }

const MensaShift: React.FC<{ shift: Shift; startDate: string; level: number; run: Run; onOpenAttendance: () => void; superPanel: React.ReactNode }> = ({ shift, startDate, level, run, onOpenAttendance, superPanel }) => {
    const { staff, attendanceRecords, getNow, activeBarUser } = useBar();
    const data = useMensaData();
    const [tab, setTab] = useState<Tab>('home');
    useScrollTop(tab);
    if (!data) return <Spinner />;

    const people = shiftPeople(staff, shift);
    const records = shiftRecords(attendanceRecords, shift);
    const today = localDay(getNow());
    const todayRecord = records.find(r => r.date === today);
    const present = presentPeople(todayRecord, people);
    const myBalance = activeBarUser ? voucherBalance(activeBarUser.id, data.cards, records, startDate) : 0;
    const tabs: [Tab, string][] = [['home', 'Home'], ['expenses', 'Spese'], ['fund', 'Cassa'], ['cards', 'Buoni'], ['month', 'Mese'],
        ...(level >= 2 ? [['settings', 'Impostazioni'] as [Tab, string]] : [])];

    return (
        <>
            {tab !== 'new' && (
                <nav className="bg-white shadow-sm border-b border-slate-200 sticky top-[72px] z-40 print:hidden overflow-x-auto">
                    <div className="flex max-w-5xl mx-auto min-w-max md:min-w-0">
                        {tabs.map(([id, name]) => (
                            <button key={id} onClick={() => setTab(id)} className={`flex-1 px-4 py-3 text-xs md:text-sm font-bold uppercase border-b-4 ${tab === id ? 'border-orange-600 text-orange-700 bg-orange-50' : 'border-transparent text-slate-500'}`}>{name}</button>
                        ))}
                    </div>
                </nav>
            )}
            <main className="p-4 md:p-8 max-w-5xl mx-auto w-full print:p-0 print:max-w-none">
                {tab === 'home' && (
                    <div className="space-y-4">
                        <button onClick={() => setTab('new')} className={`${primary} w-full text-lg py-4`}>Nuova spesa</button>
                        <div className="grid grid-cols-2 gap-4">
                            <button onClick={() => setTab('fund')} className={`${card} text-left`}><span className={label}>Cassa turno</span><span className={`text-2xl md:text-3xl font-black ${data.settings.fundBalance < 0 ? 'text-red-600' : 'text-slate-800'}`}>{euro(data.settings.fundBalance)}</span></button>
                            <button onClick={() => setTab('cards')} className={`${card} text-left`}><span className={label}>I miei buoni</span><span className={`text-2xl md:text-3xl font-black ${myBalance < 0 ? 'text-red-600' : 'text-slate-800'}`}>{myBalance}</span></button>
                        </div>
                        <section className={card}>
                            <div className="flex justify-between items-center gap-3 mb-2">
                                <h2 className="font-black text-slate-800">In servizio oggi</h2>
                                <button onClick={onOpenAttendance} className="text-sm font-bold text-orange-700 underline">Presenze</button>
                            </div>
                            {todayRecord
                                ? <p className="text-slate-600">{present.map(p => p.name).join(', ') || 'Nessun presente.'}</p>
                                : <p className="text-sm text-slate-500">Nessuna presenza inserita per il turno {shift.toUpperCase()} in data di oggi.</p>}
                        </section>
                        <section className={card}>
                            <h2 className="font-black text-slate-800 mb-2">Ultime spese</h2>
                            {data.expenses.length === 0 && <p className="text-sm text-slate-500">Ancora nessuna spesa.</p>}
                            <ul className="divide-y divide-slate-100">
                                {data.expenses.filter(e => !e.isCancelled).slice(0, 5).map(e => (
                                    <li key={e.id} className="py-2 flex justify-between gap-3"><span className="min-w-0"><b className="block truncate text-slate-800">{e.description}</b><span className="text-xs text-slate-500">{dayLabel(e.date)}</span></span><b>{euro(e.amount)}</b></li>
                                ))}
                            </ul>
                        </section>
                        {superPanel}
                    </div>
                )}
                {tab === 'new' && <MensaExpenseForm people={people} records={records} cards={data.cards} settings={data.settings} startDate={startDate} today={today} onOpenAttendance={onOpenAttendance} onDone={() => setTab('home')} run={run} />}
                {tab === 'expenses' && <Expenses data={data} level={level} run={run} records={records} />}
                {tab === 'fund' && <Fund data={data} level={level} run={run} />}
                {tab === 'cards' && <Cards data={data} level={level} run={run} people={people} records={records} startDate={startDate} />}
                {tab === 'month' && <Month data={data} people={people} records={records} startDate={startDate} today={today} shift={shift} />}
                {tab === 'settings' && <Settings data={data} level={level} run={run} />}
            </main>
        </>
    );
};

type Records = ReturnType<typeof shiftRecords>;
type People = ReturnType<typeof shiftPeople>;

const Expenses: React.FC<SectionProps & { records: Records }> = ({ data, level, run, records }) => {
    const [open, setOpen] = useState<string | null>(null);
    if (data.expenses.length === 0) return <p className={`${card} text-slate-500`}>Ancora nessuna spesa.</p>;
    return <div className="space-y-3">{data.expenses.map(e => <ExpenseRow key={e.id} e={e} open={open === e.id} onToggle={() => setOpen(open === e.id ? null : e.id)} level={level} run={run} records={records} />)}</div>;
};

const ExpenseRow: React.FC<{ e: MensaExpense; open: boolean; onToggle: () => void; level: number; run: Run; records: Records }> = ({ e, open, onToggle, level, run, records }) => {
    const [photos, setPhotos] = useState<string[] | null>(null);
    const [edit, setEdit] = useState<{ date: string; amount: string; description: string } | null>(null);
    useEffect(() => {
        if (open && e.receipts > 0 && !photos) run(async () => setPhotos(await MensaService.receipts(e)));
        if (!open) setEdit(null);
    }, [open]);
    const missing = notPresent(e, records);
    const amount = edit ? parseAmount(edit.amount) : null;
    return (
        <article className={`bg-white rounded-xl shadow-md border border-slate-200 ${e.isCancelled ? 'opacity-60' : ''}`}>
            <button onClick={onToggle} aria-expanded={open} className="w-full flex justify-between items-center gap-3 p-4 text-left">
                <span className="min-w-0">
                    <b className={`block truncate text-slate-800 ${e.isCancelled ? 'line-through' : ''}`}>{e.description}</b>
                    <span className="text-xs text-slate-500">{dayLabel(e.date)}, {e.participants.length} a tavola{e.isCancelled && ', annullata'}</span>
                    {missing.length > 0 && <span className="block text-xs font-bold text-amber-700">Da controllare con il turnario</span>}
                </span>
                <b className="text-lg flex-shrink-0">{euro(e.amount)}</b>
            </button>
            {open && (
                <div className="border-t border-slate-100 p-4 space-y-3 text-sm text-slate-700">
                    {missing.length > 0 && <p className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-amber-900">Nel turnario non risultano presenti: {missing.join(', ')}. Se le presenze sono state corrette dopo, questa spesa è rimasta com'era: se è sbagliata, annullala e registrala di nuovo.</p>}
                    <p><b>A tavola:</b> {e.participants.map(p => p.name).join(', ') || 'non indicato'}</p>
                    {e.splits.length > 0 && <p><b>Buoni:</b> {e.splits.map(s => `${s.name} ${s.vouchers}`).join(', ')}</p>}
                    {e.fundAmount !== 0 && <p><b>Cassa turno:</b> {e.fundAmount > 0 ? `pagati ${euro(e.fundAmount)}` : `versati ${euro(-e.fundAmount)}`}</p>}
                    {e.items.length > 0 && <p><b>Prodotti:</b> {e.items.join(', ')}</p>}
                    <p className="text-xs text-slate-500">Registrata da {e.by}{e.isCancelled && `, annullata da ${e.cancelledBy}`}</p>
                    {photos && <div className="flex flex-wrap gap-2">{photos.map((p, i) => <a key={i} href={p} download={`scontrino-${e.date}-${i + 1}.jpg`}><img src={p} alt={`Scontrino ${i + 1}`} className="h-40 rounded-lg border border-slate-200" /></a>)}</div>}
                    {edit && (
                        <div className="grid sm:grid-cols-3 gap-2">
                            <input aria-label="Data" type="date" className={field} value={edit.date} onChange={x => setEdit({ ...edit, date: x.target.value })} />
                            <input aria-label="Importo" inputMode="decimal" className={field} value={edit.amount} onChange={x => setEdit({ ...edit, amount: x.target.value })} />
                            <input aria-label="Descrizione" maxLength={120} className={field} value={edit.description} onChange={x => setEdit({ ...edit, description: x.target.value })} />
                            <p className="sm:col-span-3 text-xs text-slate-500">La differenza di importo va sulla cassa turno. I buoni non cambiano.</p>
                        </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                        {edit ? <>
                            <button className={`${small} border-slate-300`} onClick={() => setEdit(null)}>Lascia com'era</button>
                            <button className={`${small} border-orange-600 bg-orange-600 text-white disabled:opacity-40`} disabled={!edit.date || amount === null || amount <= 0}
                                onClick={async () => { if (await run(() => MensaService.updateExpense(e.id, { date: edit.date, amount: amount!, description: edit.description }), 'Spesa corretta.')) setEdit(null); }}>Salva</button>
                        </> : <>
                            {!e.isCancelled && level >= 2 && <button className={`${small} border-slate-300`} onClick={() => setEdit({ date: e.date, amount: e.amount.toFixed(2).replace('.', ','), description: e.description })}>Modifica</button>}
                            {!e.isCancelled && <button className={`${small} border-red-300 text-red-700`} onClick={() => { if (window.confirm('Annullare la spesa? Buoni e cassa tornano come prima; la spesa resta nell\'elenco come annullata.')) run(() => MensaService.cancelExpense(e.id), 'Spesa annullata.'); }}>Annulla spesa</button>}
                            {level >= 3 && <button className={`${small} border-red-600 bg-red-600 text-white`} onClick={() => { if (window.confirm('Eliminare per sempre la spesa e le sue foto?')) run(() => MensaService.deleteExpense(e.id), 'Spesa eliminata.'); }}>Elimina</button>}
                        </>}
                    </div>
                </div>
            )}
        </article>
    );
};

const Fund: React.FC<SectionProps> = ({ data, level, run }) => {
    const [amountText, setAmountText] = useState('');
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    const amount = parseAmount(amountText);
    const add = async (type: 'DEPOSIT' | 'WITHDRAWAL') => {
        setBusy(true);
        if (await run(() => MensaService.addMovement(type, amount!, text), type === 'DEPOSIT' ? 'Versamento registrato.' : 'Prelievo registrato.')) { setAmountText(''); setText(''); }
        setBusy(false);
    };
    // Estratto conto: movimenti a mano e quote di cassa delle spese insieme.
    const rows = [
        ...data.movements.map(m => ({ id: m.id, at: m.date, text: m.description, by: m.by, amount: m.amount, off: !!m.isCancelled, manual: true })),
        ...data.expenses.filter(e => e.fundAmount !== 0).map(e => ({ id: e.id, at: e.createdAt, text: `Spesa: ${e.description}`, by: e.by, amount: -e.fundAmount, off: !!e.isCancelled, manual: false })),
    ].sort((a, b) => b.at.localeCompare(a.at));
    const invalid = busy || amount === null || amount <= 0;
    return (
        <div className="space-y-4">
            <section className={card}>
                <span className={label}>Saldo della cassa turno</span>
                <p className={`text-4xl font-black ${data.settings.fundBalance < 0 ? 'text-red-600' : 'text-slate-800'}`}>{euro(data.settings.fundBalance)}</p>
                <p className="text-xs text-slate-500 mt-1">È separata dalla cassa del bar.</p>
                <div className="grid sm:grid-cols-2 gap-2 mt-4">
                    <input aria-label="Importo" inputMode="decimal" placeholder="Importo €" value={amountText} onChange={e => setAmountText(e.target.value)} className={field} />
                    <input aria-label="Motivo" maxLength={160} placeholder="Motivo" value={text} onChange={e => setText(e.target.value)} className={field} />
                    <button disabled={invalid} onClick={() => add('DEPOSIT')} className="bg-green-600 text-white font-bold py-3 rounded-xl disabled:opacity-40">Versa</button>
                    <button disabled={invalid} onClick={() => add('WITHDRAWAL')} className="bg-slate-700 text-white font-bold py-3 rounded-xl disabled:opacity-40">Preleva</button>
                </div>
            </section>
            <section className={card}>
                <h2 className="font-black text-slate-800 mb-2">Movimenti</h2>
                {rows.length === 0 && <p className="text-sm text-slate-500">Ancora nessun movimento.</p>}
                <ul className="divide-y divide-slate-100">
                    {rows.map(r => (
                        <li key={r.id} className={`py-3 flex items-center gap-3 ${r.off ? 'opacity-50' : ''}`}>
                            <span className="flex-1 min-w-0"><b className={`block truncate text-slate-800 ${r.off ? 'line-through' : ''}`}>{r.text}</b><span className="text-xs text-slate-500">{dayLabel(r.at)}, {r.by}{r.off && ', annullato'}</span></span>
                            <b className={r.amount < 0 ? 'text-red-600' : 'text-green-700'}>{r.amount > 0 && '+'}{euro(r.amount)}</b>
                            {r.manual && !r.off && <button className={`${small} border-red-300 text-red-700`} onClick={() => { if (window.confirm('Annullare questo movimento?')) run(() => MensaService.cancelMovement(r.id), 'Movimento annullato.'); }}>Annulla</button>}
                            {r.manual && r.off && level >= 3 && <button className={`${small} border-red-600 text-red-700`} onClick={() => { if (window.confirm('Eliminare per sempre questo movimento?')) run(() => MensaService.deleteMovement(r.id), 'Movimento eliminato.'); }}>Elimina</button>}
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
};

const Cards: React.FC<SectionProps & { people: People; records: Records; startDate: string }> = ({ data, level, run, people, records, startDate }) => {
    const { activeBarUser } = useBar();
    // Chi ha cambiato turno resta in elenco finché ha un saldo da sistemare.
    const former = Object.entries(data.cards).filter(([id]) => id !== TESSERA_TURNO && !people.some(p => p.id === id)).map(([id, c]) => ({ id, name: `${c.name} (non più nel turno)` }));
    const rows = [...people.map(p => ({ id: p.id, name: p.name })), { id: TESSERA_TURNO, name: 'Tessera Turno' }, ...former]
        .map(p => ({ ...p, n: voucherBalance(p.id, data.cards, records, startDate) }))
        .filter(p => p.n !== 0 || !former.some(f => f.id === p.id));
    const edit = (id: string, name: string, n: number) => {
        const v = window.prompt(`Buoni disponibili di ${name}:`, String(n));
        if (v === null) return;
        if (!/^-?\d+$/.test(v.trim())) return run(async () => { throw new Error('Scrivi un numero intero.'); });
        run(() => MensaService.saveCard(id, Number(v)), `Saldo di ${name} aggiornato.`);
    };
    return (
        <section className={card}>
            <p className="text-sm text-slate-500 mb-3">Ogni presenza nel turnario dal {dayLabel(startDate)} vale un buono da {euro(data.settings.voucherValue)}. Se una presenza viene corretta, il saldo si aggiorna da solo. I buoni delle sostituzioni vanno alla Tessera Turno.</p>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {rows.map(p => (
                    <div key={p.id} className={`rounded-xl border-2 p-3 flex items-center gap-3 ${p.id === activeBarUser?.id ? 'border-orange-400 bg-orange-50' : 'border-slate-200'}`}>
                        <p className="flex-1 min-w-0 font-bold text-slate-800 truncate">{p.name}</p>
                        <span className={`text-2xl font-black tabular-nums ${p.n < 0 ? 'text-red-600' : 'text-slate-800'}`}>{p.n}</span>
                        {level >= 2 && <button onClick={() => edit(p.id, p.name, p.n)} aria-label={`Correggi i buoni di ${p.name}`} className={`${small} border-slate-300 text-slate-600`}>✏️</button>}
                    </div>
                ))}
            </div>
        </section>
    );
};

const Month: React.FC<{ data: MensaData; people: People; records: Records; startDate: string; today: string; shift: Shift }> = ({ data, people, records, startDate, today, shift }) => {
    const { tenant } = useBar();
    const [month, setMonth] = useState(today.slice(0, 7));
    const value = data.settings.voucherValue;
    const from = startDate > `${month}-01` ? startDate : `${month}-01`;
    const rows = [...people.map(p => ({ id: p.id, name: p.name })), { id: TESSERA_TURNO, name: 'Tessera Turno' }].map(p => {
        const earned = earnedVouchers(p.id, records, from, `${month}-31`);
        const spent = spentVouchers(p.id, data.expenses, month);
        return { ...p, earned, spent, due: (earned - spent) * value };
    });
    const expenses = data.expenses.filter(e => !e.isCancelled && e.date.startsWith(month));
    const title = new Date(`${month}-15T12:00:00`).toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
    const cell = 'py-2 px-2 text-right tabular-nums';
    return (
        <section className={`${card} print:shadow-none print:border-0`}>
            <div className="flex items-end gap-3 mb-4 print:hidden">
                <div className="flex-1"><label className={label} htmlFor="mensa-month">Mese</label><input id="mensa-month" type="month" max={today.slice(0, 7)} value={month} onChange={e => { if (e.target.value) setMonth(e.target.value); }} className={field} /></div>
                <button onClick={() => window.print()} className={primary}>Stampa</button>
            </div>
            <div className="hidden print:block text-center mb-6"><h1 className="text-xl font-black">{sedeFullName(tenant)}</h1></div>
            <h2 className="font-black text-slate-800 mb-1 capitalize">Mensa turno {shift.toUpperCase()}, {title}</h2>
            <p className="text-sm text-slate-500 mb-3">{expenses.length} spese per {euro(expenses.reduce((n, e) => n + e.amount, 0))}. Cassa turno a oggi: {euro(data.settings.fundBalance)}.</p>
            <table className="w-full text-sm">
                <thead><tr className="text-xs uppercase text-slate-500 border-b-2 border-slate-200"><th className="py-2 text-left">Nome</th><th className={cell}>Maturati</th><th className={cell}>Usati</th><th className={cell}>Conguaglio</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                    {rows.map(r => (
                        <tr key={r.id}>
                            <td className="py-2 font-bold text-slate-800">{r.name}</td><td className={cell}>{r.earned}</td><td className={cell}>{r.spent}</td>
                            <td className={`${cell} font-bold ${r.due > 0 ? 'text-red-600' : r.due < 0 ? 'text-green-700' : 'text-slate-500'}`}>{r.due > 0 ? `versa ${euro(r.due)}` : r.due < 0 ? `riceve ${euro(-r.due)}` : 'pari'}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="text-xs text-slate-500 mt-3">Conguaglio = buoni maturati meno buoni usati, per {euro(value)}. Chi ne ha usati meno versa in cassa turno, chi ne ha usati di più riceve.</p>
        </section>
    );
};

const Settings: React.FC<SectionProps> = ({ data, run }) => {
    const [value, setValue] = useState(data.settings.voucherValue.toFixed(2).replace('.', ','));
    const [counted, setCounted] = useState('');
    const v = parseAmount(value);
    const c = parseAmount(counted);
    return (
        <div className="space-y-4 max-w-2xl mx-auto">
            <section className={card}>
                <label className={label} htmlFor="mensa-value">Valore di un buono (€)</label>
                <div className="flex gap-2"><input id="mensa-value" inputMode="decimal" className={field} value={value} onChange={e => setValue(e.target.value)} /><button className={primary} disabled={v === null || v <= 0} onClick={() => run(() => MensaService.saveVoucherValue(v!), 'Valore aggiornato.')}>Salva</button></div>
                <p className="text-xs text-slate-500 mt-2">Vale per le prossime spese; quelle già registrate non cambiano.</p>
            </section>
            <section className={card}>
                <label className={label} htmlFor="mensa-count">Contanti contati in cassa turno (€)</label>
                <div className="flex gap-2"><input id="mensa-count" inputMode="decimal" placeholder={data.settings.fundBalance.toFixed(2).replace('.', ',')} className={field} value={counted} onChange={e => setCounted(e.target.value)} /><button className={primary} disabled={c === null} onClick={async () => { if (await run(() => MensaService.adjustFund(c!, 'Correzione saldo'), 'Saldo corretto.')) setCounted(''); }}>Correggi</button></div>
                <p className="text-xs text-slate-500 mt-2">Porta il saldo a questa cifra e lascia la correzione tra i movimenti.</p>
            </section>
        </div>
    );
};

export default MensaView;
