/**
 * Logica pura della Tombola di Natale: generazione delle cartelle, calcolo delle vincite
 * e ripartizione del montepremi. Nessun accesso ai dati: tutto si ricava da configurazione,
 * cartelle e numeri estratti, quindi ogni dispositivo vede lo stesso risultato.
 */
import { TombolaConfig, TombolaPrize, TombolaPrizeId, TombolaTicket } from '../types';

export type TicketRows = number[][]; // 3 righe da 5 numeri, ordinate

// ---------------------------------------------------------------------------
// Configurazione
// ---------------------------------------------------------------------------

export const PRIZE_ORDER: TombolaPrizeId[] = ['ambo', 'terno', 'quaterna', 'cinquina', 'tombola', 'tombolino'];

export const PRIZE_LABELS: Record<TombolaPrizeId, string> = {
    ambo: 'Ambo', terno: 'Terno', quaterna: 'Quaterna', cinquina: 'Cinquina', tombola: 'Tombola', tombolino: 'Tombolino',
};

export const PRIZE_HINTS: Record<TombolaPrizeId, string> = {
    ambo: '2 numeri sulla stessa riga',
    terno: '3 numeri sulla stessa riga',
    quaterna: '4 numeri sulla stessa riga',
    cinquina: 'Riga completa (5 numeri)',
    tombola: 'Tutti i 15 numeri della cartella',
    tombolino: 'Seconda cartella completa dopo la tombola',
};

export const DEFAULT_PRIZES: TombolaPrize[] = [
    { id: 'ambo', enabled: true, mode: 'percent', value: 10 },
    { id: 'terno', enabled: true, mode: 'percent', value: 15 },
    { id: 'quaterna', enabled: true, mode: 'percent', value: 15 },
    { id: 'cinquina', enabled: true, mode: 'percent', value: 20 },
    { id: 'tombola', enabled: true, mode: 'percent', value: 40 },
    { id: 'tombolino', enabled: false, mode: 'item', value: 0, item: 'Panettone' },
];

export const DEFAULT_CONFIG: TombolaConfig = {
    title: 'Tombola di Natale',
    visible: false,
    status: 'pending',
    salesOpen: false,
    maxTickets: 180,
    maxTicketsPerPerson: 12,
    minTicketsToStart: 6,
    ticketPriceSingle: 1,
    ticketPriceBundle: 5,
    bundleEnabled: true,
    jackpotPercent: 80,
    prizes: DEFAULT_PRIZES,
    extractionMode: 'manual',
    autoIntervalSec: 20,
    autoRunning: false,
    jackpot: 0,
    lastExtraction: '',
    extractedNumbers: [],
    paidPrizes: [],
};

/** Completa una configurazione salvata (anche della vecchia tombola) con i valori predefiniti. */
export function normalizeConfig(raw: Partial<TombolaConfig> | undefined | null): TombolaConfig {
    const c = { ...DEFAULT_CONFIG, ...(raw || {}) } as TombolaConfig;
    const saved = Array.isArray(raw?.prizes) ? raw!.prizes : [];
    c.prizes = PRIZE_ORDER.map(id => ({ ...DEFAULT_PRIZES.find(p => p.id === id)!, ...(saved.find(p => p && p.id === id) || {}) }));
    c.extractedNumbers = Array.isArray(c.extractedNumbers) ? c.extractedNumbers : [];
    c.paidPrizes = Array.isArray(c.paidPrizes) ? c.paidPrizes : [];
    return c;
}

// ---------------------------------------------------------------------------
// Generazione cartelle (regole classiche: 3 righe x 9 colonne, 5 numeri per riga,
// colonna 1 = 1-9, colonna 2 = 10-19 ... colonna 9 = 80-90; la serie da 6 usa tutti i 90 numeri)
// ---------------------------------------------------------------------------

const colOf = (n: number) => (n === 90 ? 8 : Math.floor(n / 10));

function shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

/** Quanti numeri per colonna riceve ciascuna delle 6 cartelle (ogni cartella: 15, ogni colonna 1..3). */
function distributeCounts(): number[][] | null {
    const colSizes = [9, 10, 10, 10, 10, 10, 10, 10, 11];
    const counts = Array.from({ length: 6 }, () => Array(9).fill(1));
    const need = Array(6).fill(6); // 15 - 9 già assegnati
    // Prima le colonne più "piene", così i vincoli si chiudono meglio.
    const order = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]).sort((a, b) => colSizes[b] - colSizes[a]);
    for (const col of order) {
        let left = colSizes[col] - 6;
        while (left > 0) {
            const cand = [0, 1, 2, 3, 4, 5].filter(t => need[t] > 0 && counts[t][col] < 3);
            if (cand.length === 0) return null;
            // Preferisce le cartelle che hanno ancora più posti liberi.
            const max = Math.max(...cand.map(t => need[t]));
            const best = cand.filter(t => need[t] >= max - 1);
            const t = best[Math.floor(Math.random() * best.length)];
            counts[t][col]++; need[t]--; left--;
        }
    }
    return need.every(n => n === 0) ? counts : null;
}

