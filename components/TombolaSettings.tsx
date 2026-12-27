import React, { useEffect, useMemo, useState } from 'react';
import { TombolaService } from '../services/tombolaService';
import { TombolaConfig, TombolaExtractionMode, TombolaPrize, TombolaPrizeId } from '../types';
import { useTombola } from '../contexts/TombolaContext';
import { useBar } from '../contexts/BarContext';
import { normalizeConfig, percentSum, PRIZE_HINTS, PRIZE_LABELS, prizeValueLabel, totalCollected } from '../utils/tombola';

/** Pannello admin › Tombola di Natale: prezzi, premi e modalità di estrazione. */
const TombolaSettings: React.FC<{ onOpenGame?: () => void }> = ({ onOpenGame }) => {
    const { config, tickets, updateConfig, convertPrizeToCredit } = useTombola();
    const [archive, setArchive] = useState<any[]>([]);
    useEffect(() => TombolaService.subscribeToArchive(setArchive), []);
    const { barCredits, creditBalance, staff } = useBar();
    const creditRows = Object.entries(creditBalance).filter(([, v]) => Math.abs(v) >= 0.005).map(([id, v]) => ({ id, v, name: staff.find(s => s.id === id)?.name || barCredits.find(e => e.staffId === id)?.staffName || id })).sort((a, b) => b.v - a.v);
    const [draft, setDraft] = useState<TombolaConfig | null>(null);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [dirty, setDirty] = useState(false);

    // Finché non si modifica nulla, il modulo segue la configurazione salvata (anche se cambia da un altro dispositivo).
    useEffect(() => { if (config && !dirty) setDraft(normalizeConfig(config)); }, [config, dirty]);
    if (!config || !draft) return <p className="text-sm text-slate-400 p-4">Caricamento…</p>;

    const set = <K extends keyof TombolaConfig>(k: K, v: TombolaConfig[K]) => { setDraft({ ...draft, [k]: v }); setSaved(false); setDirty(true); };
    const setPrize = (id: string, patch: Partial<TombolaPrize>) => set('prizes', draft.prizes.map(p => p.id === id ? { ...p, ...patch } : p));
    const num = (v: string) => { const n = parseFloat(v.replace(',', '.')); return Number.isFinite(n) ? n : 0; };

    const locked = config.status !== 'pending'; // a partita iniziata prezzi e premi non si toccano
    const pct = percentSum(draft.prizes);
    const collected = totalCollected(tickets, config);
    const jackpotPreview = Math.round(collected * (draft.jackpotPercent ?? 80)) / 100;

    const save = async () => {
        if (pct > 100) return alert(`Le quote percentuali dei premi sommano al ${pct}%: non possono superare il 100%.`);
        setSaving(true);
        try {
            await updateConfig({
                title: draft.title, salesOpen: draft.salesOpen, eventDate: draft.eventDate || null,
                ticketPriceSingle: draft.ticketPriceSingle, ticketPriceBundle: draft.ticketPriceBundle, bundleEnabled: draft.bundleEnabled,
                maxTickets: draft.maxTickets, maxTicketsPerPerson: draft.maxTicketsPerPerson, minTicketsToStart: draft.minTicketsToStart,
                jackpotPercent: draft.jackpotPercent, prizes: draft.prizes,
                extractionMode: draft.extractionMode, autoIntervalSec: draft.autoIntervalSec,
            });
            setSaved(true);
            setDirty(false);
        } catch (e: any) { alert(e?.message || 'Salvataggio non riuscito.'); }
        finally { setSaving(false); }
    };

    const field = 'w-full border border-slate-300 p-2 rounded bg-white text-sm disabled:bg-slate-100 disabled:text-slate-400';
    const label = 'text-xs font-bold text-slate-500 block mb-1';

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="px-2 py-1 rounded-full bg-red-100 text-red-800 font-bold">Stato: {config.status === 'pending' ? (config.salesOpen ? 'vendite aperte' : 'in preparazione') : config.status === 'active' ? 'estrazione in corso' : 'conclusa'}</span>
                <span className="px-2 py-1 rounded-full bg-slate-100 text-slate-700 font-bold">{tickets.length} cartelle · incasso €{collected.toFixed(2)} · montepremi €{config.jackpot.toFixed(2)}</span>
                {onOpenGame && <button onClick={onOpenGame} className="ml-auto px-3 py-1 rounded-full bg-green-600 text-white font-bold">Apri la tombola →</button>}
            </div>
            <div className={`flex items-center gap-3 p-3 rounded-lg border-2 ${config.visible ? 'border-green-500 bg-green-50' : 'border-amber-400 bg-amber-50'}`}>
                <button type="button" role="switch" aria-checked={!!config.visible} disabled={saving}
                    onClick={async () => { setSaving(true); try { await updateConfig({ visible: !config.visible }); } catch (e: any) { alert(e?.message || 'Operazione non riuscita.'); } finally { setSaving(false); } }}
                    className={`relative w-14 h-8 rounded-full transition-colors shrink-0 ${config.visible ? 'bg-green-600' : 'bg-slate-300'}`}>
                    <span className={`absolute top-1 w-6 h-6 rounded-full bg-white shadow transition-all ${config.visible ? 'left-7' : 'left-1'}`} />
                </button>
                <div>
                    <p className="font-bold text-sm text-slate-800">{config.visible ? 'Tombola visibile a tutti' : 'Tombola nascosta'}</p>
                    <p className="text-[11px] text-slate-500">{config.visible ? 'Compare nella pagina principale, nei Giochi e (con vendite aperte) in cassa.' : 'La vedono solo gli amministratori: puoi prepararla con calma e accenderla quando vuoi.'}</p>
                </div>
            </div>
            {locked && <p className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded p-2">La partita è iniziata: prezzi e premi sono bloccati fino alla prossima partita. La modalità di estrazione si può cambiare.</p>}

            {/* GENERALE E PREZZI */}
            <div>
                <h4 className="text-xs font-black text-slate-700 uppercase mb-3">🎟️ Cartelle e prezzi</h4>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="col-span-2">
                        <label className={label}>Nome della tombola</label>
                        <input className={field} value={draft.title || ''} onChange={e => set('title', e.target.value)} />
                    </div>
                    <div className="col-span-2">
                        <label className={label}>Data e ora dell'estrazione (facoltativa)</label>
                        <input type="datetime-local" className={field} value={draft.eventDate ? draft.eventDate.slice(0, 16) : ''} onChange={e => set('eventDate', e.target.value || null)} />
                    </div>
                    <div>
                        <label className={label}>Prezzo cartella (€)</label>
                        <input type="number" step="0.5" min="0" disabled={locked} className={field} value={draft.ticketPriceSingle} onChange={e => set('ticketPriceSingle', num(e.target.value))} />
                    </div>
                    <div>
                        <label className={label}>
                            <input type="checkbox" disabled={locked} className="mr-1 align-middle" checked={draft.bundleEnabled !== false} onChange={e => set('bundleEnabled', e.target.checked)} />
                            Serie da 6 (€)
                        </label>
                        <input type="number" step="0.5" min="0" disabled={locked || draft.bundleEnabled === false} className={field} value={draft.ticketPriceBundle} onChange={e => set('ticketPriceBundle', num(e.target.value))} />
                    </div>
                    <div>
                        <label className={label}>Max cartelle totali</label>
                        <input type="number" min="1" disabled={locked} className={field} value={draft.maxTickets} onChange={e => set('maxTickets', Math.round(num(e.target.value)))} />
                    </div>
                    <div>
                        <label className={label}>Max cartelle a persona (0 = nessun limite)</label>
                        <input type="number" min="0" disabled={locked} className={field} value={draft.maxTicketsPerPerson || 0} onChange={e => set('maxTicketsPerPerson', Math.round(num(e.target.value)))} />
                    </div>
                    <div>
                        <label className={label}>Minimo cartelle per iniziare</label>
                        <input type="number" min="1" disabled={locked} className={field} value={draft.minTicketsToStart} onChange={e => set('minTicketsToStart', Math.round(num(e.target.value)))} />
                    </div>
                    <div>
                        <label className={label}>% incasso al montepremi</label>
                        <input type="number" min="0" max="100" disabled={locked} className={field} value={draft.jackpotPercent ?? 80} onChange={e => set('jackpotPercent', Math.min(100, Math.max(0, num(e.target.value))))} />
                        <p className="text-[10px] text-slate-400 mt-1">Il {100 - (draft.jackpotPercent ?? 80)}% resta al bar</p>
                    </div>
                    <div className="col-span-2 flex items-end">
                        <label className="flex items-center gap-2 font-bold text-slate-700 text-sm">
                            <input type="checkbox" disabled={locked} className="w-5 h-5" checked={!!draft.salesOpen} onChange={e => set('salesOpen', e.target.checked)} />
                            Vendita aperta in cassa bar
                        </label>
                    </div>
                </div>
            </div>

            {/* PREMI */}
            <div>
                <h4 className="text-xs font-black text-slate-700 uppercase mb-1">🏆 Premi</h4>
                <p className="text-[11px] text-slate-400 mb-3">Quota % del montepremi, importo fisso in € oppure premio in natura. A pari merito il premio in denaro si divide.</p>
                <div className="space-y-2">
                    {draft.prizes.map(p => (
                        <div key={p.id} className={`grid grid-cols-12 gap-2 items-center p-2 rounded-lg border ${p.enabled ? 'bg-white border-slate-200' : 'bg-slate-50 border-slate-100 opacity-60'}`}>
                            <label className="col-span-12 md:col-span-3 flex items-center gap-2">
                                <input type="checkbox" disabled={locked} className="w-4 h-4" checked={p.enabled} onChange={e => setPrize(p.id, { enabled: e.target.checked })} />
                                <span>
                                    <span className="font-bold text-sm text-slate-800">{PRIZE_LABELS[p.id]}</span>
                                    <span className="block text-[10px] text-slate-400">{PRIZE_HINTS[p.id]}</span>
                                </span>
                            </label>
                            <select disabled={locked || !p.enabled} className={`${field} col-span-5 md:col-span-3`} value={p.mode} onChange={e => setPrize(p.id, { mode: e.target.value as TombolaPrize['mode'] })}>
                                <option value="percent">% del montepremi</option>
                                <option value="fixed">Importo fisso €</option>
                                <option value="item">Premio in natura</option>
                            </select>
                            {p.mode === 'item' ? (
                                <input disabled={locked || !p.enabled} className={`${field} col-span-7 md:col-span-4`} placeholder="Es. Panettone, cesto natalizio…" value={p.item || ''} onChange={e => setPrize(p.id, { item: e.target.value })} />
                            ) : (
                                <input type="number" step={p.mode === 'percent' ? 1 : 0.5} min="0" disabled={locked || !p.enabled} className={`${field} col-span-7 md:col-span-4`} value={p.value} onChange={e => setPrize(p.id, { value: num(e.target.value) })} />
                            )}
                            <span className="col-span-12 md:col-span-2 text-right text-xs font-bold text-slate-600">
                                {p.enabled ? `≈ ${prizeValueLabel(p, jackpotPreview)}` : 'disattivato'}
                            </span>
                        </div>
                    ))}
                </div>
                <p className={`text-xs mt-2 font-bold ${pct > 100 ? 'text-red-600' : pct < 100 ? 'text-amber-600' : 'text-green-700'}`}>
                    Quote percentuali assegnate: {pct}% del montepremi{pct < 100 ? ` (il ${100 - pct}% non assegnato resta in cassa)` : ''}{pct > 100 ? ' – troppo!' : ''}
                </p>
            </div>

            {/* ESTRAZIONE */}
            <div>
                <h4 className="text-xs font-black text-slate-700 uppercase mb-3">🎱 Modalità di estrazione</h4>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                    {([
                        ['manual', 'Manuale', 'Chi gestisce preme "Estrai numero" e l\'app sceglie un numero a caso.'],
                        ['auto', 'Automatica', 'L\'app estrae un numero ogni N secondi dal dispositivo di regia (es. PC collegato alla TV). Si può mettere in pausa.'],
                        ['bag', 'Sacchetto', 'Si estrae dal sacchetto vero: chi gestisce tocca sul tabellone il numero uscito.'],
                    ] as [TombolaExtractionMode, string, string][]).map(([id, name, desc]) => (
                        <label key={id} className={`p-3 rounded-lg border-2 cursor-pointer ${draft.extractionMode === id ? 'border-green-600 bg-green-50' : 'border-slate-200 bg-white'}`}>
                            <input type="radio" name="tmb-mode" className="mr-2" checked={draft.extractionMode === id} onChange={() => set('extractionMode', id)} />
                            <span className="font-bold text-sm">{name}</span>
                            <span className="block text-[11px] text-slate-500 mt-1">{desc}</span>
                        </label>
                    ))}
                </div>
                {draft.extractionMode === 'auto' && (
                    <div className="mt-3 max-w-xs">
                        <label className={label}>Secondi tra un numero e l'altro</label>
                        <input type="number" min="3" max="600" className={field} value={draft.autoIntervalSec || 20} onChange={e => set('autoIntervalSec', Math.max(3, Math.round(num(e.target.value))))} />
                    </div>
                )}
            </div>

            {/* CREDITI BAR */}
            <div>
                <h4 className="text-xs font-black text-slate-700 uppercase mb-1">💳 Crediti bar dei vincitori</h4>
                <p className="text-[11px] text-slate-400 mb-3">I premi consegnati come "Credito bar" si scalano dagli acquisti in cassa. Qui il saldo di ognuno.</p>
                {creditRows.length === 0 ? (
                    <p className="text-xs text-slate-400 italic">Nessun credito attivo.</p>
                ) : (
                    <div className="bg-white rounded-lg border border-slate-200 divide-y divide-slate-100">
                        {creditRows.map(r => {
                            const moves = barCredits.filter(e => e.staffId === r.id);
                            const given = moves.filter(e => e.amount > 0).reduce((s, e) => s + e.amount, 0);
                            return (
                                <div key={r.id} className="flex items-center justify-between px-3 py-2 text-sm">
                                    <span className="font-bold text-slate-700">{r.name}</span>
                                    <span className="text-[11px] text-slate-400 mx-2 flex-grow text-right">accreditati €{given.toFixed(2)} · usati €{(given - r.v).toFixed(2)}</span>
                                    <span className={`font-black ${r.v > 0 ? 'text-emerald-700' : 'text-red-600'}`}>€{r.v.toFixed(2)}</span>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* PARTITE PRECEDENTI: premi già consegnati da convertire in credito */}
            {archive.length > 0 && (
                <ArchivePrizes archive={archive} staff={staff} onConvert={convertPrizeToCredit} />
            )}

            <div className="flex items-center gap-3">
                <button onClick={save} disabled={saving} className="bg-green-600 text-white px-6 py-2 rounded-lg font-bold hover:bg-green-700 shadow-sm">
                    {saving ? 'Salvataggio…' : 'Salva impostazioni tombola'}
                </button>
                {saved && <span className="text-xs font-bold text-green-700">Salvato ✓</span>}
            </div>
        </div>
    );
};

const LABEL_TO_ID = Object.fromEntries(Object.entries(PRIZE_LABELS).map(([id, l]) => [l, id])) as Record<string, TombolaPrizeId>;

/** Premi delle partite archiviate con "Prepara nuova partita": si possono convertire in credito bar. */
const ArchivePrizes: React.FC<{ archive: any[]; staff: { id: string; name: string }[]; onConvert: typeof TombolaService.convertPrizeToCredit }> = ({ archive, staff, onConvert }) => {
    const [busy, setBusy] = useState(false);
    const games = useMemo(() => [...archive].sort((a, b) => String(b.archivedAt).localeCompare(String(a.archivedAt))), [archive]);

    const convert = async (game: any, w: any, prizeId: TombolaPrizeId, credits: { key: string; staffId: string; staffName: string; amount: number }[]) => {
        const names: string[] = w.winners || [];
        if (!window.confirm(`${w.prize} (${game.title}): convertire €${Number(w.amount).toFixed(2)} in CREDITO BAR per ${names.join(', ')}?\n\nL'uscita in contanti registrata alla consegna verrà annullata (il denaro resta in cassa). Fallo solo se i contanti NON sono stati dati davvero.`)) return;
        setBusy(true);
        try {
            const res = await onConvert({ gameId: game.id, prizeId, title: game.title, credits, cashReason: `${game.title} – ${w.prize}: ${names.join(', ')}` });
            alert(res.cashReversed ? 'Premio convertito in credito bar. Uscita di cassa annullata.' : 'Premio convertito in credito bar. Non ho trovato un\'uscita di cassa da annullare.');
        } catch (e: any) { alert(e?.message || 'Operazione non riuscita.'); }
        finally { setBusy(false); }
    };

    return (
        <div>
            <h4 className="text-xs font-black text-slate-700 uppercase mb-1">📜 Partite precedenti</h4>
            <p className="text-[11px] text-slate-400 mb-3">Premi delle partite già chiuse. Quelli consegnati in contanti si possono convertire in credito bar.</p>
            <div className="space-y-3">
                {games.map(g => (
                    <div key={g.id} className="bg-white rounded-lg border border-slate-200 p-3">
                        <p className="text-sm font-bold text-slate-800">{g.title} <span className="text-[11px] font-normal text-slate-400">· chiusa il {g.archivedAt ? new Date(g.archivedAt).toLocaleDateString('it-IT') : '—'} · {g.tickets} cartelle</span></p>
                        <div className="mt-2 divide-y divide-slate-100">
                            {(g.winners || []).filter((w: any) => (w.winners || []).length > 0).map((w: any) => {
                                const prizeId: TombolaPrizeId | undefined = w.prizeId || LABEL_TO_ID[w.prize];
                                const isItem = w.mode === 'item' || !(Number(w.amount) > 0);
                                const credited = prizeId && ((g.creditedPrizes || []).includes(prizeId) || g.prizePayments?.[prizeId] === 'credit');
                                const n = (w.winners || []).length;
                                const share = Math.round((Number(w.share) || Number(w.amount) / n) * 100) / 100;
                                const details: { playerId?: string; playerName: string }[] = w.winnerDetails || (w.winners || []).map((name: string) => ({ playerName: name }));
                                const credits = details.map((d, i) => {
                                    const st = d.playerId ? staff.find(s => s.id === d.playerId) : staff.find(s => s.name.trim().toLowerCase() === d.playerName.trim().toLowerCase());
                                    return st ? { key: `tombola_${g.id}_${prizeId}_${i}`, staffId: st.id, staffName: st.name, amount: share } : null;
                                });
                                const missing = details.filter((_, i) => !credits[i]).map(d => d.playerName);
                                return (
                                    <div key={w.prize} className="flex flex-wrap items-center gap-2 py-1.5 text-xs">
                                        <span className="font-black uppercase text-[10px] bg-green-700 text-white px-1.5 py-0.5 rounded">{w.prize}</span>
                                        <span className="text-slate-700">{(w.winners || []).join(', ')}</span>
                                        <span className="text-slate-400">{isItem ? 'premio in natura' : `€${Number(w.amount).toFixed(2)}${n > 1 ? ` (€${share.toFixed(2)} a testa)` : ''}`}</span>
                                        <span className="ml-auto">
                                            {isItem || !prizeId ? null : credited ? (
                                                <span className="text-[10px] font-black uppercase text-green-700 bg-green-100 px-2 py-0.5 rounded">💳 Accreditato al bar</span>
                                            ) : missing.length > 0 ? (
                                                <span className="text-[10px] text-red-600">Non trovo in Staff: {missing.join(', ')}</span>
                                            ) : (
                                                <button disabled={busy} onClick={() => convert(g, w, prizeId, credits as any)} className="text-[10px] font-black uppercase bg-emerald-600 text-white px-2 py-0.5 rounded border-b-2 border-emerald-800">→ 💳 Converti in credito</button>
                                            )}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
};

export default TombolaSettings;
