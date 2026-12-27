
import React, { createContext, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { TombolaConfig, TombolaTicket } from '../types';
import { TombolaService } from '../services/tombolaService';
import { computeResults, jackpotOf, PrizeResult } from '../utils/tombola';

interface TombolaContextType {
    /** Configurazione con il montepremi calcolato dalle cartelle vendute. */
    config: TombolaConfig | undefined;
    tickets: TombolaTicket[];
    results: PrizeResult[];
    isLoading: boolean;
    createTicketsForOrder: typeof TombolaService.createTicketsForOrder;
    refundTicket: (ticket: TombolaTicket) => Promise<void>;
    startGame: () => Promise<void>;
    endGame: () => Promise<void>;
    extract: (chosen?: number, minIntervalMs?: number) => Promise<void>;
    undoLast: () => Promise<void>;
    updateConfig: (cfg: Partial<TombolaConfig>) => Promise<void>;
    payPrize: typeof TombolaService.payPrize;
    convertPrizeToCredit: typeof TombolaService.convertPrizeToCredit;
    newGame: (summary: Record<string, unknown>) => Promise<void>;
}

const TombolaContext = createContext<TombolaContextType | undefined>(undefined);

export const TombolaProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [rawConfig, setRawConfig] = useState<TombolaConfig | undefined>(undefined);
    const [tickets, setTickets] = useState<TombolaTicket[]>([]);

    useEffect(() => {
        const unsubConfig = TombolaService.subscribeToConfig(setRawConfig);
        const unsubTickets = TombolaService.subscribeToTickets(setTickets);
        return () => { unsubConfig(); unsubTickets(); };
    }, []);

    const config = useMemo(() => rawConfig ? { ...rawConfig, jackpot: jackpotOf(tickets, rawConfig) } : undefined, [rawConfig, tickets]);
    const results = useMemo(() => config ? computeResults(config, tickets) : [], [config, tickets]);

    return (
        <TombolaContext.Provider value={{
            config,
            tickets,
            results,
            isLoading: rawConfig === undefined,
            createTicketsForOrder: TombolaService.createTicketsForOrder,
            refundTicket: TombolaService.refundTicket,
            startGame: TombolaService.startGame,
            endGame: TombolaService.endGame,
            extract: TombolaService.extract,
            undoLast: TombolaService.undoLast,
            updateConfig: TombolaService.updateConfig,
            payPrize: TombolaService.payPrize,
            convertPrizeToCredit: TombolaService.convertPrizeToCredit,
            newGame: TombolaService.newGame,
        }}>
            {children}
        </TombolaContext.Provider>
    );
};

export const useTombola = () => {
    const context = useContext(TombolaContext);
    if (context === undefined) {
        throw new Error('useTombola must be used within a TombolaProvider');
    }
    return context;
};
