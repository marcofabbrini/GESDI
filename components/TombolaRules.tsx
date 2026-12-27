import React, { useState } from 'react';
import { TombolaConfig } from '../types';
import { PRIZE_HINTS, PRIZE_LABELS, prizeValueLabel } from '../utils/tombola';

const HIDE_KEY = 'gd_tombola_regole_nascoste';

/** Il popup si apre da solo all'apertura della pagina, finché non si sceglie "Non mostrare più". */
export function rulesHiddenByUser(): boolean {
    try { return localStorage.getItem(HIDE_KEY) === '1'; } catch { return false; }
}

const eur = (n: number) => `€${n.toFixed(2)}`;

const Section: React.FC<{ icon: string; title: string; children: React.ReactNode }> = ({ icon, title, children }) => (
    <section className="space-y-1.5">
        <h3 className="font-black text-red-800 uppercase text-xs tracking-wider flex items-center gap-2"><span className="text-base">{icon}</span>{title}</h3>
        <div className="text-sm text-stone-700 leading-relaxed space-y-1.5">{children}</div>
    </section>
);

const TombolaRules: React.FC<{ config: TombolaConfig; onClose: () => void }> = ({ config, onClose }) => {
    const [dontShow, setDontShow] = useState(rulesHiddenByUser());
    const pct = config.jackpotPercent ?? 80;
    const bundle = config.bundleEnabled !== false && config.ticketPriceBundle > 0;
    const prizes = config.prizes.filter(p => p.enabled);
    const mode = config.extractionMode || 'manual';

    const close = () => {
        try { dontShow ? localStorage.setItem(HIDE_KEY, '1') : localStorage.removeItem(HIDE_KEY); } catch { /* storage non disponibile */ }
        onClose();
    };

    return (
        <div className="fixed inset-0 z-[200] bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={close}>
            <div role="dialog" aria-modal="true" aria-labelledby="tmb-rules-title" onClick={e => e.stopPropagation()}
                className="bg-[#fffaf0] w-full sm:max-w-2xl max-h-[92dvh] rounded-t-3xl sm:rounded-3xl shadow-2xl border-4 border-amber-400 flex flex-col overflow-hidden">
                <header className="bg-gradient-to-r from-red-700 via-red-800 to-green-900 text-white px-5 py-4 flex items-center gap-3 shrink-0">
                    <span className="text-4xl">🎄</span>
                    <div className="flex-grow">
                        <h2 id="tmb-rules-title" className="font-black uppercase tracking-wider text-amber-300 text-lg leading-tight">Come funziona la {config.title || 'Tombola di Natale'}</h2>
                        {config.eventDate && <p className="text-xs text-red-100 font-bold">Estrazione: {new Date(config.eventDate).toLocaleString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}</p>}
                    </div>
                    <button onClick={close} aria-label="Chiudi" className="w-9 h-9 rounded-full bg-black/25 text-xl leading-none shrink-0">×</button>
                </header>

                <div className="overflow-y-auto px-5 py-4 space-y-5">
                    <Section icon="🎟️" title="Le cartelle">
                        <p>Ogni cartella ha <b>15 numeri</b> su <b>3 righe da 5</b>, dall'1 al 90. Nella prima colonna ci sono i numeri da 1 a 9, nella seconda da 10 a 19 e così via fino all'ultima (80-90).</p>
                        <p>Si comprano <b>al bar, in cassa</b>, come un normale acquisto: finiscono nel tuo scontrino e le cartelle compaiono subito qui a tuo nome.</p>
                        <ul className="list-disc pl-5">
                            <li>Cartella singola: <b>{eur(config.ticketPriceSingle)}</b></li>
                            {bundle && <li>Serie da 6 cartelle: <b>{eur(config.ticketPriceBundle)}</b> (le 6 cartelle insieme contengono tutti i 90 numeri, una sola volta)</li>}
                            {!!config.maxTicketsPerPerson && <li>Massimo <b>{config.maxTicketsPerPerson}</b> cartelle a persona</li>}
                            <li>Massimo <b>{config.maxTickets}</b> cartelle in tutto; la partita parte con almeno <b>{config.minTicketsToStart || 1}</b> cartelle vendute</li>
                        </ul>
                        <p>Le vendite si chiudono quando inizia l'estrazione. Se uno scontrino viene annullato prima dell'inizio, le cartelle collegate vengono tolte.</p>
                    </Section>

                    <Section icon="💰" title="Il montepremi">
                        <p>Il <b>{pct}%</b> di quanto incassato con le cartelle va nel montepremi{pct < 100 && <>; il restante <b>{100 - pct}%</b> resta alla cassa del bar</>}. Il montepremi cresce a ogni cartella venduta e lo vedi sempre in alto a destra.</p>
                        <p>I premi in percentuale si calcolano sul montepremi finale. Se più cartelle vincono lo stesso premio <b>con lo stesso numero</b>, il premio in denaro si divide in parti uguali.</p>
                        <p>I premi in denaro vengono di norma <b>accreditati come credito al bar</b> a nome del vincitore: quando compri qualcosa in cassa il credito si scala in automatico dallo scontrino (lo vedi accanto al tuo nome e nel riepilogo), finché non si esaurisce. In alternativa chi gestisce la tombola può pagarli in contanti.</p>
                    </Section>

                    <Section icon="🏆" title="I premi">
                        <div className="grid gap-1.5">
                            {prizes.map(p => (
                                <div key={p.id} className="flex items-center gap-2 bg-white rounded-lg border border-stone-200 px-3 py-1.5">
                                    <span className={`text-[10px] font-black uppercase px-1.5 py-0.5 rounded text-white ${p.id === 'tombola' ? 'bg-red-700' : 'bg-green-700'}`}>{PRIZE_LABELS[p.id]}</span>
                                    <span className="text-xs text-stone-500 flex-grow">{PRIZE_HINTS[p.id]}</span>
                                    <span className="text-xs font-black text-stone-800 text-right">
                                        {p.mode === 'percent' ? `${p.value}% · ora ${prizeValueLabel(p, config.jackpot)}` : prizeValueLabel(p, config.jackpot)}
                                    </span>
                                </div>
                            ))}
                        </div>
                        <p>Ambo, terno, quaterna e cinquina contano solo se i numeri sono <b>sulla stessa riga</b>. Ogni premio si assegna una volta sola, a chi lo fa per primo; poi si gioca per il premio successivo.</p>
                    </Section>

                    <Section icon="🎱" title="L'estrazione">
                        {mode === 'manual' && <p>I numeri li estrae chi gestisce la tombola premendo "Estrai numero": l'app sceglie un numero a caso tra quelli non ancora usciti.</p>}
                        {mode === 'auto' && <p>L'estrazione è <b>automatica</b>: esce un numero ogni <b>{Math.max(3, config.autoIntervalSec || 20)} secondi</b>, dal dispositivo di regia. Chi gestisce la tombola può metterla in pausa.</p>}
                        {mode === 'bag' && <p>Si estrae <b>dal sacchetto vero</b>: chi gestisce la tombola inserisce sul tabellone ogni numero uscito.</p>}
                        <p>I numeri usciti si illuminano sul tabellone e vengono <b>segnati da soli</b> sulle tue cartelle. Non devi fare niente: l'app controlla le vincite riga per riga e mostra subito i vincitori.</p>
                        <p>Se viene inserito un numero per errore, chi gestisce può annullare l'ultimo estratto.</p>
                    </Section>

                    <Section icon="📱" title="Le tue cartelle">
                        <p>Più in basso trovi l'elenco dei giocatori: tocca il tuo nome per vedere le tue cartelle. I numeri usciti diventano rossi, le righe vincenti si colorano d'oro.</p>
                    </Section>
                </div>

                <footer className="border-t border-amber-200 px-5 py-3 flex items-center gap-3 shrink-0 bg-white">
                    <label className="flex items-center gap-2 text-xs text-stone-500 flex-grow">
                        <input type="checkbox" checked={dontShow} onChange={e => setDontShow(e.target.checked)} />
                        Non mostrare più all'apertura
                    </label>
                    <button onClick={close} className="px-6 py-2.5 rounded-xl font-black text-sm uppercase bg-green-600 border-b-4 border-green-800 text-white">Ho capito, giochiamo!</button>
                </footer>
            </div>
        </div>
    );
};

export default TombolaRules;