/** Dispone i numeri di una cartella su 3 righe da 5 rispettando le colonne. */
function layoutTicket(cols: number[][]): TicketRows | null {
    for (let attempt = 0; attempt < 200; attempt++) {
        const grid: (number | null)[][] = Array.from({ length: 3 }, () => Array(9).fill(null));
        const rowCount = [0, 0, 0];
        let ok = true;
        // Colonne con più numeri per prime.
        const order = shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8]).sort((a, b) => cols[b].length - cols[a].length);
        for (const c of order) {
            const k = cols[c].length;
            if (k === 0) continue;
            const free = shuffle([0, 1, 2].filter(r => rowCount[r] < 5)).sort((a, b) => rowCount[a] - rowCount[b]);
            if (free.length < k) { ok = false; break; }
            const rows = free.slice(0, k).sort((a, b) => a - b);
            const nums = [...cols[c]].sort((a, b) => a - b);
            rows.forEach((r, i) => { grid[r][c] = nums[i]; rowCount[r]++; });
        }
        if (ok && rowCount.every(n => n === 5)) {
            return grid.map(row => row.filter((n): n is number => n !== null));
        }
    }
    return null;
}

/** Una serie da 6 cartelle che insieme contengono tutti i numeri da 1 a 90. */
export function generateSerie(): TicketRows[] {
    for (let attempt = 0; attempt < 500; attempt++) {
        const counts = distributeCounts();
        if (!counts) continue;
        const pools: number[][] = Array.from({ length: 9 }, (_, c) => {
            const start = c === 0 ? 1 : c * 10;
            const end = c === 8 ? 90 : c * 10 + 9;
            return shuffle(Array.from({ length: end - start + 1 }, (_, i) => start + i));
        });
        const tickets: TicketRows[] = [];
        let ok = true;
        for (let t = 0; t < 6 && ok; t++) {
            const cols = counts[t].map((k, c) => pools[c].splice(0, k));
            const rows = layoutTicket(cols);
            if (!rows) ok = false; else tickets.push(rows);
        }
        if (ok) return tickets;
    }
    throw new Error('Impossibile generare la serie di cartelle');
}

/** Cartella singola valida (presa da una serie generata al momento). */
export function generateSingle(): TicketRows {
    const serie = generateSerie();
    return serie[Math.floor(Math.random() * 6)];
}

/** Righe della cartella: quelle salvate oppure ricostruite per le cartelle vecchie. */
export function ticketRows(ticket: Pick<TombolaTicket, 'rows' | 'numbers'>): TicketRows {
    if (Array.isArray(ticket.rows) && ticket.rows.length === 3) return ticket.rows as TicketRows;
    const nums = [...(ticket.numbers || [])].sort((a, b) => a - b);
    const rows: number[][] = [[], [], []];
    nums.forEach((n, i) => rows[Math.floor(i / 5) % 3].push(n));
    return rows;
}

/** Griglia 3x9 per il disegno della cartella. */
export function ticketGrid(rows: TicketRows): (number | null)[][] {
    return rows.map(row => {
        const line: (number | null)[] = Array(9).fill(null);
        row.forEach(n => { line[colOf(n)] = n; });
        return line;
    });
}

// ---------------------------------------------------------------------------
// Vincite
// ---------------------------------------------------------------------------

export interface PrizeWinner {
    ticketId: string;
    playerId: string;
    playerName: string;
    row?: number; // riga vincente (per ambo...cinquina)
}

export interface PrizeResult {
    prize: TombolaPrize;
    label: string;
    /** Numero estratto (1-based) alla cui uscita il premio è stato vinto. */
    atDraw?: number;
    atNumber?: number;
    winners: PrizeWinner[];
    /** Valore in € del premio intero (0 per i premi in natura). */
    amount: number;
    /** Quota per vincitore (pari merito). */
    share: number;
}

const ROW_TARGET: Partial<Record<TombolaPrizeId, number>> = { ambo: 2, terno: 3, quaterna: 4, cinquina: 5 };

export function totalCollected(tickets: TombolaTicket[], config: TombolaConfig): number {
    return tickets.reduce((s, t) => s + (typeof t.pricePaid === 'number' ? t.pricePaid : config.ticketPriceSingle), 0);
}

