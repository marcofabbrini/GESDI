import React, { useState } from 'react';
import { AttendanceRecord, Shift, StaffMember } from '../types';
import { useBar } from '../contexts/BarContext';
import { MensaData, MensaService } from '../services/mensaService';
import { accountHolders, amountInput, cents, dayLabel, euro, inVouchers, monthLabel, MonthRow, monthRow, parseAmount, personPayments, voucherLabel } from '../utils/mensa';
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
    const toPay = cents(sum(r => Math.max(0, r.due)));
    const paidVouchers = sum(r => r.paidVouchers);
    const paidCash = cents(sum(r => r.paidCash));
    const hasCarried = rows.some(r => r.carried !== 0);

    const paid = (r: MonthRow) => [r.paidVouchers > 0 && voucherLabel(r.paidVouchers), r.paidCash > 0 && euro(r.paidCash)].filter(Boolean).join(' + ');
    const due = (r: MonthRow) => r.due > 0 ? euro(r.due) : r.due < 0 ? `in credito di ${euro(-r.due)}` : 'a posto';
    const alternative = (r: MonthRow) => r.due >= value ? `o ${inVouchers(r.due, value)}` : '';
    const color = (r: MonthRow) => r.due > 0 ? 'text-red-600' : 'text-green-700';
    const current = rows.find(r => r.id === paying);

    return (
        <section className="bg-white rounded-xl shadow-md border border-slate-200 p-4 md:p-6 print:shadow-none print:border-0">
            <div className="flex items-end gap-3 mb-4 print:hidden">
                <div className="flex-1">
                    <label className="text-xs font-bold text-slate-500 uppercase block mb-1" htmlFor="mensa-month">Mese</label>
                    <input id="mensa-month" type="month" min={startDate.slice(0, 7)} max={today.slice(0, 7)} value={month} onChange={e => { if (e.target.value) setMonth(e.target.value); }} className="w-full border border-slate-300 rounded-lg p-3 font-bold text-slate-700 bg-white" />
                </div>
                <button onClick={() => window.print()} className="bg-slate-800 text-white font-bold px-4 py-3 rounded-xl">Stampa</button>
            </div>
            <h1 className="hidden print:block text-center text-xl font-black mb-6">{sedeFullName(tenant)}</h1>
            <h2 className="font-black text-slate-800 capitalize">Mensa turno {shift.toUpperCase()}, {monthLabel(month)}</h2>
            <p className="text-sm text-slate-600 mt-1 mb-4">
                Da incassare: <b>{euro(toPay)}</b>. Pagati finora a fine mese: {voucherLabel(paidVouchers)} e {euro(paidCash)}.
                <span className="hidden print:inline"> In cassa turno a oggi: {euro(cash)} e {voucherLabel(data.settings.fundVouchers)} sulla tessera.</span>
            </p>

            {/* Telefono: una scheda per persona */}
            <ul className="md:hidden print:hidden divide-y divide-slate-100">
                {rows.map(r => (
                    <li key={r.id} className={`py-3 flex items-center gap-3 ${r.id === activeBarUser?.id ? 'bg-orange-50 -mx-2 px-2 rounded-lg' : ''}`}>
                        <div className="flex-1 min-w-0">
                            <p className="font-bold text-slate-800 truncate">{r.name}</p>
                            <p className="text-xs text-slate-500">
                                {r.presences} presenze: {euro(r.cost)}{r.advanced > 0 && `, già pagato in spese ${euro(r.advanced)}`}
                                {r.carried !== 0 && `, ${r.carried > 0 ? 'arretrati' : 'credito'} ${euro(Math.abs(r.carried))}`}
                                {paid(r) && `, pagato ${paid(r)}`}
                            </p>
                            <p className={`text-sm font-bold ${color(r)}`}>{due(r)} <span className="font-medium text-slate-500">{alternative(r)}</span></p>
                        </div>
                        <PayButton row={r} onClick={() => setPaying(r.id)} />
                    </li>
                ))}
            </ul>

            <table className="hidden md:table print:table w-full text-sm">
                <thead><tr className="text-xs uppercase text-slate-500 border-b-2 border-slate-200">
                    <th className="py-2 text-left">Nome</th><th className={cell}>Presenze</th><th className={cell}>Costo</th><th className={cell}>Pagato in spese</th>
                    {hasCarried && <th className={cell}>Mesi prima</th>}
                    <th className={cell}>Pagato a fine mese</th><th className={cell}>Da pagare</th><th className="print:hidden" />
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                    {rows.map(r => (
                        <tr key={r.id} className={r.id === activeBarUser?.id ? 'bg-orange-50 print:bg-white' : ''}>
                            <td className="py-2 font-bold text-slate-800">{r.name}</td>
                            <td className={cell}>{r.presences}</td><td className={cell}>{euro(r.cost)}</td><td className={cell}>{euro(r.advanced)}</td>
                            {hasCarried && <td className={cell}>{euro(r.carried)}</td>}
                            <td className={cell}>{paid(r) || euro(0)}</td>
                            <td className={`${cell} font-bold ${color(r)}`}>{due(r)}<span className="block text-xs font-medium text-slate-500">{alternative(r)}</span></td>
                            <td className="py-2 pl-2 text-right print:hidden"><PayButton row={r} onClick={() => setPaying(r.id)} /></td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="text-xs text-slate-500 mt-3">Ogni presenza vale un buono da {euro(value)}. Da pagare = costo delle presenze meno quello che ognuno ha già pagato nelle spese e a fine mese. Le sostituzioni non compaiono: il loro buono è sulla tessera della cassa turno.</p>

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
    const [cashText, setCashText] = useState('');
    const [busy, setBusy] = useState(false);
    const cash = cashText.trim() === '' ? 0 : parseAmount(cashText);
    const left = cents(max - vouchers * value - (cash ?? 0));
    // Un buono non si divide: l'ultimo può superare di poco il dovuto, i contanti no.
    const valid = cash !== null && cash >= 0 && (vouchers > 0 || cash > 0) && left > (vouchers > 0 ? -value : -0.01);
    const allVouchers = Math.ceil(cents(max / value) - 1e-9);
    const payments = personPayments(row.id, data.movements, m => m === month);
    const save = async () => {
        setBusy(true);
        const ok = await run(() => MensaService.addPayment(row.id, month, vouchers, cash!), `Pagamento di ${row.name} registrato.`);
        setBusy(false);
        if (ok) onClose();
    };
    return (
        <div className="fixed inset-0 z-[100] bg-black/60 flex items-end sm:items-center justify-center sm:p-4 print:hidden" onClick={() => !busy && onClose()}>
            <div role="dialog" aria-modal="true" aria-label={`Pagamento di ${row.name}`} className="bg-white w-full max-w-md rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
                <h3 className="text-lg font-black text-slate-800">{row.name}</h3>
                <p className="text-sm text-slate-600 mb-3">{max > 0 ? <>Mensa di {monthLabel(month)}: <b>{euro(max)}</b>{max >= value && ` o ${inVouchers(max, value)}`}</> : `Mensa di ${monthLabel(month)}: a posto`}</p>
                {max > 0 && <>
                    <div className="grid grid-cols-2 gap-2 mb-2">
                        <button onClick={() => { setVouchers(allVouchers); setCashText(''); }} className="border border-orange-300 text-orange-700 text-sm font-bold rounded-lg py-2">Tutto in buoni</button>
                        <button onClick={() => { setCashText(amountInput(max)); setVouchers(0); }} className="border border-orange-300 text-orange-700 text-sm font-bold rounded-lg py-2">Tutto in contanti</button>
                    </div>
                    <div className="flex items-center gap-3 py-2">
                        <div className="flex-1"><p className="font-bold text-slate-800">Buoni pasto</p><p className="text-xs text-slate-500">{euro(vouchers * value)} sulla tessera della cassa</p></div>
                        <button onClick={() => setVouchers(vouchers - 1)} disabled={vouchers === 0} aria-label="Un buono in meno" className="w-11 h-11 rounded-full bg-slate-100 text-xl font-black text-slate-700 disabled:opacity-30">−</button>
                        <span className="w-7 text-center text-lg font-black tabular-nums">{vouchers}</span>
                        <button onClick={() => setVouchers(vouchers + 1)} disabled={left <= 0} aria-label="Un buono in più" className="w-11 h-11 rounded-full bg-orange-500 text-xl font-black text-white disabled:opacity-30">+</button>
                    </div>
                    <label className="flex items-center gap-3 py-2">
                        <span className="flex-1 font-bold text-slate-800">Contanti (€)</span>
                        <input inputMode="decimal" placeholder="0,00" value={cashText} onChange={e => setCashText(e.target.value)} className="w-32 border border-slate-300 rounded-lg p-3 text-right text-base font-bold text-slate-800" />
                    </label>
                    <p className="text-sm font-bold text-slate-600 my-3">{left > 0 ? `Resterebbero da pagare ${euro(left)}` : left === 0 ? 'Così il conto è a posto.' : valid ? `Resta un credito di ${euro(-left)} per il mese dopo.` : "L'importo supera quanto c'è da pagare."}</p>
                </>}
                {payments.length > 0 && (
                    <div className="border-t border-slate-100 pt-3 mb-3">
                        <p className="text-xs font-bold text-slate-500 uppercase mb-1">Pagamenti registrati</p>
                        {payments.map(p => (
                            <div key={p.id} className="flex items-center gap-3 py-1 text-sm">
                                <span className="flex-1"><b>{[p.vouchers ? voucherLabel(p.vouchers) : '', p.amount ? euro(p.amount) : ''].filter(Boolean).join(' + ')}</b><span className="block text-xs text-slate-500">{dayLabel(p.date)}, registrato da {p.by}</span></span>
                                <button className="text-xs font-bold rounded-lg px-3 py-2 border border-red-300 text-red-700" onClick={() => { if (window.confirm('Annullare questo pagamento? La somma torna da pagare.')) run(() => MensaService.cancelMovement(p.id), 'Pagamento annullato.'); }}>Annulla</button>
                            </div>
                        ))}
                    </div>
                )}
                <div className="flex gap-3">
                    <button onClick={onClose} disabled={busy} className="flex-1 border border-slate-300 text-slate-600 font-bold py-3 rounded-xl">Chiudi</button>
                    {max > 0 && <button onClick={save} disabled={busy || !valid} className="flex-[2] bg-orange-600 text-white font-bold py-3 rounded-xl disabled:opacity-40">{busy ? 'Salvataggio…' : 'Registra il pagamento'}</button>}
                </div>
            </div>
        </div>
    );
};

export default MensaMonth;
