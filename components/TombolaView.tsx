import React, { useEffect, useMemo, useState } from 'react';
import { StaffMember, TombolaTicket } from '../types';
import { BackArrowIcon, SettingsIcon } from './Icons';
import { useTombola } from '../contexts/TombolaContext';
import { useBar } from '../contexts/BarContext';
import TombolaRules, { rulesHiddenByUser } from './TombolaRules';
import { allPrizesAssigned, PRIZE_HINTS, prizeValueLabel, ticketGrid, ticketRows, totalCollected } from '../utils/tombola';

interface TombolaViewProps {
    onGoBack: () => void;
    staff: StaffMember[];
    onStartGame: () => Promise<void>;
    onOpenSettings?: () => void;
}

/** Livello minimo per gestire la tombola (regia): amministratore / capo distaccamento. */
export function useCanManageTombola(): boolean {
    const { activeBarUser, availableRoles } = useBar();
    return useMemo(() => {
        if (!activeBarUser) return false;
        if (activeBarUser.role === 'super-admin') return true;
        const def = availableRoles.find(r => r.id === activeBarUser.role);
        return def ? def.level >= 3 : false;
    }, [activeBarUser, availableRoles]);
}

const MODE_LABEL = { manual: 'Manuale', auto: 'Automatica', bag: 'Sacchetto' } as const;

const Snow: React.FC = () => (
    <div className="pointer-events-none fixed inset-0 overflow-hidden z-0" aria-hidden>
        <style>{`@keyframes tmb-fall{0%{transform:translateY(-10vh)}100%{transform:translateY(110vh)}}`}</style>
        {Array.from({ length: 28 }, (_, i) => (
            <span key={i} className="absolute text-white/70 select-none"
                style={{ left: `${(i * 37) % 100}%`, top: 0, fontSize: `${8 + (i % 4) * 4}px`, animation: `tmb-fall ${9 + (i % 7) * 2}s linear ${-(i * 1.3)}s infinite` }}>❄</span>
        ))}
    </div>
);