export function jackpotOf(tickets: TombolaTicket[], config: TombolaConfig): number {
    return round2(totalCollected(tickets, config) * (config.jackpotPercent ?? 80) / 100);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function prizeAmount(prize: TombolaPrize, jackpot: number): number {
    if (prize.mode === 'percent') return round2(jackpot * (prize.value || 0) / 100);
    if (prize.mode === 'fixed') return round2(prize.value || 0);
    return 0;
}

export function prizeValueLabel(prize: TombolaPrize, jackpot: number): string {
    if (prize.mode === 'item') return prize.item || 'Premio in natura';
    return `€${prizeAmount(prize, jackpot).toFixed(2)}`;
}

/**
 * Ripercorre le estrazioni in ordine e assegna ogni premio attivo alla prima estrazione
 * in cui almeno una cartella lo raggiunge (più cartelle nella stessa estrazione = pari merito).
 */
export function computeResults(config: TombolaConfig, tickets: TombolaTicket[]): PrizeResult[] {
    const jackpot = jackpotOf(tickets, config);
    const enabled = config.prizes.filter(p => p.enabled);
    const results: PrizeResult[] = enabled.map(p => ({ prize: p, label: PRIZE_LABELS[p.id], winners: [], amount: prizeAmount(p, jackpot), share: 0 }));
    const byId = new Map(results.map(r => [r.prize.id, r]));

    const prepared = tickets.map(t => ({ t, rows: ticketRows(t), rowHits: [0, 0, 0], total: 0 }));
    const where = new Map<number, { i: number; r: number }[]>();
    prepared.forEach((p, i) => p.rows.forEach((row, r) => row.forEach(n => {
        if (!where.has(n)) where.set(n, []);
        where.get(n)!.push({ i, r });
    })));

    const extracted = config.extractedNumbers || [];
    let tombolaDraw: number | null = null;
    const tombolaTickets = new Set<string>();

    extracted.forEach((num, idx) => {
        const touched = where.get(num) || [];
        touched.forEach(({ i, r }) => { prepared[i].rowHits[r]++; prepared[i].total++; });
        const draw = idx + 1;

        for (const res of results) {
            if (res.atDraw !== undefined) continue;
            const id = res.prize.id;
            const target = ROW_TARGET[id];
            const winners: PrizeWinner[] = [];
            if (target) {
                // Solo le cartelle toccate da questo numero possono aver appena raggiunto il traguardo.
                for (const { i, r } of touched) {
                    if (prepared[i].rowHits[r] === target) winners.push(winnerOf(prepared[i].t, r));
                }
            } else if (id === 'tombola') {
                for (const { i } of touched) if (prepared[i].total === 15) winners.push(winnerOf(prepared[i].t));
            } else if (id === 'tombolino') {
                if (tombolaDraw === null || draw <= tombolaDraw) continue;
                for (const { i } of touched) {
                    if (prepared[i].total === 15 && !tombolaTickets.has(prepared[i].t.id)) winners.push(winnerOf(prepared[i].t));
                }
            }
            if (winners.length > 0) {
                res.atDraw = draw;
                res.atNumber = num;
                res.winners = dedupe(winners);
                if (id === 'tombola') { tombolaDraw = draw; res.winners.forEach(w => tombolaTickets.add(w.ticketId)); }
            }
        }
        // La tombola "registra" la sua estrazione anche se il premio è disattivato, per il tombolino.
        if (tombolaDraw === null && !byId.has('tombola')) {
            const full = touched.filter(({ i }) => prepared[i].total === 15);
            if (full.length) { tombolaDraw = draw; full.forEach(({ i }) => tombolaTickets.add(prepared[i].t.id)); }
        }
    });

    for (const r of results) r.share = r.winners.length ? round2(r.amount / r.winners.length) : 0;
    return results;
}

function winnerOf(t: TombolaTicket, row?: number): PrizeWinner {
    return { ticketId: t.id, playerId: t.playerId, playerName: t.playerName, row };
}

function dedupe(ws: PrizeWinner[]): PrizeWinner[] {
    const seen = new Set<string>();
    return ws.filter(w => (seen.has(w.ticketId) ? false : (seen.add(w.ticketId), true)));
}

/** La partita è finita quando tutti i premi attivi sono stati assegnati. */
export function allPrizesAssigned(results: PrizeResult[]): boolean {
    return results.length > 0 && results.every(r => r.atDraw !== undefined);
}

/** Somma delle quote percentuali dei premi attivi (per avvisare se supera il 100%). */
export function percentSum(prizes: TombolaPrize[]): number {
    return prizes.filter(p => p.enabled && p.mode === 'percent').reduce((s, p) => s + (p.value || 0), 0);
}
