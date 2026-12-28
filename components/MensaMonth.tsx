import React, { useState } from 'react';
import { AttendanceRecord, Shift, StaffMember } from '../types';
import { useBar } from '../contexts/BarContext';
import { MensaData, MensaService } from '../services/mensaService';
import { accountHolders, dayLabel, euro, monthLabel, MonthRow, monthRow, personPayments, quoteLabel } from '../utils/mensa';
import { sedeFullName } from '../utils/tenant';

interface Props {
    data: MensaData;
    people: StaffMember[];
    records: AttendanceRecord[];
    startDate: string;
    today: string;
    shift: Shift;
    cash: number;
    run: (fn: () => Promise<unknown>, ok?: string) => Promise<boolean>;
}

const cell = 'py-2 px-2 text-right tabular-nums';

/** Riepilogo di fine mese: presenze, già versato e quanto resta da pagare, in buoni o in contanti. */
const MensaMonth: React.FC<Props> = ({ data, people, records, startDate, today, shift, cash, run }) => {
    const { tenant, activeBarUser } = useBar();
    const [month, setMonth] = useState(today.slice(0, 7));
    const [paying, setPaying] = useState<string | null>(null);
    const value = data.settings.voucherValue;
    const rows = accountHolders(people, data.cards)
        .map(p => ({ ...monthRow(p, month, startDate, data, records), isFormer: p.isFormer }))
        .filter(r => !r.isFormer || r.due !== 0 || r.presences > 0);
    const sum = (f: (r: MonthRow) => number) => rows.reduce((n, r) => n + f(r), 0);
    const toPay = sum(r => Math.max(0, r.due));
    const paidVouchers = sum(r => r.paidVouchers);
    const paidCash = sum(r => r.paidCash);
    const hasCarried = rows.some(r => r.carried !== 0);

    const paid = (r: MonthRow) => [r.paidVouchers > 0 && quoteLabel(r.paidVouchers), r.paidCash > 0 && euro(r.paidCash)].filter(Boolean).join(' + ');
    const due = (r: MonthRow) => r.due > 0 ? `${quoteLabel(r.due)} o ${euro(r.due * value)}` : r.due < 0 ? `in credito di ${quoteLabel(-r.due)}` : 'a posto';
    const color = (r: MonthRow) => r.due > 0 ? 'text-red-600' : 'text-green-700';
    const current = rows.find(r => r.id === paying);

    return (
        <section className="bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6 print:shadow-none print:border-0">
            <div className="flex items-end gap-3 mb-4 print:hidden">
                <div className="flex-1">
                    <label className="text-xs font-bold text-slate-500 uppercase block mb-1" htmlFor="mensa-month">Mese</label>
                    <input id="mensa-month" type="month" max={today.slice(0, 7)} value={month} onChange={e => { if (e.target.value) setMonth(e.target.value); }} className="w-full border border-slate-300 rounded-lg p-3 font-bold text-slate-700 bg-white" />
                </div>
                <button onClick={() => window.print()} className="bg-slate-800 text-white font-bold px-4 py-3 rounded-xl">Stampa</button>
            </div>
            <h1 className="hidden print:block text-center text-xl font-black mb-6">{sedeFullName(tenant)}</h1>
            <h2 className="font-black text-slate-800 capitalize">Mensa turno {shift.toUpperCase()}, {monthLabel(month)}</h2>
            <p className="text-sm text-slate-600 mt-1 mb-4">
                Da incassare: <b>{quoteLabel(toPay)} o {euro(toPay * value)}</b>. Pagati finora: {quoteLabel(paidVouchers)} e {euro(paidCash)}.
                <span className="hidden print:inline"> In cassa turno a oggi: {euro(cash)} e {quoteLabel(data.settings.fundVouchers)}.</span>
            </p>

            {/* Telefono: una scheda per persona */}
            <ul className="md:hidden print:hidden divide-y divide-slate-100">
                {rows.map(r => (
                    <li key={r.id} className={`py-3 flex items-center gap-3 ${r.id === activeBarUser?.id ? 'bg-orange-50 -mx-2 px-2 rounded-lg' : ''}`}>
                        <div className="flex-1 min-w-0">
                            <p className="font-bold text-slate-800 truncate">{r.name}</p>
                            <p className="text-xs text-slate-500">
                                {r.presences} presenze, {r.used} nelle spese
                                {r.carried !== 0 && `, ${r.carried > 0 ? 'arretrati' : 'credito'} ${Math.abs(r.carried)}`}
                                {paid(r) && `, pagato ${paid(r)}`}
                            </p>
                            <p className={`text-sm font-bold ${color(r)}`}>{due(r)}</p>
                        </div>
                        <PayButton row={r} onClick={() => setPaying(r.id)} />
                    </li>
                ))}
            </ul>

            <table className="hidden md:table print:table w-full text-sm">
                <thead><tr className="text-xs uppercase text-slate-500 border-b-2 border-slate-200">
                    <th className="py-2 text-left">Nome</th><th className={cell}>Presenze</th><th className={cell}>Buoni nelle spese</th>
                    {hasCarried && <th className={cell}>Mesi prima</th>}
                    <th className={cell}>Pagato</th><th className={cell}>Da pagare</th><th className="print:hidden" />
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                    {rows.map(r => (
                        <tr key={r.id} className={r.id === activeBarUser?.id ? 'bg-orange-50 print:bg-white' : ''}>
                            <td className="py-2 font-bold text-slate-800">{r.name}</td>
                            <td className={cell}>{r.presences}</td><td className={cell}>{r.used}</td>
                            {hasCarried && <td className={cell}>{r.carried}</td>}
                            <td className={cell}>{paid(r) || '0'}</td>
                            <td className={`${cell} font-bold ${color(r)}`}>{due(r)}</td>
                            <td className="py-2 pl-2 text-right print:hidden"><PayButton row={r} onClick={() => setPaying(r.id)} /></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="text-xs text-slate-500 mt-3">Ogni presenza vale un buono da {euro(value)}. Da pagare = presenze meno i buoni già messi nelle spese e i pagamenti fatti.</p>

            {current && <PayDialog key={current.id} row={current} month={month} data={data} run={run} onClose={() => setPaying(null)} />}
        </section>
    );
};

const PayButton: React.FC<{ row: MonthRow; onClick: () => void }> = ({ row, onClick }) => {
    const open = row.due > 0;
    const hasPaid = row.paidVouchers > 0 || row.paidCash > 0;
    if (!open && !hasPaid) return null;
    return <button onClick={onClick} aria-label={`${open ? 'Registra il pagamento' : 'Vedi i pagamenti'} di ${row.name}`}
        className={`text-xs font-bold rounded-lg px-3 py-2 border flex-shrink-0 ${open ? 'bg-orange-600 border-orange-600 text-white' : 'border-slate-300 text-slate-600'}`}>{open ? 'Paga' : 'Pagamenti'}</button>;
};

const PayDialog: React.FC<{ row: MonthRow; month: string; data: MensaData; run: Props['run']; onClose: () => void }> = ({ row, month, data, run, onClose }) => {
    const value = data.settings.voucherValue;
    const max = Math.max(0, row.due);
    const [vouchers, setVouchers] = useState(0);
    const [cashQuotas, setCashQuotas] = useState(0);
    const [busy, setBusy] = useState(false);
    const left = max - vouchers - cashQuotas;
    const payments = personPayments(row.id, data.movements, m => m === month);
    const save = async () => {
        setBusy(true);
        const ok = await run(() => MensaService.addPayment(row.id, month, vouchers, cashQuotas), `Pagamento di ${row.name} registrato.`);
        setBusy(false);
        if (ok) onClose();
    };
    const line = (title: string, detail: string, n: number, set: (n: number) => void) => (
        <div className="flex items-center gap-3 py-2">
            <div className="flex-1"><p className="font-bold text-slate-800">{title}</p><p className="text-xs text-slate-500">{detail}</p></div>
            <button onClick={() => set(n - 1)} disabled={n === 0} aria-label={`${title}: uno in meno`} className="w-11 h-11 rounded-full bg-slate-100 text-xl font-black text-slate-700 disabled:opacity-30">−</button>
            <span className="w-7 text-center text-lg font-black tabular-nums">{n}</span>
            <button onClick={() => set(n + 1)} disabled={left <= 0} aria-label={`${title}: uno in più`} className="w-11 h-11 rounded-full bg-orange-500 text-xl font-black text-white disabled:opacity-30">+</button>
        </div>
    );
    return (
        <div className="fixed inset-0 z-[100] bg-black/60 flex items-end sm:items-center justify-center sm:p-4 print:hidden" onClick={() => !busy && onClose()}>
            <div role="dialog" aria-modal="true" aria-label={`Pagamento di ${row.name}`} className="bg-white w-full max-w-md rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <h3 className="text-lg font-black text-slate-800">{row.name}</h3>
                <p className="text-sm text-slate-600 mb-3">{max > 0 ? <>Mensa di {monthLabel(month)}: <b>{quoteLabel(max)} o {euro(max * value)}</b></> : `Mensa di ${monthLabel(month)}: a posto`}</p>
                {max > 0 && <>
                    <div className="grid grid-cols-2 gap-2 mb-2">
                        <button onClick={() => { setVouchers(max); setCashQuotas(0); }} className="border border-orange-300 text-orange-700 text-sm font-bold rounded-lg py-2">Tutto in buoni</button>
                        <button onClick={() => { setCashQuotas(max); setVouchers(0); }} className="border border-orange-300 text-orange-700 text-sm font-bold rounded-lg py-2">Tutto in contanti</button>
                    </div>
                    {line('Buoni pasto', 'lasciati in cassa turno', vouchers, setVouchers)}
                    {line('Quote in contanti', `${euro(cashQuotas * value)} in cassa turno`, cashQuotas, setCashQuotas)}
                    <p className="text-sm font-bold text-slate-600 my-3">{left > 0 ? `Resterebbero da pagare ${quoteLabel(left)} o ${euro(left * value)}` : 'Così il mese è a posto.'}</p>
                </>}
                {payments.length > 0 && (
                    <div className="border-t border-slate-100 pt-3 mb-3">
                        <p className="text-xs font-bold text-slate-500 uppercase mb-1">Pagamenti registrati</p>
                        {payments.map(p => (
                            <div key={p.id} className="flex items-center gap-3 py-1 text-sm">
                                <span className="flex-1"><b>{[p.vouchers ? quoteLabel(p.vouchers) : '', p.amount ? euro(p.amount) : ''].filter(Boolean).join(' + ')}</b><span className="block text-xs text-slate-500">{dayLabel(p.date)}, registrato da {p.by}</span></span>
                                <button className="text-xs font-bold rounded-lg px-3 py-2 border border-red-300 text-red-700" onClick={() => { if (window.confirm('Annullare questo pagamento? Le quote tornano da pagare.')) run(() => MensaService.cancelMovement(p.id), 'Pagamento annullato.'); }}>Annulla</button>
                            </div>
                        ))}
                    </div>
                )}
                <div className="flex gap-3">
                    <button onClick={onClose} disabled={busy} className="flex-1 border border-slate-300 text-slate-600 font-bold py-3 rounded-xl">Chiudi</button>
                    {max > 0 && <button onClick={save} disabled={busy || vouchers + cashQuotas === 0} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl disabled:opacity-40">{busy ? 'Salvataggio…' : 'Registra il pagamento'}</button>}
                </div>
            </div>
        </div>
    );
};

export default MensaMonth;