const TombolaView: React.FC<TombolaViewProps> = ({ onGoBack, staff, onStartGame, onOpenSettings }) => {
    const { config, tickets, results, extract, undoLast, endGame, updateConfig, payPrize, newGame, refundTicket, convertPrizeToCredit } = useTombola();
    const { activeBarUser } = useBar();
    const canManage = useCanManageTombola();

    const [playerId, setPlayerId] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [now, setNow] = useState(Date.now());
    const [payingId, setPayingId] = useState<string | null>(null);
    const [showRules, setShowRules] = useState(() => !rulesHiddenByUser());

    const extracted = config?.extractedNumbers || [];
    const extractedSet = useMemo(() => new Set(extracted), [extracted]);
    const last = extracted[extracted.length - 1];
    const title = config?.title || 'Tombola di Natale';
    const mode = config?.extractionMode || 'manual';
    const interval = Math.max(3, config?.autoIntervalSec || 20);
    const finished = allPrizesAssigned(results);

    // Giocatori con cartelle
    const players = useMemo(() => {
        const map = new Map<string, { id: string; name: string; icon: string; count: number }>();
        tickets.forEach(t => {
            const p = map.get(t.playerId) || { id: t.playerId, name: t.playerName, icon: staff.find(s => s.id === t.playerId)?.icon || '👤', count: 0 };
            p.count++;
            map.set(t.playerId, p);
        });
        return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
    }, [tickets, staff]);

    // Di default mostra le cartelle di chi ha fatto l'accesso.
    useEffect(() => {
        if (playerId === null && activeBarUser && players.some(p => p.id === activeBarUser.id)) setPlayerId(activeBarUser.id);
    }, [players, activeBarUser, playerId]);

    // Vincite per cartella (per evidenziare le righe vincenti)
    const winsByTicket = useMemo(() => {
        const m = new Map<string, { label: string; row?: number }[]>();
        results.forEach(r => r.winners.forEach(w => {
            if (!m.has(w.ticketId)) m.set(w.ticketId, []);
            m.get(w.ticketId)!.push({ label: r.label, row: w.row });
        }));
        return m;
    }, [results]);

    // ESTRAZIONE AUTOMATICA: gira sul dispositivo di regia (chi gestisce la tombola e ha la pagina aperta).
    useEffect(() => {
        if (!config || !canManage || config.status !== 'active' || mode !== 'auto' || !config.autoRunning) return;
        const tick = setInterval(async () => {
            setNow(Date.now());
            const lastTs = config.lastExtraction ? new Date(config.lastExtraction).getTime() : 0;
            if (Date.now() - lastTs >= interval * 1000 && extracted.length < 90) {
                try { await extract(undefined, interval * 800); } catch { /* riprova al giro dopo */ }
            }
        }, 1000);
        return () => clearInterval(tick);
    }, [config, canManage, mode, interval, extracted.length, extract]);

    // In automatico si ferma da sola quando tutti i premi sono assegnati.
    useEffect(() => {
        if (canManage && config?.status === 'active' && config.autoRunning && finished) updateConfig({ autoRunning: false });
    }, [finished, canManage, config?.status, config?.autoRunning, updateConfig]);

    if (!config) return <div className="flex items-center justify-center min-h-dvh">Caricamento Tombola...</div>;
    if (!config.visible && !canManage) return (
        <div className="flex flex-col items-center justify-center min-h-dvh gap-4 bg-[#14532d] text-white p-6 text-center">
            <p className="text-lg font-bold">🎄 La tombola non è ancora disponibile.</p>
            <button onClick={onGoBack} className="px-5 py-2 rounded-full bg-white/20 font-bold">← Indietro</button>
        </div>
    );

    const run = async (fn: () => Promise<unknown>) => {
        if (busy) return;
        setBusy(true);
        try { await fn(); } catch (e: any) { alert(e?.message || 'Operazione non riuscita.'); } finally { setBusy(false); }
    };

    const sold = tickets.length;
    const collected = totalCollected(tickets, config);
    const canStart = sold >= (config.minTicketsToStart || 0) && sold > 0;
    const nextAutoIn = config.autoRunning && config.lastExtraction ? Math.max(0, Math.ceil((new Date(config.lastExtraction).getTime() + interval * 1000 - now) / 1000)) : null;

    const handleStart = () => run(async () => {
        if (!window.confirm(`Avviare la ${title}? Le vendite in cassa verranno chiuse.`)) return;
        await onStartGame();
    });
    const handleBag = (n: number) => {
        if (!canManage || config.status !== 'active' || mode !== 'bag' || extractedSet.has(n)) return;
        if (window.confirm(`Confermi l'uscita del numero ${n}?`)) run(() => extract(n));
    };
    const handlePay = (r: typeof results[number], method: 'credit' | 'cash' | 'item') => run(async () => {
        const names = r.winners.map(w => w.playerName);
        const each = r.winners.length > 1 ? ` (€${r.share.toFixed(2)} a testa)` : '';
        const what = method === 'item' ? (r.prize.item || 'premio in natura')
            : method === 'credit' ? `€${r.amount.toFixed(2)} come CREDITO BAR${each}, da spendere in cassa`
            : `€${r.amount.toFixed(2)} in CONTANTI dalla cassa bar`;
        if (!window.confirm(`${r.label}: consegnare ${what} a ${names.join(', ')}?`)) return;
        await payPrize({ prizeId: r.prize.id, method, amount: method === 'item' ? 0 : r.amount, share: r.share, winners: r.winners, title });
        setPayingId(null);
    });
    /** Premio già consegnato in contanti (o prima che esistesse il credito): lo converte in credito bar. */
    const handleConvert = (r: typeof results[number]) => run(async () => {
        const names = r.winners.map(w => w.playerName);
        const each = r.winners.length > 1 ? ` (€${r.share.toFixed(2)} a testa)` : '';
        if (!window.confirm(`${r.label}: convertire il premio di €${r.amount.toFixed(2)} in CREDITO BAR per ${names.join(', ')}${each}?\n\nL'uscita in contanti registrata alla consegna verrà annullata (il denaro resta in cassa). Fallo solo se i contanti NON sono stati dati davvero.`)) return;
        const res = await convertPrizeToCredit({
            gameId: 'config', prizeId: r.prize.id, title,
            credits: r.winners.map(w => ({ key: `tombola_${r.prize.id}_${w.ticketId}`, staffId: w.playerId, staffName: w.playerName, amount: r.share })),
            cashReason: `${title} – ${r.label}: ${names.join(', ')}`,
        });
        alert(res.cashReversed ? 'Premio convertito in credito bar. Uscita di cassa annullata.' : 'Premio convertito in credito bar. Non ho trovato un\'uscita di cassa da annullare.');
    });
    const handleNewGame = () => run(async () => {
        if (!window.confirm('Chiudere questa partita e prepararne una nuova? Cartelle e numeri verranno azzerati (prezzi e premi restano).')) return;
        await newGame({
            title, tickets: sold, collected, jackpot: config.jackpot, extracted,
            winners: results.map(r => ({
                prize: r.label, prizeId: r.prize.id, mode: r.prize.mode, amount: r.amount, share: r.share,
                winners: r.winners.map(w => w.playerName),
                winnerDetails: r.winners.map(w => ({ ticketId: w.ticketId, playerId: w.playerId, playerName: w.playerName })),
            })),
            paidPrizes: config.paidPrizes || [], prizePayments: config.prizePayments || {},
        });
    });

    const selectedTickets = tickets.filter(t => t.playerId === playerId).sort((a, b) => (a.serieId || '').localeCompare(b.serieId || '') || a.purchaseTime.localeCompare(b.purchaseTime));

    return (
        <div className="flex flex-col min-h-dvh relative font-sans bg-gradient-to-b from-[#0f3d2e] via-[#14532d] to-[#0b2b20]">
            <Snow />
            <header className="bg-[#7f1d1d] text-amber-100 p-3 shadow-2xl sticky top-0 z-50 border-b-4 border-amber-500 mt-[env(safe-area-inset-top)]">
                <div className="max-w-7xl mx-auto flex justify-between items-center gap-2">
                    <button onClick={onGoBack} className="flex items-center gap-1 font-bold hover:text-white">
                        <div className="w-10 h-10 rounded-full bg-black/20 flex items-center justify-center"><BackArrowIcon className="h-5 w-5" /></div>
                        <span className="text-sm hidden md:inline">Giochi</span>
                    </button>
                    <h1 className="text-lg md:text-2xl font-black uppercase tracking-widest text-amber-300 text-center" style={{ textShadow: '2px 2px 0 #450a0a' }}>
                        🎄 {title}
                    </h1>
                    <div className="flex items-center gap-2">
                        <button onClick={() => setShowRules(true)} title="Regole del gioco" aria-label="Regole del gioco" className="w-10 h-10 rounded-full bg-black/20 flex items-center justify-center text-lg font-black text-amber-200">?</button>
                        {canManage && onOpenSettings && (
                            <button onClick={onOpenSettings} title="Impostazioni (Pannello admin)" className="w-10 h-10 rounded-full bg-black/20 flex items-center justify-center"><SettingsIcon className="h-5 w-5" /></button>
                        )}
                        <div className="text-right bg-black/30 px-3 py-1 rounded-lg border border-amber-500/40">
                            <p className="text-[9px] uppercase font-bold text-amber-200">Montepremi</p>
                            <p className="text-lg md:text-xl font-black text-amber-300">€{config.jackpot.toFixed(2)}</p>
                        </div>
                    </div>
                </div>
            </header>

            <main className="relative z-10 flex-grow p-3 md:p-4 w-full max-w-7xl mx-auto space-y-4 pb-20">

                {!config.visible && (
                    canManage ? (
                        <section className="bg-amber-100 border-2 border-amber-400 rounded-2xl p-3 flex flex-col sm:flex-row items-center gap-3">
                            <p className="text-sm text-amber-900 flex-grow"><b>🙈 Tombola nascosta.</b> La vedono solo gli amministratori: non compare nei Giochi, nella pagina principale e in cassa.</p>
                            <button disabled={busy} onClick={() => run(() => updateConfig({ visible: true }))} className="px-4 py-2 rounded-xl font-bold text-xs uppercase bg-green-600 border-b-4 border-green-800 text-white shrink-0">Rendi visibile a tutti</button>
                        </section>
                    ) : null
                )}

                {/* STATO */}
                <section className="bg-white/95 rounded-2xl shadow-xl p-4 border-b-4 border-amber-400">
                    {config.status === 'pending' && (
                        <div className="flex flex-col md:flex-row md:items-center gap-3">
                            <div className="flex-grow">
                                <p className="text-xs font-black uppercase tracking-wider text-red-800">{config.salesOpen ? '🎁 Vendite aperte' : '⏳ Vendite chiuse'}</p>
                                <p className="text-sm text-stone-600 mt-1">
                                    {config.salesOpen
                                        ? <>Le cartelle si comprano <b>al bar</b>, in cassa: €{config.ticketPriceSingle.toFixed(2)} la cartella{config.bundleEnabled !== false && config.ticketPriceBundle > 0 && <>, €{config.ticketPriceBundle.toFixed(2)} la serie da 6</>}.</>
                                        : 'Le vendite delle cartelle non sono ancora aperte.'}
                                    {config.eventDate && <> Estrazione: <b>{new Date(config.eventDate).toLocaleString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</b>.</>}
                                </p>
                                <div className="mt-3">
                                    <div className="flex justify-between text-[11px] font-bold text-stone-500 mb-1"><span>Cartelle vendute</span><span>{sold} / {config.maxTickets}</span></div>
                                    <div className="w-full bg-stone-200 rounded-full h-3 overflow-hidden">
                                        <div className="bg-gradient-to-r from-red-600 via-amber-400 to-green-600 h-full transition-all" style={{ width: `${Math.min(100, (sold / Math.max(1, config.maxTickets)) * 100)}%` }} />
                                    </div>
                                </div>
                            </div>
                            {canManage && (
                                <div className="flex flex-col gap-2 md:w-64">
                                    <button disabled={busy} onClick={() => run(() => updateConfig({ salesOpen: !config.salesOpen }))} className={`px-4 py-2 rounded-xl font-bold text-xs uppercase border-b-4 ${config.salesOpen ? 'bg-stone-200 border-stone-400 text-stone-700' : 'bg-amber-400 border-amber-600 text-amber-950'}`}>
                                        {config.salesOpen ? 'Chiudi vendite' : 'Apri vendite in cassa'}
                                    </button>
                                    <button disabled={busy || !canStart} onClick={handleStart} className={`px-4 py-2 rounded-xl font-bold text-xs uppercase border-b-4 ${canStart ? 'bg-green-600 border-green-800 text-white' : 'bg-stone-200 border-stone-300 text-stone-400'}`}>
                                        Avvia estrazione
                                    </button>
                                    {!canStart && <p className="text-[10px] text-stone-400 text-center">Servono almeno {config.minTicketsToStart || 1} cartelle vendute</p>}
                                </div>
                            )}
                        </div>
                    )}

                    {config.status !== 'pending' && (
                        <div className="flex flex-col md:flex-row items-center gap-4">
                            <div className="flex items-center gap-4">
                                <div className="w-24 h-24 md:w-28 md:h-28 rounded-full bg-gradient-to-br from-red-500 to-red-800 shadow-[0_8px_20px_rgba(0,0,0,0.35)] flex items-center justify-center border-4 border-amber-300 shrink-0">
                                    <div className="w-16 h-16 md:w-20 md:h-20 rounded-full bg-white flex items-center justify-center text-4xl md:text-5xl font-black text-red-800">{last ?? '–'}</div>
                                </div>
                                <div>
                                    <p className="text-xs font-black uppercase tracking-wider text-red-800">{config.status === 'active' ? '🔔 Estrazione in corso' : '🏁 Partita conclusa'}</p>
                                    <p className="text-sm text-stone-600">Numeri usciti: <b>{extracted.length}</b> / 90 · Modalità: <b>{MODE_LABEL[mode]}</b></p>
                                    <p className="text-xs text-stone-400 mt-1">Ultimi: {extracted.slice(-6, -1).reverse().join(' · ') || '—'}</p>
                                </div>
                            </div>
                            {canManage && config.status === 'active' && (
                                <div className="md:ml-auto flex flex-wrap gap-2 justify-center">
                                    {mode === 'manual' && (
                                        <button disabled={busy || extracted.length >= 90} onClick={() => run(() => extract())} className="px-6 py-3 rounded-xl font-black text-sm uppercase bg-green-600 border-b-4 border-green-800 text-white active:translate-y-1 active:border-b-0">🎱 Estrai numero</button>
                                    )}
                                    {mode === 'auto' && (
                                        <button disabled={busy} onClick={() => run(() => updateConfig({ autoRunning: !config.autoRunning }))} className={`px-6 py-3 rounded-xl font-black text-sm uppercase border-b-4 text-white ${config.autoRunning ? 'bg-amber-500 border-amber-700' : 'bg-green-600 border-green-800'}`}>
                                            {config.autoRunning ? `⏸ Pausa${nextAutoIn !== null ? ` (prossimo tra ${nextAutoIn}s)` : ''}` : `▶ Avvia automatica (ogni ${interval}s)`}
                                        </button>
                                    )}
                                    {mode === 'bag' && (
                                        <span className="px-4 py-3 rounded-xl text-xs font-bold bg-amber-50 border border-amber-300 text-amber-900">👆 Tocca sul tabellone il numero uscito dal sacchetto</span>
                                    )}
                                    <button disabled={busy || extracted.length === 0} onClick={() => window.confirm(`Annullare l'ultimo numero (${last})?`) && run(() => undoLast())} className="px-4 py-3 rounded-xl font-bold text-xs uppercase bg-stone-200 border-b-4 border-stone-400 text-stone-700">↩ Annulla ultimo</button>
                                    <button disabled={busy} onClick={() => window.confirm('Terminare la partita? Non si potranno più estrarre numeri.') && run(() => endGame())} className="px-4 py-3 rounded-xl font-bold text-xs uppercase bg-stone-700 border-b-4 border-stone-900 text-white">Termina</button>
                                </div>
                            )}
                            {canManage && config.status === 'completed' && (
                                <div className="md:ml-auto">
                                    <button disabled={busy} onClick={handleNewGame} className="px-6 py-3 rounded-xl font-black text-xs uppercase bg-red-700 border-b-4 border-red-900 text-white">Prepara nuova partita</button>
                                </div>
                            )}
                        </div>
                    )}
                    {canManage && config.status === 'active' && finished && (
                        <p className="mt-3 text-center text-xs font-bold text-green-700 bg-green-50 border border-green-200 rounded-lg p-2">Tutti i premi sono stati assegnati: puoi terminare la partita e consegnare i premi.</p>
                    )}
                </section>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    {/* TABELLONE */}
                    <section className="lg:col-span-7">
                        <div className="bg-[#7f1d1d] rounded-2xl shadow-2xl p-3 border-4 border-amber-500 relative">
                            <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-amber-400 text-red-900 px-5 py-0.5 rounded-full text-[11px] font-black uppercase tracking-[0.2em] shadow">Tabellone</div>
                            <div className="grid grid-cols-10 gap-1 md:gap-1.5 mt-3 bg-[#5b1111] p-2 rounded-xl shadow-[inset_0_2px_10px_rgba(0,0,0,0.5)]">
                                {Array.from({ length: 90 }, (_, i) => i + 1).map(num => {
                                    const out = extractedSet.has(num);
                                    const isLast = num === last;
                                    const clickable = canManage && config.status === 'active' && mode === 'bag' && !out;
                                    return (
                                        <button key={num} type="button" onClick={() => handleBag(num)} disabled={!clickable}
                                            className={`aspect-square flex items-center justify-center font-black rounded-full text-xs md:text-sm transition-all
                                                ${out ? 'bg-gradient-to-br from-amber-100 to-amber-300 text-red-900 shadow-md' : 'bg-[#6b1515] text-red-300/60 shadow-[inset_0_1px_3px_rgba(0,0,0,0.6)]'}
                                                ${isLast ? 'ring-4 ring-green-400 scale-110 z-10' : ''}
                                                ${clickable ? 'hover:bg-amber-200 hover:text-red-900 cursor-pointer' : 'cursor-default'}`}>
                                            {num}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </section>

                    {/* PREMI */}
                    <section className="lg:col-span-5 bg-white/95 rounded-2xl shadow-xl p-4 border-b-4 border-green-700">
                        <h3 className="font-black text-green-900 text-sm uppercase tracking-wider mb-3 flex items-center gap-2">🏆 Premi</h3>
                        <div className="space-y-2">
                            {results.map(r => {
                                const won = r.atDraw !== undefined;
                                const paid = config.paidPrizes?.includes(r.prize.id);
                                return (
                                    <div key={r.prize.id} className={`rounded-xl border p-3 ${won ? 'bg-amber-50 border-amber-300' : 'bg-stone-50 border-stone-200'}`}>
                                        <div className="flex items-center gap-2">
                                            <span className={`text-[11px] font-black px-2 py-0.5 rounded uppercase ${r.prize.id === 'tombola' ? 'bg-red-700 text-white' : 'bg-green-700 text-white'}`}>{r.label}</span>
                                            <span className="text-[11px] text-stone-400 hidden sm:inline">{PRIZE_HINTS[r.prize.id]}</span>
                                            <span className="ml-auto font-black text-stone-800 text-sm">{prizeValueLabel(r.prize, config.jackpot)}</span>
                                        </div>
                                        {won ? (
                                            <div className="mt-2 flex items-center gap-2 flex-wrap">
                                                <span className="text-xs text-stone-700">
                                                    🎉 <b>{r.winners.map(w => w.playerName).join(', ')}</b>
                                                    <span className="text-stone-400"> · col {r.atNumber} ({r.atDraw}° estratto)</span>
                                                    {r.winners.length > 1 && r.prize.mode !== 'item' && <span className="text-stone-500"> · €{r.share.toFixed(2)} a testa</span>}
                                                </span>
                                                {paid ? (
                                                    <span className="ml-auto flex items-center gap-1">
                                                        <span className="text-[10px] font-black uppercase text-green-700 bg-green-100 px-2 py-0.5 rounded">
                                                            {config.prizePayments?.[r.prize.id] === 'credit' ? '💳 Accreditato al bar' : config.prizePayments?.[r.prize.id] === 'cash' ? '💶 Pagato in contanti' : 'Consegnato'}
                                                        </span>
                                                        {canManage && r.prize.mode !== 'item' && r.amount > 0 && config.prizePayments?.[r.prize.id] !== 'credit' && config.prizePayments?.[r.prize.id] !== 'item' && (
                                                            <button disabled={busy} onClick={() => handleConvert(r)} className="text-[10px] font-black uppercase bg-emerald-600 text-white px-2 py-0.5 rounded border-b-2 border-emerald-800">→ 💳 Converti in credito</button>
                                                        )}
                                                    </span>
                                                ) : canManage && (
                                                    r.prize.mode === 'item' ? (
                                                        <button disabled={busy} onClick={() => handlePay(r, 'item')} className="ml-auto text-[10px] font-black uppercase bg-amber-400 text-amber-950 px-2 py-1 rounded border-b-2 border-amber-600">Consegna premio</button>
                                                    ) : payingId === r.prize.id ? (
                                                        <span className="ml-auto flex gap-1">
                                                            <button disabled={busy} onClick={() => handlePay(r, 'credit')} className="text-[10px] font-black uppercase bg-emerald-600 text-white px-2 py-1 rounded border-b-2 border-emerald-800">💳 Credito bar</button>
                                                            <button disabled={busy} onClick={() => handlePay(r, 'cash')} className="text-[10px] font-black uppercase bg-stone-200 text-stone-700 px-2 py-1 rounded border-b-2 border-stone-400">💶 Contanti</button>
                                                            <button onClick={() => setPayingId(null)} className="text-[10px] px-1 text-stone-400">✕</button>
                                                        </span>
                                                    ) : (
                                                        <button disabled={busy} onClick={() => setPayingId(r.prize.id)} className="ml-auto text-[10px] font-black uppercase bg-amber-400 text-amber-950 px-2 py-1 rounded border-b-2 border-amber-600">Consegna premio</button>
                                                    )
                                                )}
                                            </div>
                                        ) : (
                                            <p className="mt-1 text-[11px] text-stone-400 italic">{config.status === 'pending' ? 'In palio' : 'Ancora in palio…'}</p>
                                        )}
                                    </div>
                                );
                            })}
                            {results.length === 0 && <p className="text-xs text-stone-400 italic">Nessun premio configurato.</p>}
                        </div>
                    </section>
                </div>

                {/* CARTELLE */}
                <section className="bg-white/95 rounded-2xl shadow-xl p-4 border-b-4 border-red-700">
                    <h3 className="font-black text-red-900 text-sm uppercase tracking-wider mb-3">🎟️ Cartelle in gioco ({sold})</h3>
                    {players.length === 0 ? (
                        <p className="text-sm text-stone-500 italic">Nessuna cartella venduta. {config.salesOpen ? 'Si comprano al bar, in cassa.' : ''}</p>
                    ) : (
                        <div className="flex gap-2 overflow-x-auto pb-2">
                            {players.map(p => (
                                <button key={p.id} onClick={() => setPlayerId(p.id === playerId ? null : p.id)}
                                    className={`shrink-0 px-3 py-2 rounded-xl border-2 flex items-center gap-2 text-xs font-bold transition-all ${p.id === playerId ? 'bg-red-700 border-red-800 text-white' : 'bg-white border-stone-200 text-stone-700 hover:border-amber-400'}`}>
                                    <span className="text-lg">{p.icon}</span> {p.name}
                                    <span className={`px-1.5 rounded-full ${p.id === playerId ? 'bg-white/20' : 'bg-stone-100'}`}>{p.count}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    {playerId && (
                        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                            {selectedTickets.map((t, idx) => (
                                <TicketCard key={t.id} ticket={t} index={idx + 1} extracted={extractedSet}
                                    wins={winsByTicket.get(t.id) || []}
                                    onRefund={canManage && config.status === 'pending' ? () => window.confirm(`Annullare questa cartella di ${t.playerName} e rimborsarla dalla cassa bar?`) && run(() => refundTicket(t)) : undefined} />
                            ))}
                        </div>
                    )}
                </section>
            </main>
            {showRules && <TombolaRules config={config} onClose={() => setShowRules(false)} />}
        </div>
    );
};

const TicketCard: React.FC<{ ticket: TombolaTicket; index: number; extracted: Set<number>; wins: { label: string; row?: number }[]; onRefund?: () => void }> = ({ ticket, index, extracted, wins, onRefund }) => {
    const rows = ticketRows(ticket);
    const grid = ticketGrid(rows);
    const hits = ticket.numbers.filter(n => extracted.has(n)).length;
    const winRows = new Set(wins.filter(w => w.row !== undefined).map(w => w.row));
    const full = hits === 15;
    return (
        <div className={`bg-[#fffaf0] rounded-xl shadow-md border-2 overflow-hidden ${full ? 'border-red-600' : wins.length ? 'border-amber-400' : 'border-stone-200'}`}>
            <div className="flex items-center justify-between px-3 py-1 bg-gradient-to-r from-red-700 to-green-800 text-white">
                <span className="text-[10px] font-black uppercase tracking-wider">Cartella {index}{ticket.serieId ? ' · serie' : ''}</span>
                <span className="text-[10px] font-bold">{hits}/15</span>
                {onRefund && <button onClick={onRefund} className="text-[10px] underline opacity-80 hover:opacity-100">annulla</button>}
            </div>
            <div className="p-2 space-y-1">
                {grid.map((row, r) => (
                    <div key={r} className={`grid grid-cols-9 gap-0.5 rounded ${winRows.has(r) ? 'bg-amber-200/70' : ''}`}>
                        {row.map((n, c) => (
                            <div key={c} className={`aspect-square flex items-center justify-center text-[11px] sm:text-xs font-bold rounded
                                ${n === null ? 'bg-green-900/5' : extracted.has(n) ? 'bg-red-600 text-white shadow-inner' : 'bg-white text-stone-800 border border-stone-200'}`}>
                                {n ?? ''}
                            </div>
                        ))}
                    </div>
                ))}
            </div>
            {wins.length > 0 && (
                <div className="px-3 pb-2 flex flex-wrap gap-1">
                    {wins.map((w, i) => <span key={i} className="text-[10px] font-black uppercase bg-amber-400 text-amber-950 px-1.5 rounded">🏆 {w.label}</span>)}
                </div>
            )}
        </div>
    );
};

export default TombolaView;
